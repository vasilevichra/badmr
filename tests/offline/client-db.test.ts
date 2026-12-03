import assert from "node:assert/strict";
import { describe, it, before } from "node:test";
import DB, { initSqlite } from "../../src/public/offline/sqlite-driver.ts";
import { createClientDb, type ClientDbDeps } from "../../src/public/offline/client-db.ts";

before(async () => {
  await initSqlite();
});

// снапшот «сервера»: БД с sync_meta.data_version = 5
const makeSnapshot = (version: number): Uint8Array => {
  const db = new DB(":memory:");
  db.exec("CREATE TABLE sync_meta (id INTEGER PRIMARY KEY CHECK (id = 1), data_version INTEGER NOT NULL)");
  db.run("INSERT INTO sync_meta (id, data_version) VALUES (1, ?)", [version]);
  return db.serializeBytes();
};

// Web Locks с семантикой ifAvailable: занятый лок возвращает null, не очередь
const makeLock = (): ClientDbDeps["lock"] => {
  let held = false;
  return async (fn) => {
    if (held) return null;
    held = true;
    return fn();
  };
};

// хранилище в памяти вместо OPFS
const makeStorage = () => {
  let data: Uint8Array | null = null;
  return {
    read: async () => data,
    write: async (bytes: Uint8Array) => {
      data = bytes;
    },
    get bytes() {
      return data;
    },
  };
};

describe("client-db (ensureDb)", () => {
  it("пустое хранилище: скачивает снапшот, импортирует, возвращает версию", async () => {
    const storage = makeStorage();
    const clientDb = createClientDb({
      lock: makeLock(),
      fetchSnapshot: async () => ({ bytes: makeSnapshot(5), version: 5 }),
      storage,
    });

    const { db, version } = await clientDb.ensureDb();
    assert.strictEqual(version, 5);
    assert.strictEqual(
      db.get<{ data_version: number }>("SELECT data_version FROM sync_meta")?.data_version, 5,
      "снапшот не применился к локальной БД",
    );
    assert.ok(storage.bytes && storage.bytes.length > 0, "снапшот не сохранён в хранилище");
  });

  it("непустое хранилище: открывает сохранённое, сеть не трогает", async () => {
    const storage = makeStorage();
    await storage.write(makeSnapshot(7));
    let fetched = false;
    const clientDb = createClientDb({
      lock: makeLock(),
      fetchSnapshot: async () => {
        fetched = true;
        return { bytes: makeSnapshot(5), version: 5 };
      },
      storage,
    });

    const { db, version } = await clientDb.ensureDb();
    assert.strictEqual(version, 7);
    assert.strictEqual(fetched, false, "снапшот не должен скачиваться при живой локальной БД");
    assert.strictEqual(db.get<{ data_version: number }>("SELECT data_version FROM sync_meta")?.data_version, 7);
  });

  it("вторая вкладка получает offline-db-locked, пока первая держит лок", async () => {
    // обе «вкладки» делят лок и хранилище, но у них свои модули
    const lock = makeLock();
    const storage = makeStorage();
    const tab1 = createClientDb({
      lock,
      fetchSnapshot: async () => ({ bytes: makeSnapshot(1), version: 1 }),
      storage,
    });
    const tab2 = createClientDb({
      lock,
      fetchSnapshot: async () => ({ bytes: makeSnapshot(1), version: 1 }),
      storage,
    });

    await tab1.ensureDb();
    await assert.rejects(() => tab2.ensureDb(), { message: "offline-db-locked" });
  });

  it("повторный ensureDb того же модуля возвращает ту же БД", async () => {
    const clientDb = createClientDb({
      lock: makeLock(),
      fetchSnapshot: async () => ({ bytes: makeSnapshot(3), version: 3 }),
      storage: makeStorage(),
    });
    const a = await clientDb.ensureDb();
    const b = await clientDb.ensureDb();
    assert.strictEqual(a.db, b.db);
  });
});
