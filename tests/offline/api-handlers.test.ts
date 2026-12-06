import assert from "node:assert/strict";
import { describe, beforeEach, it } from "node:test";
import { OfflineApi } from "../../src/public/offline/api-handlers.ts";
import Repository from "../../src/repositories/common.ts";
import UserService from "../../src/services/user.ts";
import MatchService from "../../src/services/match.ts";
import TeamService from "../../src/services/team.ts";
import TeamUserService from "../../src/services/team-user.ts";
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

  it("create110 + games/create110 офлайн: матч и игра создаются, ops в журнале", async () => {
    const userService = new UserService();
    const ids: number[] = [];
    for (let i = 1; i <= 4; i++) {
      const { id } = await userService.create(`Игрок${i}`, "Имя", "Отчество", 500, i % 2 === 1 ? 1 : 0, 1, "1990-01-01");
      ids.push(id);
    }
    await new TeamService().create(1, 1, "Команда 1", 1, 1);
    await new TeamService().create(1, 1, "Команда 2", 2, 2);
    const teamUsers = new TeamUserService();
    await teamUsers.create(1, ids[0], 1);
    await teamUsers.create(1, ids[1], 1);
    await teamUsers.create(2, ids[2], 1);
    await teamUsers.create(2, ids[3], 1);

    const created = await api.handleOffline("POST", "/api/matches/create110", "tournament=1", JSON.stringify({team_1_id: 1, team_2_id: 2}));
    assert.strictEqual(created.status, 200);
    const matchId = (created.json as {id: number}).id;
    assert.ok(matchId > 0);

    const game = await api.handleOffline("POST", `/api/games/create110/${matchId}`, "", "");
    assert.strictEqual(game.status, 200);
    assert.ok((game.json as {id: number}).id > 0, "игра не создалась");

    assert.ok(api.opLog.pendingOps().length >= 2, "операции не попали в журнал синка");
  });

  it("каркас страницы офлайн: settings/paid/played/users отвечают 200 — таблица игроков рендерится", async () => {
    for (const [method, path] of [
      ["GET", "/api/settings/?relevant=1&tournament=1"],
      ["GET", "/api/tournaments/paid/?tournament=1"],
      ["GET", "/api/tournaments/played/?tournament=1"],
      ["GET", "/api/users/?tournament=1"],
    ] as const) {
      const [p, q] = [path.slice(0, path.indexOf("?")), path.slice(path.indexOf("?") + 1)];
      const res = await api.handleOffline(method, p, q, "");
      assert.strictEqual(res.status, 200, `${path} → ${res.status}`);
      if (p.startsWith("/api/settings") || p === "/api/users/") {
        assert.ok(Array.isArray(res.json), `${path} вернул не массив`);
      } else {
        assert.notStrictEqual(res.json, undefined, `${path} — пустой ответ`);
      }
    }
  });

  it("карточка игрока офлайн: /web/players/<id> отдаёт HTML с ФИО", async () => {
    const { userIds } = await seedMatch();
    const res = await api.handleOffline("GET", `/web/players/${userIds[0]}`, "tournament=1", "");
    assert.strictEqual(res.status, 200);
    assert.ok(typeof res.json === "string" && res.json.includes("Тестов"), "карточка без ФИО");
    assert.ok((res.json as string).includes("Матчей на турнире"), "нет счётчика матчей");
    // без .modal-dialog bootstrap в _showElement кидает до classList.add("show")
    assert.ok((res.json as string).includes("modal-dialog"), "нет обёртки модалки");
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
