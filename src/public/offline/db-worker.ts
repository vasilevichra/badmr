// Воркер офлайн-режима: держит локальную БД (OfflineDB) и расчётный слой.
// Протокол сообщений — в задаче 3 плана offline-pwa; каркас принимает
// ping и отвечает, чтобы сборка и подключение воркера проверялись до
// наполнения.

self.onmessage = (event: MessageEvent) => {
  const { id, op } = event.data;
  if (op === "ping") {
    self.postMessage({ id, ok: true, result: "pong" });
  }
};
