// Перехват запросов страницы в офлайне (главный поток, без тестов по
// конвенции проекта; поведение проверяется приёмкой задачи 11).
//
// Включается, когда navigator.onLine === false, либо после первого
// сетевого сбоя ($.ajax/fetch со status 0) — транзиентный разрыв во
// время игры самый частый реальный случай. По событию online перехват
// выключается (синк вешается на то же событие в sync.ts, задача 10).
//
// Режим публикуется событием badmr:offline-mode (detail: Mode):
//  - online          — плашка скрыта;
//  - offline-pending — есть несинхронизированные операции (N в detail2? нет — счётчик слушатель берёт сам);
//  - offline-clean   — офлайн без изменений.
declare const $: any;

export type Mode = "online" | "offline-pending" | "offline-clean" | "locked";

let mode: Mode = "online";

export const getMode = (): Mode => mode;

export const setMode = (next: Mode): void => {
  mode = next;
  window.dispatchEvent(new CustomEvent("badmr:offline-mode", { detail: next }));
};

// --- RPC к воркеру (см. db-worker.ts) ---
let seq = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

let worker: Worker | null = null;
let dbReady: Promise<unknown> | null = null;

const getWorker = (): Worker => {
  if (!worker) {
    // module-воркер: бандл содержит import.meta из глюев sqlite-wasm —
    // классический воркер падает SyntaxError на парсе и молчит навсегда
    worker = new Worker("/js/offline-worker.js", { type: "module" });
    worker.onmessage = (event: MessageEvent) => {
      const { id, ok, result, error } = event.data;
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      if (ok) p.resolve(result);
      else p.reject(new Error(error));
    };
    // воркер не загрузился/упал при старте: без этого rpc-промисы висят
    // вечно, а ошибка исчезает бесследно (диагностика iOS 03.12)
    worker.onerror = (event: ErrorEvent) => {
      const message = `worker: ${event.message || "ошибка загрузки"}`;
      console.error("[offline]", message, event.filename, event.lineno);
      for (const p of pending.values()) p.reject(new Error(message));
      pending.clear();
    };
    worker.onmessageerror = () => {
      console.error("[offline] worker: сообщение не десериализовалось");
    };
  }
  return worker;
};

const rpc = <T>(msg: Record<string, unknown>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    getWorker().postMessage({ id, ...msg });
  });

export { rpc };

/** Готовность локальной БД воркера — нужна и синку (задача 10).
 *  Отказ (например, offline-db-locked) не кэшируется навсегда: лок может
 *  освободиться — повторная попытка при следующем обращении. */
export const ensureOffline = (): Promise<unknown> =>
  (dbReady ??= rpc({ op: "ensureDb" }).catch((e: Error) => {
    dbReady = null;
    throw e;
  }));

/** Журнал несинхронизированных операций — счётчик для плашки. */
export const pendingCount = (): Promise<number> =>
  rpc<{ pending: number }>({ op: "pending" }).then(r => r.pending).catch(() => 0);

let active = false;

const isActive = (): boolean => active || navigator.onLine === false;

const splitUrl = (u: string): { path: string; query: string } => {
  const i = u.indexOf("?");
  return i === -1 ? { path: u, query: "" } : { path: u.slice(0, i), query: u.slice(i + 1) };
};

const isApi = (path: string): boolean =>
    path.startsWith("/api/") || /^\/web\/players\/\d+$/.test(path);

// тело запроса приводится к одному формату журнала (JSON-строка):
// jQuery к этому моменту мог уже сериализовать данные в urlencoded
const toJsonBody = (data: unknown): string => {
  if (data == null) return "";
  if (typeof data === "string") {
    if (!data.trim().startsWith("{")) {
      return JSON.stringify(Object.fromEntries(new URLSearchParams(data)));
    }
    return data;
  }
  return JSON.stringify(data);
};

interface ApiResult {
  status: number;
  json: unknown;
  pending: number;
}

const offlineApi = async (method: string, path: string, query: string, body: string): Promise<ApiResult> => {
  await ensureOffline();
  const result = await rpc<ApiResult>({ op: "api", method, url: path, query, body });
  // мутация в офлайне: плашке — счётчик хвоста, синку — повод дотянуть
  // его самому: события online может не быть (перехват включился от
  // разового сбоя при живой сети), кнопки у обычного офлайна нет
  if (method !== "GET") {
    window.dispatchEvent(new CustomEvent("badmr:pending", { detail: result.pending }));
  }
  return result;
};

// ответ в форме jqXHR: resolve(data, 'success', xhrLike) питает и
// колбэки $.post, и .done/.then вызывателей; ошибки — reject с фейковым
// xhr, у которого читают status и responseJSON
const offlineJq = (method: string, path: string, query: string, body: string, settings: {
  success?: unknown;
  error?: unknown;
  complete?: unknown;
} = {}): any => {
  const d = $.Deferred();
  void offlineApi(method, path, query, body)
    .then(({ status, json }) => {
      if (status === 200) {
        d.resolve(json, "success", { status: 200 });
      } else {
        d.reject({ status, responseJSON: json, getResponseHeader: () => null }, "error", new Error(String(status)));
      }
    })
    .catch((e: Error) => {
      d.reject({ status: 0, responseJSON: { error: e.message }, getResponseHeader: () => null }, "error", e);
    });
  // success/error/complete из настроек jQuery обрабатывал в родном
  // транспорте, который мы заменили: без ручной навески group.js
  // (createMatch с success:) и $.post(url, {}, cb) молча теряют колбэки
  const promise = d.promise();
  if (settings.success) promise.done(settings.success);
  if (settings.error) promise.fail(settings.error);
  if (settings.complete) promise.always(settings.complete);
  return promise;
};

const activate = (): void => {
  if (active) return;
  active = true;
  // флаг для lib.js: не-API запросы (/web/players и пр.) перехватом не
  // покрыты — их статус-0 сбой не должен давать тост «нет связи с сервером»
  (window as unknown as { __badmrOffline: boolean }).__badmrOffline = true;
  setMode("offline-clean");
  void ensureOffline().catch((e: Error) => {
    // писатель один: лок держит вкладка за «судейским планшетом» —
    // этой вкладке остаётся только чтение, сообщаем плашкой
    if (e.message === "offline-db-locked") {
      active = false;
      setMode("locked");
    } else {
      // локальная БД не поднялась (нет снапшота: аноним или первый
      // визит мимо сети; падение воркера): страница выглядит живой,
      // но все запросы мертвы — причина должна быть на плашке
      window.dispatchEvent(new CustomEvent("badmr:offline-error", { detail: e.message }));
    }
  });
};

// Прогрев при старте онлайн: снапшот в OPFS должен лежать ДО ухода в
// офлайн — офлайн его скачать неоткуда (пустой OPFS + авиарежим =
// нерабочий офлайн-режим). Тихо: лок второй вкладки — норма для
// онлайн-вкладки-читателя, баннер locked показываем только при
// реальной попытке уйти в офлайн (activate).
const prime = (): void => {
  // аноним снапшот не получит (роут под авторизацией) — не дёргаем
  if (document.body.dataset.user !== "1") return;
  void ensureOffline().catch((e: Error) => {
    // на iOS сбои тут (воркер, wasm, OPFS, лок) пропадали без следа —
    // показываем на плашке напрямую, режим не переключаем
    console.error("[offline] prime:", e.message);
    const text = document.getElementById("offline-plate-text");
    if (text) text.textContent = `Офлайн-режим недоступен: ${e.message}`;
    document.getElementById("offline-plate")?.classList.remove("d-none");
  });
};

const deactivate = (): void => {
  active = false;
  (window as unknown as { __badmrOffline: boolean }).__badmrOffline = false;
  setMode("online");
};

/** Явный возврат в онлайн после успешного синка (кнопка/авто-синк):
 *  сетевой сбой, включивший перехват, мог случиться без события online. */
export const goOnline = deactivate;

export const installOfflineFetch = (): void => {
  const origAjax = $.ajax.bind($);
  $.ajax = (...args: any[]) => {
    const settings = (typeof args[0] === "string" ? args[1] : args[0]) ?? {};
    const url: string = typeof args[0] === "string" ? args[0] : settings.url ?? "";
    const { path, query } = splitUrl(url);
    if (!isApi(path)) return origAjax(...args);

    if (isActive()) {
      // клик уже в авиарежиме: перехват не успел включиться через сбой
      // сети (isActive срабатывает по navigator.onLine раньше activate) —
      // включаем режим и плашку здесь, идемпотентно
      if (!active) activate();
      const method = (settings.type ?? settings.method ?? "GET").toUpperCase();
      return offlineJq(method, path, query, toJsonBody(settings.data), settings);
    }

    const jq = origAjax(...args);
    // сетевой сбой во время игры: включаем офлайн; сам провалившийся
    // запрос не переповторяем — судья нажмёт ещё раз, поле живое
    jq.fail((_xhr: any, textStatus: string) => {
      if (textStatus === "error" && (navigator.onLine === false || jq.status === 0)) activate();
    });
    return jq;
  };

  const origFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const { path, query } = splitUrl(url);
    if (isApi(path) && isActive()) {
      if (!active) activate();
      const method = (init?.method ?? "GET").toUpperCase();
      const { status, json } = await offlineApi(method, path, query, toJsonBody(init?.body));
      return new Response(JSON.stringify(json), { status, headers: { "Content-Type": "application/json" } });
    }
    return origFetch(input, init);
  };

  window.addEventListener("online", () => {
    if (active) deactivate();
  });

  // старт уже офлайн (открыли кешированную страницу в авиарежиме)
  if (navigator.onLine === false) activate();
  // онлайн-старт: готовим локальную БД заранее (см. prime)
  prime();
};
