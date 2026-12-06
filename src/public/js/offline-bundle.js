/* badmr:setImmediate-polyfill */
if (typeof setImmediate === 'undefined') { globalThis.setImmediate = (fn, ...args) => setTimeout(fn, 0, ...args); }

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
    worker = new Worker("/js/offline-worker.js", { type: "module" });
    worker.onmessage = (event) => {
      const { id, ok, result, error } = event.data;
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      if (ok) p.resolve(result);
      else p.reject(new Error(error));
    };
    worker.onerror = (event) => {
      const message = `worker: ${event.message || "\u043E\u0448\u0438\u0431\u043A\u0430 \u0437\u0430\u0433\u0440\u0443\u0437\u043A\u0438"}`;
      console.error("[offline]", message, event.filename, event.lineno);
      for (const p of pending.values()) p.reject(new Error(message));
      pending.clear();
    };
    worker.onmessageerror = () => {
      console.error("[offline] worker: \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0435 \u043D\u0435 \u0434\u0435\u0441\u0435\u0440\u0438\u0430\u043B\u0438\u0437\u043E\u0432\u0430\u043B\u043E\u0441\u044C");
    };
  }
  return worker;
};
var rpc = (msg) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  getWorker().postMessage({ id, ...msg });
});
var ensureOffline = () => dbReady ??= rpc({ op: "ensureDb" }).catch((e) => {
  dbReady = null;
  throw e;
});
var pendingCount = () => rpc({ op: "pending" }).then((r) => r.pending).catch(() => 0);
var active = false;
var isActive = () => active || navigator.onLine === false;
var splitUrl = (u) => {
  const i = u.indexOf("?");
  return i === -1 ? { path: u, query: "" } : { path: u.slice(0, i), query: u.slice(i + 1) };
};
var isApi = (path) => path.startsWith("/api/") || /^\/web\/players\/\d+$/.test(path);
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
  const result = await rpc({ op: "api", method, url: path, query, body });
  if (method !== "GET") {
    window.dispatchEvent(new CustomEvent("badmr:pending", { detail: result.pending }));
  }
  return result;
};
var offlineJq = (method, path, query, body, settings = {}) => {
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
  const promise = d.promise();
  if (settings.success) promise.done(settings.success);
  if (settings.error) promise.fail(settings.error);
  if (settings.complete) promise.always(settings.complete);
  return promise;
};
var activate = () => {
  if (active) return;
  active = true;
  window.__badmrOffline = true;
  setMode("offline-clean");
  void ensureOffline().catch((e) => {
    if (e.message === "offline-db-locked") {
      active = false;
      setMode("locked");
    } else {
      window.dispatchEvent(new CustomEvent("badmr:offline-error", { detail: e.message }));
    }
  });
};
var prime = () => {
  if (document.body.dataset.user !== "1") return;
  void ensureOffline().catch((e) => {
    console.error("[offline] prime:", e.message);
    const text = document.getElementById("offline-plate-text");
    if (text) text.textContent = `\u041E\u0444\u043B\u0430\u0439\u043D-\u0440\u0435\u0436\u0438\u043C \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D: ${e.message}`;
    document.getElementById("offline-plate")?.classList.remove("d-none");
  });
};
var deactivate = () => {
  active = false;
  window.__badmrOffline = false;
  setMode("online");
};
var goOnline = deactivate;
var installOfflineFetch = () => {
  const origAjax = $.ajax.bind($);
  $.ajax = (...args) => {
    const settings = (typeof args[0] === "string" ? args[1] : args[0]) ?? {};
    const url = typeof args[0] === "string" ? args[0] : settings.url ?? "";
    const { path, query } = splitUrl(url);
    if (!isApi(path)) return origAjax(...args);
    if (isActive()) {
      if (!active) activate();
      const method = (settings.type ?? settings.method ?? "GET").toUpperCase();
      return offlineJq(method, path, query, toJsonBody(settings.data), settings);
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
  if (navigator.onLine === false) activate();
  prime();
};

// src/public/offline/sync.ts
var csrfToken = () => document.querySelector('meta[name="csrf-token"]')?.getAttribute("content") ?? "";
var plate = () => document.getElementById("offline-plate");
var plateText = () => document.getElementById("offline-plate-text");
var plateButton = () => document.getElementById("offline-plate-sync");
var show = (text, withButton, kind) => {
  const p = plate();
  if (!p) return;
  last = { text, withButton, kind };
  p.classList.remove("d-none", "off", "syncing", "conflict", "locked");
  p.classList.add(kind);
  p.classList.toggle("d-none", modalOpen);
  plateText().textContent = text;
  plateButton().classList.toggle("d-none", !withButton);
};
var hide = () => {
  last = null;
  plate()?.classList.add("d-none");
};
var modalOpen = false;
var last = null;
var restore = () => {
  const p = plate();
  if (!p || modalOpen || !last) return;
  p.classList.remove("d-none", "off", "syncing", "conflict", "locked");
  p.classList.add(last.kind);
  plateText().textContent = last.text;
  plateButton().classList.toggle("d-none", !last.withButton);
};
var retryTimer = null;
var scheduleRetry = (delay = 3e4) => {
  if (retryTimer || !navigator.onLine) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void syncNow();
  }, delay);
};
var refreshPending = async () => {
  const pending2 = await pendingCount();
  show(pending2 > 0 ? `\u2195 ${pending2}` : "", false, "off");
};
var failedTs = 0;
var syncNow = async () => {
  show("\u0421\u0438\u043D\u0445\u0440\u043E\u043D\u0438\u0437\u0430\u0446\u0438\u044F\u2026", false, "sync");
  if (failedTs > 0) {
    await rpc({ op: "skipOp", ts: failedTs }).catch(() => {
    });
    failedTs = 0;
  }
  try {
    const r = await rpc(
      { op: "sync", csrfToken: csrfToken() }
    );
    if (r.status === 409) {
      show("\u041A\u043E\u043D\u0444\u043B\u0438\u043A\u0442 \u2014 \u0434\u0430\u043D\u043D\u044B\u0435 \u043E\u0431\u043D\u043E\u0432\u043B\u0435\u043D\u044B \u0441 \u0434\u0440\u0443\u0433\u043E\u0433\u043E \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0430, \u043F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u0435 \u0441\u0438\u043D\u043A", true, "conflict");
      scheduleRetry();
      return;
    }
    if (r.status === 422) {
      failedTs = r.failedTs;
      show("\u041A\u043E\u043D\u0444\u043B\u0438\u043A\u0442 \u2014 \u043E\u043F\u0435\u0440\u0430\u0446\u0438\u044F \u043D\u0435 \u043F\u0440\u0438\u043C\u0435\u043D\u0438\u043B\u0430\u0441\u044C; \u043A\u043D\u043E\u043F\u043A\u0430 \u043F\u0440\u043E\u043F\u0443\u0441\u0442\u0438\u0442 \u0435\u0451 \u0438 \u0434\u043E\u0441\u0438\u043D\u0445\u0440\u043E\u043D\u0438\u0437\u0438\u0440\u0443\u0435\u0442", true, "conflict");
      return;
    }
    if (navigator.onLine) {
      goOnline();
      hide();
      return;
    }
    await refreshPending();
  } catch {
    scheduleRetry();
    await refreshPending();
  }
};
var installSyncUi = () => {
  window.addEventListener("badmr:offline-mode", (event) => {
    const detail = event.detail;
    if (detail === "online") {
      hide();
    } else if (detail === "locked") {
      show("\u041E\u0444\u043B\u0430\u0439\u043D-\u0440\u0435\u0436\u0438\u043C \u0443\u0436\u0435 \u0430\u043A\u0442\u0438\u0432\u0435\u043D \u0432 \u0434\u0440\u0443\u0433\u043E\u0439 \u0432\u043A\u043B\u0430\u0434\u043A\u0435", false, "locked");
    } else {
      void refreshPending();
    }
  });
  window.addEventListener("badmr:offline-error", (event) => {
    show(`\u041E\u0444\u043B\u0430\u0439\u043D \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D: ${event.detail}`, false, "off");
  });
  window.addEventListener("online", () => void syncNow());
  window.addEventListener("badmr:pending", (event) => {
    const pending2 = event.detail;
    show(pending2 > 0 ? `\u2195 ${pending2}` : "", false, "off");
    if (pending2 > 0 && navigator.onLine) scheduleRetry(2e3);
  });
  plateButton()?.addEventListener("click", () => void syncNow());
  if (navigator.onLine === false) {
    void refreshPending();
  } else {
    void ensureOffline().then(async () => {
      if (navigator.onLine && await pendingCount() > 0) void syncNow();
    }).catch(() => {
    });
  }
  document.addEventListener("show.bs.modal", () => {
    modalOpen = true;
    plate()?.classList.add("d-none");
  });
  document.addEventListener("hidden.bs.modal", () => {
    modalOpen = false;
    restore();
  });
};

// src/public/offline/offline-main.ts
installOfflineFetch();
installSyncUi();
