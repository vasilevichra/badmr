import assert from "node:assert/strict";
import { describe, beforeEach, it } from "node:test";
import SyncService, { REPLAY, type SyncOp } from "../../src/services/sync.ts";
import { REGISTRY } from "../../src/public/offline/api-handlers.ts";
import Repository from "../../src/repositories/common.ts";
import UserService from "../../src/services/user.ts";
import MatchService from "../../src/services/match.ts";
import SyncRepo from "../../src/repositories/sync.ts";
import Vk from "../../src/services/vk.ts";
import { clean } from "../helpers/migration.ts";

const db = new Repository().db;
const syncService = new SyncService();
const syncVersion = (): number =>
    db.get<{ data_version: number }>("SELECT data_version FROM sync_meta WHERE id = 1")!.data_version;

// матч двух пар, зарегистрированных на текущий турнир
const seedMatch = async (): Promise<number> => {
  const userService = new UserService();
  const ids: number[] = [];
  for (const ln of ["Тестов", "Смирнов", "Кузнецова", "Попов"]) {
    const { id } = await userService.create(ln, "Имя", "Отчество", 500, 1, 1, "1990-01-01");
    ids.push(id);
  }
  await userService.registerByIds(ids);
  const { id } = await new MatchService().create(...(ids as [number, number, number, number]));
  return id;
};

// элементарная команда журнала в формате офлайн-клиента
let tsSeq = Date.now();
const op = (url: string, query: string, body = ""): SyncOp =>
    ({ ts: ++tsSeq, method: "POST", url, query, body });

describe("SyncService.applyOps", () => {
  beforeEach(async () => {
    await clean();
  });

  it("реестр реплея покрывает все POST-маршруты клиентского реестра", () => {
    for (const entry of REGISTRY.filter(e => e.method === "POST")) {
      const twin = REPLAY.find(r => r.method === entry.method && r.pattern.source === entry.pattern.source);
      assert.ok(twin, `в реестре реплея нет ${entry.method} ${entry.pattern}`);
    }
  });

  it("обратный паритет: в REPLAY нет маршрутов без клиентского twin (мёртвый реплей)", () => {
    for (const entry of REPLAY) {
      const twin = REGISTRY.find(r => r.method === entry.method && r.pattern.source === entry.pattern.source);
      assert.ok(twin, `в REPLAY лишний маршрут ${entry.method} ${entry.pattern} — клиент его не пишет в журнал`);
    }
  });

  it("два increase из журнала: счёт 2, data_version вырос на 2", async () => {
    const matchId = await seedMatch();
    const inc = op("/api/games/current/increase", `match_id=${matchId}&team_number=1`);
    const before = syncVersion();

    const result = await syncService.applyOps([inc, inc], before);

    assert.strictEqual(result.status, 200);
    assert.strictEqual(result.applied, 2);
    assert.strictEqual(syncVersion(), before + 2, "версия растёт по одной на применённую операцию");
    const g = db.get<{ score_1: number }>(
        "SELECT score_1 FROM game WHERE match_id = ? AND current = 1", [matchId]);
    assert.strictEqual(g?.score_1, 2);
  });

  it("повторный синк того же журнала с тем же baseVersion — 409, счёт не меняется", async () => {
    const matchId = await seedMatch();
    const inc = op("/api/games/current/increase", `match_id=${matchId}&team_number=1`);
    const before = syncVersion();
    await syncService.applyOps([inc, inc], before);

    const again = await syncService.applyOps([inc, inc], before);

    assert.strictEqual(again.status, 409);
    assert.strictEqual(again.applied, 0);
    const g = db.get<{ score_1: number }>(
        "SELECT score_1 FROM game WHERE match_id = ? AND current = 1", [matchId]);
    assert.strictEqual(g?.score_1, 2, "повторный реплей не должен удваивать счёт");
  });

  it("чужие изменения между снапшотом и синком — 409 и ноль применённых", async () => {
    const matchId = await seedMatch();
    const inc = op("/api/games/current/increase", `match_id=${matchId}&team_number=1`);
    const stale = syncVersion();
    new SyncRepo().bumpVersion();

    const result = await syncService.applyOps([inc], stale);

    assert.strictEqual(result.status, 409);
    assert.strictEqual(result.applied, 0);
    assert.ok(result.version !== undefined && result.version > stale, "в ответе актуальная версия");
    assert.equal(db.get("SELECT id FROM game WHERE match_id = ?", [matchId]), undefined,
        "при 409 не применяется ничего");
  });

  it("упавшая операция — 422 {applied, failedOp}, хвост после неё не применяется", async () => {
    const matchId = await seedMatch();
    const inc = op("/api/games/current/increase", `match_id=${matchId}&team_number=1`);
    const bad = op("/api/games/create", "", JSON.stringify({ match_id: "abc" }));
    const after = op("/api/games/current/decrease", `match_id=${matchId}&team_number=1`);
    const before = syncVersion();

    const result = await syncService.applyOps([inc, bad, after], before);

    assert.strictEqual(result.status, 422);
    assert.strictEqual(result.applied, 1);
    assert.deepStrictEqual(result.failedOp, bad);
    assert.strictEqual(syncVersion(), before + 1, "версия растёт только на применённые операции");
  });

  it("реплей уведомляет: завершение матча по журналу доставляет уведомление", async () => {
    const matchId = await seedMatch();
    // Vk — синглтон: у notify.ts тот же инстанс, подменяем доставку шпионом
    const vk = new Vk();
    const sent: string[] = [];
    vk.sendToUser = async (_id: number | string, text: string) => { sent.push(text); };
    vk.sendToChat = async () => {};
    // игрок с привязанным VK — участник матча, не фикстурный пользователь
    db.run("UPDATE user SET vk_id = 'vk-test' WHERE id = (SELECT user_1_id FROM \"match\" WHERE id = ?)", [matchId]);

    // 2 игры по 21 очку (game_point по умолчанию) — журнал реального судьи
    const ops: SyncOp[] = [];
    for (let i = 0; i < 42; i++) {
      ops.push(op("/api/games/current/increase", `match_id=${matchId}&team_number=1`));
    }

    const result = await syncService.applyOps(ops, syncVersion());
    assert.strictEqual(result.status, 200);
    assert.strictEqual(result.applied, 42);

    await new Promise(r => setTimeout(r, 100)); // доставка фоновая (setImmediate)
    assert.strictEqual(sent.length, 1, "одно уведомление о результате матча");
  });
});
