import assert from "node:assert/strict";
import { describe, it, before } from "node:test";
import DB, { initSqlite } from "../../src/public/offline/sqlite-driver.ts";

before(async () => {
  await initSqlite();
});

describe("OfflineDB (sqlite-driver)", () => {
  it("run возвращает lastInsertRowid, как db.ts", () => {
    const db = new DB(":memory:");
    db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)");
    assert.strictEqual(db.run("INSERT INTO t (v) VALUES (?)", ["a"]).id, 1);
    assert.strictEqual(db.run("INSERT INTO t (v) VALUES (?)", ["b"]).id, 2);
  });

  it("get возвращает обычный объект (не null-прототип) в обеих формах параметров", () => {
    const db = new DB(":memory:");
    db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)");
    db.run("INSERT INTO t (v) VALUES (?), (?)", ["a", "b"]);

    const byPos = db.get<{ id: number; v: string }>("SELECT * FROM t WHERE id = ?", [1]);
    assert.ok(byPos, "поисковая вставка не нашла строку");
    assert.strictEqual(byPos.v, "a");
    assert.strictEqual(Object.getPrototypeOf(byPos), Object.prototype, "строка с null-прототипом");

    db.run("INSERT INTO t (v) VALUES (:v)", { ":v": "c" });
    const byName = db.get<{ id: number; v: string }>("SELECT * FROM t WHERE v = :v", { ":v": "c" });
    assert.ok(byName, "именованный параметр не сработал");
    assert.strictEqual(byName.id, 3);
  });

  it("all мапит строки в обычные объекты", () => {
    const db = new DB(":memory:");
    db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)");
    db.run("INSERT INTO t (v) VALUES (?), (?)", ["a", "b"]);
    const rows = db.all<{ id: number; v: string }>("SELECT * FROM t ORDER BY id");
    assert.deepStrictEqual(rows, [{ id: 1, v: "a" }, { id: 2, v: "b" }]);
  });

  it("transaction атомарна: сбой середины откатывает начало", () => {
    const db = new DB(":memory:");
    db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT UNIQUE)");
    assert.throws(() => db.transaction([
      ["INSERT INTO t (v) VALUES (?)", "x"],
      ["INSERT INTO t (v) VALUES (?)", "x"], // дубликат UNIQUE — сбой середины
    ]));
    assert.strictEqual(db.get<{ n: number }>("SELECT count(*) AS n FROM t")?.n, 0);
  });

  it("serialize/deserialize — перенос БД байтами", () => {
    const src = new DB(":memory:");
    src.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)");
    src.run("INSERT INTO t (v) VALUES (?)", ["snap"]);

    const bytes = src.serializeBytes();
    assert.ok(bytes instanceof Uint8Array && bytes.length > 0);

    const dst = new DB(":memory:");
    dst.deserializeBytes(bytes);
    assert.strictEqual(dst.get<{ n: number }>("SELECT count(*) AS n FROM t")?.n, 1);
    assert.strictEqual(dst.get<{ v: string }>("SELECT v FROM t LIMIT 1")?.v, "snap");
  });

  it("после deserializeBytes запись возможна (szBuf ≠ размер дампа)", () => {
    // memdb растёт только в пределах szBuf из sqlite3_deserialize: если
    // он равен размеру дампа, первая же запись даёт SQLITE_FULL
    // (кейс: op_log создаётся сразу после импорта снапшота в ensureDb)
    const src = new DB(":memory:");
    src.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)");
    src.run("INSERT INTO t (v) VALUES (?)", ["snap"]);

    const dst = new DB(":memory:");
    dst.deserializeBytes(src.serializeBytes());
    dst.exec("CREATE TABLE IF NOT EXISTS op_log (ts INTEGER PRIMARY KEY)");
    dst.run("INSERT INTO op_log (ts) VALUES (?)", [1]);
    assert.strictEqual(dst.get<{ n: number }>("SELECT count(*) AS n FROM op_log")?.n, 1);
  });
});
