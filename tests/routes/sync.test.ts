import assert from "node:assert/strict";
import { describe, beforeEach, after, it } from "node:test";
import Express, { type Express as App } from "express";
import cookieParser from "cookie-parser";
import csrf from "csurf";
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

  it("snapshot не содержит креденшелы и ПДн — дамп доступен любому залогиненному", async () => {
    // дамп качает любой зарегистрированный игрок — секретов в нём быть не должно
    db.run(`UPDATE user SET hashed_password = x'00', phone = '+79001234567',
            email = 'a@b.cd', tg_id = '100', vk_id = '200'
            WHERE id = (SELECT id FROM user LIMIT 1)`);
    const res = await fetch(`${base}/api/sync/snapshot`);
    assert.strictEqual(res.status, 200);

    const tmp = ".data/snapshot-pii.sqlite3";
    fs.writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
    try {
      const dump = new DatabaseSync(tmp);
      const row = dump.prepare(
          "SELECT hashed_password, phone, email, tg_id, vk_id FROM user WHERE id = (SELECT min(id) FROM user)",
      ).get() as Record<string, unknown>;
      for (const col of ["hashed_password", "phone", "email", "tg_id", "vk_id"]) {
        assert.ok(row[col] === null, `в дампе утекает ${col}`);
      }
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

  it("POST /ops: журнал применяется — 200 {applied, version}", async () => {
    const matchId = await seedMatch();
    const stale = dataVersion();
    const inc = (ts: number) => ({ts, method: "POST", url: "/api/games/current/increase", query: `match_id=${matchId}&team_number=1`, body: ""});

    const res = await fetch(`${base}/api/sync/ops`, {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({baseVersion: stale, ops: [inc(1), inc(2)]}),
    });

    assert.strictEqual(res.status, 200);
    const body = await res.json() as { applied: number; version: number };
    assert.strictEqual(body.applied, 2);
    assert.strictEqual(body.version, stale + 2);
    assert.strictEqual(dataVersion(), stale + 2, "middleware-инкремент не должен задваивать счёт");
  });

  it("POST /ops: устаревший baseVersion — 409 без применения", async () => {
    const matchId = await seedMatch();
    const stale = dataVersion();
    const op = {ts: 1, method: "POST", url: "/api/games/current/increase", query: `match_id=${matchId}&team_number=1`, body: ""};

    const res = await fetch(`${base}/api/sync/ops`, {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({baseVersion: stale - 1, ops: [op]}),
    });

    assert.strictEqual(res.status, 409);
    const body = await res.json() as { version: number };
    assert.strictEqual(body.version, stale);
    assert.strictEqual(dataVersion(), stale, "при 409 версия не меняется");
  });

  it("POST /ops: упавшая операция — 422 {applied, failedOp}", async () => {
    await seedMatch();
    const stale = dataVersion();
    const bad = {ts: 1, method: "POST", url: "/api/games/create", query: "", body: JSON.stringify({match_id: "abc"})};

    const res = await fetch(`${base}/api/sync/ops`, {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({baseVersion: stale, ops: [bad]}),
    });

    assert.strictEqual(res.status, 422);
    const body = await res.json() as { applied: number; failedOp: typeof bad };
    assert.strictEqual(body.applied, 0);
    assert.deepStrictEqual(body.failedOp, bad);
  });
});

// CSRF — глобальный в app.ts: офлайн-синк обязан отправлять токен
describe("Sync ops CSRF", () => {
  const csrfApp: App = Express();
  csrfApp.use(Express.json());
  csrfApp.use(cookieParser());
  csrfApp.use(csrf({cookie: true}));
  csrfApp.use((req: Express.Request, _res: Express.Response, next: Express.NextFunction) => {
    (req as unknown as { isAuthenticated: () => boolean }).isAuthenticated = () => true;
    (req as unknown as { user: { id: number } }).user = { id: 1 };
    next();
  });
  csrfApp.use("/api/sync", SyncRouter);
  const csrfServer = csrfApp.listen(0);
  const csrfBase = `http://127.0.0.1:${(csrfServer.address() as AddressInfo).port}`;

  after(async () => {
    await new Promise<void>((resolve) => csrfServer.close(() => resolve()));
  });

  it("POST /ops без CSRF-токена — 403", async () => {
    const res = await fetch(`${csrfBase}/api/sync/ops`, {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({baseVersion: 0, ops: []}),
    });
    assert.strictEqual(res.status, 403);
  });
});
