// src/public/offline/offline-fetch.ts
var mode = "online";
var setMode = (next) => {
  mode = next;
  window.dispatchEvent(new CustomEvent("badmr:offline-mode", { detail: next }));
};
var seq = 0;
var pending = /* @__PURE__ */ new Map();
var worker = null;
var dbReady = null;
var getWorker = () => {
  if (!worker) {
    worker = new Worker("/js/offline-worker.js");
    worker.onmessage = (event) => {
      const { id, ok, result, error } = event.data;
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      if (ok) p.resolve(result);
      else p.reject(new Error(error));
    };
  }
  return worker;
};
var rpc = (msg) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  getWorker().postMessage({ id, ...msg });
});
var ensureOffline = () => dbReady ??= rpc({ op: "ensureDb" });
var active = false;
var isActive = () => active || navigator.onLine === false;
var splitUrl = (u) => {
  const i = u.indexOf("?");
  return i === -1 ? { path: u, query: "" } : { path: u.slice(0, i), query: u.slice(i + 1) };
};
var isApi = (path) => path.startsWith("/api/");
var toJsonBody = (data) => {
  if (data == null) return "";
  if (typeof data === "string") {
    if (!data.trim().startsWith("{")) {
      return JSON.stringify(Object.fromEntries(new URLSearchParams(data)));
    }
    return data;
  }
  return JSON.stringify(data);
};
var offlineApi = async (method, path, query, body) => {
  await ensureOffline();
  return rpc({ op: "api", method, url: path, query, body });
};
var offlineJq = (method, path, query, body) => {
  const d = $.Deferred();
  void offlineApi(method, path, query, body).then(({ status, json }) => {
    if (status === 200) {
      d.resolve(json, "success", { status: 200 });
    } else {
      d.reject({ status, responseJSON: json, getResponseHeader: () => null }, "error", new Error(String(status)));
    }
  }).catch((e) => {
    d.reject({ status: 0, responseJSON: { error: e.message }, getResponseHeader: () => null }, "error", e);
  });
  return d.promise();
};
var activate = () => {
  if (active) return;
  active = true;
  setMode("offline-clean");
  void ensureOffline();
};
var deactivate = () => {
  active = false;
  setMode("online");
};
var installOfflineFetch = () => {
  const origAjax = $.ajax.bind($);
  $.ajax = (...args) => {
    const settings = (typeof args[0] === "string" ? args[1] : args[0]) ?? {};
    const url = typeof args[0] === "string" ? args[0] : settings.url ?? "";
    const { path, query } = splitUrl(url);
    if (!isApi(path)) return origAjax(...args);
    if (isActive()) {
      const method = (settings.type ?? settings.method ?? "GET").toUpperCase();
      return offlineJq(method, path, query, toJsonBody(settings.data));
    }
    const jq = origAjax(...args);
    jq.fail((_xhr, textStatus) => {
      if (textStatus === "error" && (navigator.onLine === false || jq.status === 0)) activate();
    });
    return jq;
  };
  const origFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const { path, query } = splitUrl(url);
    if (isApi(path) && isActive()) {
      const method = (init?.method ?? "GET").toUpperCase();
      const { status, json } = await offlineApi(method, path, query, toJsonBody(init?.body));
      return new Response(JSON.stringify(json), { status, headers: { "Content-Type": "application/json" } });
    }
    return origFetch(input, init);
  };
  window.addEventListener("online", () => {
    if (active) deactivate();
  });
  if (navigator.onLine === false) activate();
};

// src/public/offline/offline-main.ts
installOfflineFetch();
