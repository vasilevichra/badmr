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

interface WorkerMessage {
  id: number;
  op: "ensureDb" | "exec" | "transaction" | "exportBytes" | "flush" | "api" | "pending";
  method?: "run" | "get" | "all" | "exec";
  sql?: string;
  params?: unknown;
  statements?: [string, ...unknown[]][];
  url?: string;
  query?: string;
  body?: string;
}

let clientDb: ClientDb | null = null;
let handle: DbHandle | null = null;
// реестр офлайн-обработчиков: сервисы обязаны собраться уже поверх
// живой БД, поэтому модуль импортируется после setLiveDb
interface OfflineApiLike {
  handleOffline(method: string, url: string, query: string, body: string): Promise<{ status: number; json: unknown }>;
  opLog: { pendingOps(): { ts: number }[] };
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
    })();
  }, 1000);
};

const send = (id: number, ok: boolean, payload: object = {}) => {
  (self as unknown as Worker).postMessage({ id, ok, ...payload });
};

self.onmessage = async (event: MessageEvent<WorkerMessage>) => {
  const { id, op } = event.data;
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
