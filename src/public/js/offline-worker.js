// src/public/offline/db-worker.ts
self.onmessage = (event) => {
  const { id, op } = event.data;
  if (op === "ping") {
    self.postMessage({ id, ok: true, result: "pong" });
  }
};
