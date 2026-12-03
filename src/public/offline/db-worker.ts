// Воркер офлайн-режима: держит локальную БД (client-db) и отвечает на
// команды главного потока. Вся расчётная логика исполняется здесь —
// главный поток шлёт команды и получает данные, UI не блокируется.
//
// Протокол: {id, op, ...} → {id, ok, result?|error?}
//  - ensureDb                     → {version} (первая команда, ждёт снапшот)
//  - exec {method, sql, params}   → результат run/get/all/exec (sync-вызов)
//  - transaction {statements}     → результаты операторов
//  - exportBytes                  → дамп БД (синк наверх)
//  - flush                        → сброс дампа в OPFS немедленно
import { createClientDb, type ClientDb, type DbHandle } from "./client-db.ts";
import { setLiveDb } from "./sqlite-driver.ts";
import type { OpRecord } from "./op-log.ts";

interface WorkerMessage {
  id: number;
  op: "ensureDb" | "exec" | "transaction" | "exportBytes" | "flush" | "api" | "pending" | "sync" | "skipOp";
  method?: "run" | "get" | "all" | "exec";
  sql?: string;
  params?: unknown;
  statements?: [string, ...unknown[]][];
  url?: string;
  query?: string;
  body?: string;
  csrfToken?: string;
  ts?: number;
}

let clientDb: ClientDb | null = null;
let handle: DbHandle | null = null;
// реестр офлайн-обработчиков: сервисы обязаны собраться уже поверх
// живой БД, поэтому модуль импортируется после setLiveDb
interface OfflineApiLike {
  handleOffline(method: string, url: string, query: string, body: string): Promise<{ status: number; json: unknown }>;
  opLog: { pendingOps(): OpRecord[]; clearOps(upToTs: number): void };
}
let api: OfflineApiLike | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

// хранилище не должно молча вычищаться браузером при нехватке места
if (typeof navigator !== "undefined" && navigator.storage?.persist) {
  navigator.storage.persist().catch(() => {});
}

// OPFS через sync access handle (доступен только в воркере);
// ручка создаётся один раз и живёт со воркером
let opfs: { read(): Promise<Uint8Array | null>; write(bytes: Uint8Array): Promise<void> } | null = null;
const getOpfs = async () => {
  if (opfs) return opfs;
  const root = await navigator.storage.getDirectory();
  const fh = await root.getFileHandle("badmr.sqlite3", { create: true });
  // sync access handle ещё не вошёл в DOM-типы TS — минимальный тип локально
  const access = await (fh as FileSystemFileHandle & {
    createSyncAccessHandle(): Promise<{ getSize(): number; read(b: Uint8Array, o: { at: number }): number; write(b: Uint8Array, o: { at: number }): number; truncate(n: number): void; flush(): void; close(): void }>;
  }).createSyncAccessHandle();
  opfs = {
    read: async (): Promise<Uint8Array | null> => {
      const size = access.getSize();
      if (size === 0) return null;
      const buf = new Uint8Array(size);
      access.read(buf, { at: 0 });
      return buf;
    },
    write: async (bytes: Uint8Array): Promise<void> => {
      access.truncate(0);
      access.write(bytes, { at: 0 });
      access.flush();
    },
  };
  return opfs;
};

// лока держится до выгрузки вкладки: неразрешённый gate не даёт
// navigator.locks освободить её после возврата результата
const webLock = async <T>(fn: () => Promise<T>): Promise<T | null> =>
  new Promise<T | null>((resolve, reject) => {
    let settled = false;
    navigator.locks.request("badmr-offline-db", { ifAvailable: true }, async (lock) => {
      if (!lock) {
        settled = true;
        resolve(null);
        return;
      }
      try {
        const result = await fn();
        if (!settled) {
          settled = true;
          resolve(result);
        }
        await new Promise<void>(() => {}); // держим лок до выгрузки
      } catch (error) {
        if (!settled) {
          settled = true;
          reject(error);
        }
      }
    }).catch((error) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
  });

// после каждой мутации дамп уезжает в OPFS с задержкой: чуть теряем
// на краевом случае «закрыли вкладку в течение секунды» ради скорости ввода
const scheduleFlush = () => {
  if (flushTimer || !handle) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void (async () => {
      if (!handle) return;
      await (await getOpfs()).write(handle.db.serializeBytes());
    })().catch((e: Error) => console.error("opfs flush:", e.message));
  }, 1000);
};

interface SyncResult {
  status: number;
  applied: number;
  version: number;
  failedTs: number;
  pending: number;
}

// синк наверх: реплей журнала на сервере, затем свежий снапшот вниз.
// Сервер — истина: после реплея локальная БД целиком заменяется дампом
// прода (протухшие рейтинги, чужие изменения). op_log — клиентская
// таблица, в дампе сервера её нет: неуспевший примениться хвост журнала
// переносится в новую БД вручную (в т.ч. записи, добавленные во время
// синка), 409 сохраняет журнал целиком — судья может повторить синк.
//
// Инвариант против повторного реплея: применённый префикс журнала
// снимается (clearOps) и сбрасывается в OPFS сразу после подтверждения
// сервера, ДО скачивания снапшота. Иначе обрыв между POST и снапшотом
// (шаткий wifi — целевой сценарий) оставил бы полный журнал при
// протухшей версии: следующий синк реплеил бы счёт повторно.
const syncUp = async (csrfToken: string): Promise<SyncResult> => {
  if (!api || !handle) throw new Error("db-not-ready");
  let applied = 0;
  let failedTs = 0;
  let status = 200;
  const ops = api.opLog.pendingOps();
  const flush = async () => (await getOpfs()).write(handle!.db.serializeBytes());

  if (ops.length) {
    const res = await fetch("/api/sync/ops", {
      method: "POST",
      headers: {"Content-Type": "application/json", "CSRF-Token": csrfToken},
      body: JSON.stringify({baseVersion: handle.version, ops}),
    });
    if (res.status === 409) {
      status = 409;
    } else if (res.status === 422) {
      const body = await res.json() as { applied: number; failedOp?: { ts: number } };
      status = 422;
      applied = body.applied;
      // упавшая операция остаётся в журнале: её можно пропустить
      // (op 'skipOp') или повторить после исправления
      failedTs = body.failedOp?.ts ?? 0;
      api.opLog.clearOps(failedTs - 1);
      await flush();
    } else if (res.ok) {
      applied = ((await res.json()) as { applied: number }).applied;
      api.opLog.clearOps(ops[ops.length - 1].ts);
      await flush();
    } else {
      throw new Error(`синк не удался: ${res.status}`);
    }
  }

  const tail = api.opLog.pendingOps();
  const snap = await fetch("/api/sync/snapshot");
  if (!snap.ok) {
    throw new Error(`снапшот недоступен: ${snap.status}`);
  }
  const bytes = new Uint8Array(await snap.arrayBuffer());
  const version = Number(snap.headers.get("X-Sync-Version") ?? 0);
  handle.db.deserializeBytes(bytes);
  handle.version = version;
  const { default: OpLog } = await import("./op-log.ts");
  const log = new OpLog(handle.db); // конструктор пересоздаёт op_log (IF NOT EXISTS)
  for (const op of tail) {
    log.appendOp(op);
  }
  await flush();
  return {status, applied, version, failedTs, pending: log.pendingOps().length};
};

const send = (id: number, ok: boolean, payload: object = {}) => {
  (self as unknown as Worker).postMessage({ id, ok, ...payload });
};

// Операции, пришедшие во время синка, встают в очередь: apply/mutate
// между вычислением хвоста журнала и заменой БД снапшотом потерялись бы —
// и состояние, и запись журнала. После синка переисполняются по порядку.
const deferred: { data: WorkerMessage }[] = [];
let syncing = false;

const handleMessage = async (event: MessageEvent<WorkerMessage>): Promise<void> => {
  const { id, op } = event.data;
  if (syncing && op !== "sync") {
    deferred.push({ data: event.data });
    return;
  }
  try {
    switch (op) {
      case "ensureDb": {
        if (!clientDb) {
          clientDb = createClientDb({
            lock: webLock,
            fetchSnapshot: async () => {
              const res = await fetch("/api/sync/snapshot");
              if (!res.ok) {
                throw new Error(`снапшот недоступен: ${res.status}`);
              }
              return {
                bytes: new Uint8Array(await res.arrayBuffer()),
                version: Number(res.headers.get("X-Sync-Version") ?? 0),
              };
            },
            storage: await getOpfs(),
          });
        }
        handle = await clientDb.ensureDb();
        // репозитории сервисов открывают «файл» — все получают живую БД
        setLiveDb(handle.db);
        const { OfflineApi } = await import("./api-handlers.ts");
        api = new OfflineApi(handle.db);
        send(id, true, { result: { version: handle.version } });
        return;
      }

      case "api": {
        if (!api || !handle) throw new Error("db-not-ready");
        const { method, url, query, body } = event.data as { method: string; url: string; query: string; body: string };
        const result = await api.handleOffline(method, url, query, body);
        if (method !== "GET") scheduleFlush();
        // счётчик несинхронизированного хвоста — плашке главного потока
        send(id, true, { result: { ...result, pending: api.opLog.pendingOps().length } });
        return;
      }

      case "pending": {
        if (!api) throw new Error("db-not-ready");
        send(id, true, { result: { pending: api.opLog.pendingOps().length } });
        return;
      }

      case "sync": {
        syncing = true;
        try {
          const result = await syncUp((event.data as { csrfToken: string }).csrfToken ?? "");
          send(id, true, { result });
        } finally {
          syncing = false;
          const queued = deferred.splice(0);
          for (const item of queued) {
            // переисполняем через тот же обработчик: БД уже заменена снапшотом
            void handleMessage({ data: item.data } as MessageEvent<WorkerMessage>);
          }
        }
        return;
      }

      case "skipOp": {
        if (!api || !handle) throw new Error("db-not-ready");
        // судья решил забыть упавшую операцию (I4-тупик: иначе она блокирует
        // синк навсегда); хвост после неё остаётся
        api.opLog.clearOps((event.data as { ts: number }).ts);
        await (await getOpfs()).write(handle!.db.serializeBytes());
        send(id, true, { result: { pending: api.opLog.pendingOps().length } });
        return;
      }

      case "exec": {
        if (!handle) throw new Error("db-not-ready");
        const { method, sql, params } = event.data;
        const db = handle.db as unknown as Record<string, (s: string, p?: unknown) => unknown>;
        if (!method || !sql || !(method in db)) throw new Error(`неизвестный метод ${method}`);
        const result = db[method](sql, params);
        if (method !== "get" && method !== "all") scheduleFlush();
        send(id, true, { result });
        return;
      }

      case "transaction": {
        if (!handle) throw new Error("db-not-ready");
        const results = handle.db.transaction(event.data.statements as [string, ...never[]][]);
        scheduleFlush();
        send(id, true, { result: results });
        return;
      }

      case "exportBytes": {
        if (!handle) throw new Error("db-not-ready");
        send(id, true, { result: handle.db.serializeBytes() });
        return;
      }

      case "flush": {
        if (!handle) throw new Error("db-not-ready");
        await (await getOpfs()).write(handle.db.serializeBytes());
        send(id, true, {});
        return;
      }
    }
  } catch (error) {
    send(id, false, { error: (error as Error).message ?? String(error) });
  }
};

self.onmessage = (event: MessageEvent<WorkerMessage>): void => {
  void handleMessage(event);
};
