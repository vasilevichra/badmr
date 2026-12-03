// Реплей офлайн-журнала на сервере: элементарные команды судьи
// (increase/decrease/serve/swap/...) вызывают те же сервисы, что вызвал бы
// HTTP-роут с теми же аргументами — уведомления, роутинг сетки и пересчёт
// рейтинга работают без отдельного кода реплея.
//
// Инварианты:
//  - гейт версии: журнал применяется только к базе, с которой судья ушёл
//    в офлайн (baseVersion === data_version); иначе 409 и ноль применённых —
//    реплей поверх чужих изменений не обратим;
//  - атомарность уровня операции: каждая op в своей транзакции вместе с
//    инкрементом версии; первая упавшая операция останавливает журнал —
//    хвост после неё не применяется (422), судья исправит и досинхронизирует;
//  - соответствие url→сервис фиксируется таблицей REPLAY и тестом
//    на покрытие клиентского реестра (tests/services/sync.test.ts).
import GameService from './game.ts';
import MatchService from './match.ts';
import CourtService from './court.ts';
import CommonService from './common.ts';
import requestedTournament from '../tournament-request.ts';
import SyncRepo from '../repositories/sync.ts';
import Repository from '../repositories/common.ts';
import DB from "../db.ts";

/** Элементарная команда журнала (структурно = OpRecord офлайн-клиента). */
export interface SyncOp {
  ts: number;
  method: string;
  url: string;
  query: string;
  body: string;
}

interface ReplayCtx {
  url: string;
  query: Record<string, string>;
  body: Record<string, unknown>;
  tournament: number | undefined;
}

export interface ReplayEntry {
  method: string;
  pattern: RegExp;
  handle: (ctx: ReplayCtx) => unknown;
}

const gameService = new GameService();
const matchService = new MatchService();
const courtService = new CourtService();
const commonService = new CommonService();

const num = (v: string | undefined): number => Number(v);
const str = (v: string | undefined): string => String(v);

// только POST: журнал содержит мутации; GET в журнал не пишется
export const REPLAY: ReplayEntry[] = [
  // --- табло матча ---
  {method: "POST", pattern: /^\/api\/games\/current\/increase$/, handle: ({query}) => gameService.increaseCurrentByMatchId(num(query.match_id), str(query.team_number))},
  {method: "POST", pattern: /^\/api\/games\/current\/decrease$/, handle: ({query}) => gameService.decreaseCurrentByMatchId(num(query.match_id), str(query.team_number))},
  {method: "POST", pattern: /^\/api\/games\/current\/serve$/, handle: ({query}) => gameService.setCurrentServeByMatchId(num(query.match_id), num(query.user_id))},
  {method: "POST", pattern: /^\/api\/games\/current\/swap$/, handle: ({query}) => gameService.swapCurrentEvenByMatchId(num(query.match_id), str(query.team_number))},

  // --- табло 110 ---
  {method: "POST", pattern: /^\/api\/games\/current110\/increase$/, handle: ({query, tournament}) => gameService.increaseCurrentByTeamIds(num(query.team_1_id), num(query.team_2_id), str(query.team_number), tournament)},
  {method: "POST", pattern: /^\/api\/games\/current110\/decrease$/, handle: ({query, tournament}) => gameService.decreaseCurrentByTeamIds(num(query.team_1_id), num(query.team_2_id), str(query.team_number), tournament)},
  {method: "POST", pattern: /^\/api\/games\/current110\/serve$/, handle: ({query, tournament}) => gameService.setCurrentServeByTeamIds(num(query.team_1_id), num(query.team_2_id), num(query.user_id), tournament)},
  {method: "POST", pattern: /^\/api\/games\/current110\/swap$/, handle: ({query, tournament}) => gameService.swapCurrentEvenByTeamIds(num(query.team_1_id), num(query.team_2_id), str(query.team_number), tournament)},
  {method: "POST", pattern: /^\/api\/games\/current110\/type-pos$/, handle: ({query, tournament}) => gameService.setTypePosByTeamIds(num(query.team_1_id), num(query.team_2_id), num(query.type_pos), tournament)},

  // --- игры и матчи ---
  {method: "POST", pattern: /^\/api\/games\/create$/, handle: ({body}) => {
    const {match_id, lost_1_by, lost_2_by, created_at} = body;
    return gameService.create(num(String(match_id)), (lost_1_by as string) || null, (lost_2_by as string) || null, created_at as string);
  }},
  {method: "POST", pattern: /^\/api\/matches\/create$/, handle: ({body}) =>
      matchService.create(num(String(body.user_1_id)), num(String(body.user_2_id)), num(String(body.user_3_id)), num(String(body.user_4_id)))},
  {method: "POST", pattern: /^\/api\/matches\/create110$/, handle: ({body, tournament}) =>
      matchService.create110(num(String(body.team_1_id)), num(String(body.team_2_id)), tournament)},
  {method: "POST", pattern: /^\/api\/games\/create110\/(\d+)$/, handle: ({url}) =>
      gameService.create110(num(url.match(/^\/api\/games\/create110\/(\d+)$/)![1]))},
  {method: "POST", pattern: /^\/api\/matches\/delete\/(\d+)$/, handle: ({url}) => matchService.deleteById(num(url.match(/^\/api\/matches\/delete\/(\d+)$/)![1]))},

  // --- корты ---
  {method: "POST", pattern: /^\/api\/courts\/create$/, handle: ({tournament}) => courtService.create(tournament)},
  {method: "POST", pattern: /^\/api\/courts\/enable$/, handle: ({tournament}) => courtService.enableAll(tournament)},
  {method: "POST", pattern: /^\/api\/courts\/enable\/(\d+)$/, handle: ({url, tournament}) => courtService.enable(num(url.match(/^\/api\/courts\/enable\/(\d+)$/)![1]), tournament)},
  {method: "POST", pattern: /^\/api\/courts\/disable$/, handle: ({tournament}) => courtService.disableAll(tournament)},
  {method: "POST", pattern: /^\/api\/courts\/disable\/(\d+)$/, handle: ({url, tournament}) => courtService.disable(num(url.match(/^\/api\/courts\/disable\/(\d+)$/)![1]), tournament)},
  {method: "POST", pattern: /^\/api\/courts\/delete\/(\d+)$/, handle: ({url}) => courtService.delete(num(url.match(/^\/api\/courts\/delete\/(\d+)$/)![1]))},
];

export type ApplyResult = {
  status: 200 | 409 | 422;
  applied: number;
  version?: number;
  failedOp?: SyncOp;
};

class Sync {
  declare static _instance: Sync | undefined;
  db!: DB;
  syncRepo!: SyncRepo;

  constructor() {
    if (Sync._instance) {
      return Sync._instance;
    }
    Sync._instance = this;

    this.db = new Repository().db;
    this.syncRepo = new SyncRepo();
  }

  /** Реплей журнала с гейтом версии (см. инварианты в шапке файла). */
  applyOps = async (ops: SyncOp[], baseVersion: number): Promise<ApplyResult> => {
    const current = this.syncRepo.version();
    if (baseVersion !== current) {
      return {status: 409, applied: 0, version: current};
    }
    let applied = 0;
    for (const op of ops) {
      try {
        await this.replayOne(op);
        applied++;
      } catch {
        return {status: 422, applied, failedOp: op};
      }
    }
    return {status: 200, applied, version: this.syncRepo.version()};
  };

  /** Одна операция атомарно с инкрементом версии внутри транзакции. */
  private async replayOne(op: SyncOp): Promise<void> {
    const entry = REPLAY.find(r => r.method === op.method && r.pattern.test(op.url));
    if (!entry) {
      throw new Error(`реплей: нет обработчика для ${op.method} ${op.url}`);
    }
    const q = Object.fromEntries(new URLSearchParams(op.query)) as Record<string, string>;
    const body = op.body ? (JSON.parse(op.body) as Record<string, unknown>) : {};
    this.db.exec("BEGIN");
    try {
      await Promise.resolve(entry.handle({url: op.url, query: q, body, tournament: requestedTournament({query: q})}));
      this.syncRepo.bumpVersion();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}

export default Sync;
