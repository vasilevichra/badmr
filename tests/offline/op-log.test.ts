import assert from "node:assert/strict";
import { describe, it, before } from "node:test";
import DB, { initSqlite } from "../../src/public/offline/sqlite-driver.ts";
import OpLog, { type OpRecord } from "../../src/public/offline/op-log.ts";

before(async () => {
  await initSqlite();
});

const op = (ts: number, url = "/api/games/current/increase"): OpRecord => ({
  ts, method: "POST", url, query: "match_id=5&team_number=1", body: "",
});

describe("op-log", () => {
  it("pendingOps возвращает операции по возрастанию ts независимо от порядка вставки", () => {
    const log = new OpLog(new DB(":memory:"));
    log.appendOp(op(300));
    log.appendOp(op(100));
    log.appendOp(op(200));

    assert.deepStrictEqual(
      log.pendingOps().map(o => o.ts), [100, 200, 300],
      "журнал должен реплеиться в исходном порядке ввода",
    );
  });

  it("две операции в одну миллисекунду обе сохраняются, порядок вставки не ломается", () => {
    const log = new OpLog(new DB(":memory:"));
    const a = log.appendOp(op(100, "/api/games/current/increase"));
    const b = log.appendOp(op(100, "/api/games/current/decrease"));
    assert.notStrictEqual(a.ts, b.ts, "ts — первичный ключ, коллизия недопустима");
    assert.deepStrictEqual(log.pendingOps().map(o => o.url), [
      "/api/games/current/increase", "/api/games/current/decrease",
    ]);
  });

  it("clearOps удаляет применённый префикс, неотправленный хвост живёт", () => {
    const log = new OpLog(new DB(":memory:"));
    const first = log.appendOp(op(100));
    const second = log.appendOp(op(200));
    log.appendOp(op(300));

    log.clearOps(second.ts);
    const left = log.pendingOps();
    assert.strictEqual(left.length, 1);
    assert.strictEqual(left[0].ts, 300, "применённый префикс удалён, хвост — жив");
    assert.ok(first.ts < second.ts);
  });

  it("roundtrip через serialize/deserialize: журнал переживает перезапуск", () => {
    const src = new DB(":memory:");
    const log = new OpLog(src);
    log.appendOp(op(100));
    log.appendOp(op(200));

    const dst = new DB(":memory:");
    dst.deserializeBytes(src.serializeBytes());
    assert.deepStrictEqual(new OpLog(dst).pendingOps().map(o => o.ts), [100, 200]);
  });
});
