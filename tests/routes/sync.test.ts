import assert from "node:assert/strict";
import { describe, beforeEach, after, it } from "node:test";
import Express, { type Express as App } from "express";
import SyncRouter from "../../src/routes/sync.ts";
import GameRouter from "../../src/routes/game.ts";
import MatchRouter from "../../src/routes/match.ts";
import UserRouter from "../../src/routes/user.ts";
import promiseMiddleware from "../../src/middleware/promise.ts";
import Repository from "../../src/repositories/common.ts";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import { clean } from "../helpers/migration.ts";
import type { AddressInfo } from "node:net";

const app: App = Express();
app.use(Express.json());
app.use(promiseMiddleware());
app.use((req, _res, next) => {
  (req as unknown as { isAuthenticated: () => boolean }).isAuthenticated = () => true;
  (req as unknown as { user: { id: number } }).user = { id: 1 };
  next();
});
app.use("/api/sync", SyncRouter);
app.use("/api/games", GameRouter);
app.use("/api/matches", MatchRouter);
app.use("/api/users", UserRouter);

const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const db = new Repository().db;

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const dataVersion = (): number =>
  (db.get<{ data_version: number }>("SELECT data_version FROM sync_meta WHERE id = 1") as { data_version: number }).data_version;

// матч двух пар, зарегистрированных на текущий турнир
const seedMatch = async (): Promise<number> => {
  const ids: number[] = [];
  for (const [ln, fn] of [["Тестов", "Алексей"], ["Смирнов", "Борис"], ["Кузнецова", "Вера"], ["Попов", "Григорий"]]) {
    const res = await fetch(`${base}/api/users/create`, {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({ln, fn, pn: "Отчество", rate: 500, sex: "on", city: 1, bd: "1990-01-01"}),
    });
    ids.push(((await res.json()) as { id: number }).id);
  }
  await fetch(`${base}/api/users/register/${ids.join(",")}`);
  const created = await (await fetch(`${base}/api/matches/create`, {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({user_1_id: ids[0], user_2_id: ids[1], user_3_id: ids[2], user_4_id: ids[3]}),
  })).json() as { id: number };
  return created.id;
};

describe("Sync routes", () => {
  beforeEach(async () => {
    await clean();
  });

  it("snapshot — полный дамп БД с версией в заголовке", async () => {
    const res = await fetch(`${base}/api/sync/snapshot`);
    assert.strictEqual(res.status, 200);

    const version = dataVersion();
    assert.strictEqual(res.headers.get("X-Sync-Version"), String(version), "заголовок X-Sync-Version не совпал");

    const tmp = ".data/snapshot-check.sqlite3";
    fs.writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
    try {
      const dump = new DatabaseSync(tmp);
      // дамп открывается и содержит схему прода
      const tables = dump
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all() as { name: string }[];
      const names = tables.map(t => t.name);
      for (const expected of ["user", "tournament", "sync_meta", "game", "match", "rating"]) {
        assert.ok(names.includes(expected), `в дампе нет таблицы ${expected}`);
      }
      const seeded = dump.prepare("SELECT count() AS n FROM sync_meta").get() as { n: number };
      assert.strictEqual(seeded.n, 1);
      dump.close();
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  });

  it("успешная мутация через res.promise увеличивает data_version ровно на 1", async () => {
    const matchId = await seedMatch();
    const before = dataVersion();

    const res = await fetch(`${base}/api/games/current/increase?match_id=${matchId}&team_number=1`, {method: "POST"});
    assert.strictEqual(res.status, 200);

    assert.strictEqual(dataVersion(), before + 1, "data_version должен вырасти ровно на 1");
  });

  it("неудачная мутация не увеличивает data_version", async () => {
    const before = dataVersion();
    // create без игроков — сервис упадёт (NOT NULL), ответ >= 400, версия не растёт
    const res = await fetch(`${base}/api/matches/create`, {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({}),
    });
    assert.ok(res.status >= 400, "создание пустого матча должно падать");
    assert.strictEqual(dataVersion(), before, "инкремент должен срабатывать только на успехе");
  });
});
