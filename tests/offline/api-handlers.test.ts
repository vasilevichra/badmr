import assert from "node:assert/strict";
import { describe, beforeEach, it } from "node:test";
import { OfflineApi } from "../../src/public/offline/api-handlers.ts";
import Repository from "../../src/repositories/common.ts";
import UserService from "../../src/services/user.ts";
import MatchService from "../../src/services/match.ts";
import { clean } from "../helpers/migration.ts";

// матч двух пар на текущем турнире
const seedMatch = async (): Promise<{ matchId: number; userIds: number[] }> => {
  const userService = new UserService();
  const ids: number[] = [];
  for (const u of ["Тестов", "Смирнов", "Кузнецова", "Попов"]) {
    const { id } = await userService.create(u, "Имя", "Отчество", 500, 1, 1, "1990-01-01");
    ids.push(id);
  }
  await userService.registerByIds(ids);
  const { id } = await new MatchService().create(...(ids as [number, number, number, number]));
  return { matchId: id, userIds: ids };
};

describe("офлайн-обработчики API", () => {
  let api: OfflineApi;

  beforeEach(async () => {
    await clean();
    api = new OfflineApi(new Repository().db);
    // clean() не знает клиентскую таблицу op_log — чистим через сам журнал
    api.opLog.clearOps(Number.MAX_SAFE_INTEGER);
  });

  it("increase ×2 → счёт 2, decrease → 1 (карман судьи работает офлайн)", async () => {
    const { matchId } = await seedMatch();
    const q = `match_id=${matchId}&team_number=1`;

    await api.handleOffline("POST", "/api/games/current/increase", q, "");
    await api.handleOffline("POST", "/api/games/current/increase", q, "");

    const res = await api.handleOffline("GET", "/api/games/current", `match_id=${matchId}`, "");
    assert.strictEqual(res.status, 200);
    assert.strictEqual((res.json as { score_1: number }).score_1, 2);

    await api.handleOffline("POST", "/api/games/current/decrease", q, "");
    const after = await api.handleOffline("GET", "/api/games/current", `match_id=${matchId}`, "");
    assert.strictEqual((after.json as { score_1: number }).score_1, 1);
  });

  it("swap на 0:0 переносит чётность другому игроку пары", async () => {
    const { matchId, userIds } = await seedMatch();

    const res = await api.handleOffline("POST", "/api/games/current/swap", `match_id=${matchId}&team_number=1`, "");
    assert.strictEqual(res.status, 200);

    const game = await api.handleOffline("GET", "/api/games/current", `match_id=${matchId}`, "");
    assert.strictEqual((game.json as { even_1_user_id: number }).even_1_user_id, userIds[1],
        "чётность пары 1 должна перейти второму игроку");
  });

  it("каждый успешный POST пишет запись в журнал, GET — не пишет", async () => {
    const { matchId } = await seedMatch();
    const q = `match_id=${matchId}&team_number=1`;

    await api.handleOffline("POST", "/api/games/current/increase", q, "");
    await api.handleOffline("GET", "/api/games/current", `match_id=${matchId}`, "");
    await api.handleOffline("POST", "/api/games/current/decrease", q, "");

    const ops = api.opLog.pendingOps();
    assert.deepStrictEqual(ops.map(o => o.url), [
      "/api/games/current/increase",
      "/api/games/current/decrease",
    ], "в журнале только мутации в порядке ввода");
    assert.strictEqual(ops[0].query, q, "журнал хранит вызов в формате роута");
  });

  it("маршрут вне реестра — 501, а не падение", async () => {
    const res = await api.handleOffline("POST", "/api/teams/1/city/2", "", "");
    assert.strictEqual(res.status, 501);
  });

  it("ошибка сервиса — 500 с {error}, как у res.promise", async () => {
    // create без match_id: NaN уйдёт в INSERT и упадёт на биндинге
    const res = await api.handleOffline("POST", "/api/games/create", "", "{}");
    assert.strictEqual(res.status, 500);
    assert.ok(typeof (res.json as { error: string }).error === "string");
  });
});
