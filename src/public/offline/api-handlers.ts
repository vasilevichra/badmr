// Реестр офлайн-обработчиков игрового API: url → метод сервиса над
// локальной БД. Формат ответа повторяет res.promise: 200 + JSON напрямую,
// ошибка — status + {error}; незнакомый маршрут — 501 (честное «не
// поддерживается офлайном»), а не падение.
//
// Инвариант: успешный POST применяется локально и одновременно попадает
// в журнал (op_log) — состояние и журнал не расходятся; GET журнал не пишет.
import GameService from "../../services/game.ts";
import MatchService from "../../services/match.ts";
import CourtService from "../../services/court.ts";
import StateService from "../../services/state.ts";
import CommonService from "../../services/common.ts";
import UserService from "../../services/user.ts";
import SettingsService from "../../services/settings.ts";
import TournamentService from "../../services/tournament.ts";
import requestedTournament from "../../tournament-request.ts";
import type DB from "../../db.ts";
import OpLog from "./op-log.ts";

const gameService = new GameService();
const matchService = new MatchService();
const courtService = new CourtService();
const stateService = new StateService();
const commonService = new CommonService();
const userService = new UserService();
const settingsService = new SettingsService();
const tournamentService = new TournamentService();

// значения в карточке — пользовательские данные из БД: экранируем
const esc = (s: unknown): string => String(s ?? "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** Упрощённая карточка игрока для офлайна: серверная (EJS) недоступна
 *  без сети, а судье нужны имя, рейтинг и активность. График рейтинга и
 *  «соседи по столу» остаются онлайн-функциями. */
const playerCardHtml = (userId: number, tournament: number | undefined): string => {
  const u = userService.getById(userId) as
      { lastname: string; firstname: string; patronymic: string | null; birthday: string; age: number; city: string | null } | undefined;
  if (!u) {
    return `<div class="modal-dialog modal-dialog-centered modal-dialog-scrollable">
      <div class="modal-content"><div class="modal-body p-3 text-muted">Игрок #${userId} не найден в локальной базе</div></div>
    </div>`;
  }
  const rating = userService.getRating(userId) as { rating: number } | undefined;
  const matches = userService.getMatchesCount(userId, tournament) as { count: number };
  const games = userService.getGamesCount(userId, tournament) as { count: number };
  const fio = [u.lastname, u.firstname, u.patronymic].filter(Boolean).map(esc).join(" ");
  const rows: string[] = [];
  if (rating) rows.push(`<dt class="col-6">Рейтинг</dt><dd class="col-6">${esc(rating.rating)}</dd>`);
  if (u.city) rows.push(`<dt class="col-6">Город</dt><dd class="col-6">${esc(u.city)}</dd>`);
  if (u.birthday) rows.push(`<dt class="col-6">Дата рождения</dt><dd class="col-6">${esc(u.birthday)} (${esc(u.age)})</dd>`);
  rows.push(`<dt class="col-6">Матчей на турнире</dt><dd class="col-6">${esc(matches.count)}</dd>`);
  rows.push(`<dt class="col-6">Игр на турнире</dt><dd class="col-6">${esc(games.count)}</dd>`);
  // обёртка обязательна: bootstrap в _showElement ищет .modal-dialog
  // (this._dialog) — без неё findOne кидает исключение до
  // classList.add("show"), модалка остаётся с opacity:0 (серый экран)
  return `<div class="modal-dialog modal-xl modal-fullscreen-md-down modal-dialog-centered modal-dialog-scrollable">
    <div class="modal-content">
      <div class="modal-header">
        <h5 class="modal-title">${fio}</h5>
        <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Закрыть"></button>
      </div>
      <div class="modal-body">
        <dl class="row mb-0">${rows.join("")}</dl>
        <p class="text-muted small mt-3 mb-0">Офлайн-карточка: график рейтинга и полная история — онлайн</p>
      </div>
    </div>
  </div>`;
};

interface Ctx {
  url: string;
  query: Record<string, string>;
  body: Record<string, unknown>;
  tournament: number | undefined;
}

interface Entry {
  method: string;
  pattern: RegExp;
  handle: (ctx: Ctx) => unknown;
}

const num = (v: string | undefined): number => Number(v);
const str = (v: string | undefined): string => String(v);

// состав реестра — по фактическому использованию в src/public/js:
// game.js (счёт, подача, свап, создание игры, удаление матча),
// group.js (подбор, сетка 110, стойки), court.js (корты), табло (state)
// экспорт — тесту паритета с серверным реестром реплея (services/sync.ts)
export const REGISTRY: Entry[] = [
  // --- табло матча (game.js) ---
  {method: "GET", pattern: /^\/api\/games\/current$/, handle: ({query}) => gameService.getCurrentByMatchId(num(query.match_id))},
  {method: "POST", pattern: /^\/api\/games\/current\/increase$/, handle: ({query}) => gameService.increaseCurrentByMatchId(num(query.match_id), str(query.team_number))},
  {method: "POST", pattern: /^\/api\/games\/current\/decrease$/, handle: ({query}) => gameService.decreaseCurrentByMatchId(num(query.match_id), str(query.team_number))},
  {method: "POST", pattern: /^\/api\/games\/current\/serve$/, handle: ({query}) => gameService.setCurrentServeByMatchId(num(query.match_id), num(query.user_id))},
  {method: "POST", pattern: /^\/api\/games\/current\/swap$/, handle: ({query}) => gameService.swapCurrentEvenByMatchId(num(query.match_id), str(query.team_number))},

  // --- табло 110 (group.js) ---
  {method: "GET", pattern: /^\/api\/games\/current110$/, handle: ({query, tournament}) => gameService.getCurrentByTeamIds(num(query.team_1_id), num(query.team_2_id), tournament)},
  {method: "POST", pattern: /^\/api\/games\/current110\/increase$/, handle: ({query, tournament}) => gameService.increaseCurrentByTeamIds(num(query.team_1_id), num(query.team_2_id), str(query.team_number), tournament)},
  {method: "POST", pattern: /^\/api\/games\/current110\/decrease$/, handle: ({query, tournament}) => gameService.decreaseCurrentByTeamIds(num(query.team_1_id), num(query.team_2_id), str(query.team_number), tournament)},
  {method: "POST", pattern: /^\/api\/games\/current110\/serve$/, handle: ({query, tournament}) => gameService.setCurrentServeByTeamIds(num(query.team_1_id), num(query.team_2_id), num(query.user_id), tournament)},
  {method: "POST", pattern: /^\/api\/games\/current110\/swap$/, handle: ({query, tournament}) => {
    // как в роуте: невалидный team_number — no-op (null), не «команда 2»
    const teamNumber = query.team_number;
    return teamNumber === "1" || teamNumber === "2"
        ? gameService.swapCurrentEvenByTeamIds(num(query.team_1_id), num(query.team_2_id), teamNumber, tournament)
        : null;
  }},
  {method: "POST", pattern: /^\/api\/games\/current110\/type-pos$/, handle: ({query, tournament}) => gameService.setTypePosByTeamIds(num(query.team_1_id), num(query.team_2_id), num(query.type_pos), tournament)},

  // --- игры и матчи ---
  {method: "POST", pattern: /^\/api\/games\/create$/, handle: ({body}) => {
    const {match_id, lost_1_by, lost_2_by, created_at} = body;
    return gameService.create(num(String(match_id)), (lost_1_by as string) || null, (lost_2_by as string) || null, created_at as string);
  }},
  {method: "GET", pattern: /^\/api\/games\/110\/results$/, handle: ({tournament}) => gameService.getResults(tournament)},
  {method: "GET", pattern: /^\/api\/games\/110\/standings$/, handle: ({query, tournament}) => {
    const group = query.group === undefined ? undefined : num(query.group);
    const basket = query.basket === undefined ? undefined : num(query.basket);
    return matchService.standings110(tournament, group, basket);
  }},
  {method: "GET", pattern: /^\/api\/matches\/unfinished$/, handle: ({tournament}) => matchService.getAllUnfinished(tournament)},
  {method: "GET", pattern: /^\/api\/matches\/bracket110$/, handle: ({query, tournament}) => matchService.bracket110(tournament, num(query.group))},
  {method: "POST", pattern: /^\/api\/matches\/create$/, handle: ({body}) =>
      matchService.create(num(String(body.user_1_id)), num(String(body.user_2_id)), num(String(body.user_3_id)), num(String(body.user_4_id)))},
  {method: "POST", pattern: /^\/api\/matches\/create110$/, handle: ({body, tournament}) =>
      matchService.create110(num(String(body.team_1_id)), num(String(body.team_2_id)), tournament)},
  {method: "POST", pattern: /^\/api\/games\/create110\/(\d+)$/, handle: ({url}) =>
      gameService.create110(num(url.match(/^\/api\/games\/create110\/(\d+)$/)![1]))},
  {method: "POST", pattern: /^\/api\/matches\/delete\/(\d+)$/, handle: ({url}) => matchService.deleteById(num(url.match(/^\/api\/matches\/delete\/(\d+)$/)![1]))},

  // --- подбор (select.js): готовые игроки и вызов на корт ---
  {method: "GET", pattern: /^\/api\/common\/ready\/?$/, handle: ({tournament}) => commonService.ready(tournament)},

  // --- каркас страницы турнира (index.js): без этих GET Promise.all
  // падает и renderPlayers не вызывается — таблица игроков исчезает ---
  // карточка игрока — не /api/*, но перехватывается: офлайн из неё
  // делаем упрощённую (playerCardHtml), полную рендерит только сервер
  {method: "GET", pattern: /^\/web\/players\/(\d+)$/, handle: ({url, tournament}) =>
      playerCardHtml(num(url.match(/^\/web\/players\/(\d+)$/)![1]), tournament)},
  {method: "GET", pattern: /^\/api\/settings\/$/, handle: ({query, tournament}) =>
      settingsService.getAll(tournament, query.relevant !== undefined)},
  {method: "GET", pattern: /^\/api\/tournaments\/paid\/$/, handle: ({tournament}) => tournamentService.isEveryonePaid(tournament)},
  {method: "GET", pattern: /^\/api\/tournaments\/played\/$/, handle: ({tournament}) => tournamentService.hasGames(tournament)},
  {method: "GET", pattern: /^\/api\/users\/$/, handle: ({tournament}) => userService.getAll(tournament)},

  // --- состояние и корты ---
  {method: "GET", pattern: /^\/api\/state\/select/, handle: () => ({results: stateService.select()})},
  {method: "GET", pattern: /^\/api\/courts\/?$/, handle: ({tournament}) => courtService.getAll(tournament)},
  {method: "POST", pattern: /^\/api\/courts\/create$/, handle: ({tournament}) => courtService.create(tournament)},
  {method: "POST", pattern: /^\/api\/courts\/enable$/, handle: ({tournament}) => courtService.enableAll(tournament)},
  {method: "POST", pattern: /^\/api\/courts\/enable\/(\d+)$/, handle: ({url, tournament}) => courtService.enable(num(url.match(/^\/api\/courts\/enable\/(\d+)$/)![1]), tournament)},
  {method: "POST", pattern: /^\/api\/courts\/disable$/, handle: ({tournament}) => courtService.disableAll(tournament)},
  {method: "POST", pattern: /^\/api\/courts\/disable\/(\d+)$/, handle: ({url, tournament}) => courtService.disable(num(url.match(/^\/api\/courts\/disable\/(\d+)$/)![1]), tournament)},
  {method: "POST", pattern: /^\/api\/courts\/delete\/(\d+)$/, handle: ({url}) => courtService.delete(num(url.match(/^\/api\/courts\/delete\/(\d+)$/)![1]))},
];

export interface OfflineResult {
  status: number;
  json: unknown;
}

export class OfflineApi {
  opLog!: OpLog;

  constructor(db: DB) {
    this.opLog = new OpLog(db);
  }

  async handleOffline(method: string, url: string, query: string, body: string): Promise<OfflineResult> {
    const q = Object.fromEntries(new URLSearchParams(query)) as Record<string, string>;
    const parsedBody = body ? (JSON.parse(body) as Record<string, unknown>) : {};
    const ctx: Ctx = {url, query: q, body: parsedBody, tournament: requestedTournament({query: q})};

    const entry = REGISTRY.find(e => e.method === method && e.pattern.test(url));
    if (!entry) {
      return {status: 501, json: {error: `офлайн: ${method} ${url} не поддерживается`}};
    }

    try {
      const json = await Promise.resolve(entry.handle(ctx));
      if (method !== "GET") {
        this.opLog.appendOp({method, url, query, body: body ?? ""});
      }
      return {status: 200, json};
    } catch (error) {
      return {status: (error as {status?: number}).status || 500, json: {error: (error as Error).message}};
    }
  }
}
