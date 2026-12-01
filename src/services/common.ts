import type { CalculatedPair, ReadyRow } from "../repositories/common.ts";
import Repository from "../repositories/common.ts";
import UserRepository from "../repositories/user.ts";
import SettingsService from "./settings.ts";
const settingsService = new SettingsService();
import CourtService from "./court.ts";
const courtService = new CourtService();
import {buildCandidates, fitThreeGameModel, optimize, PRIORITY} from "./pairing.ts";
import type { Request } from "express";

/**
 * Система 50%: фаворит по моментуму должен играть «вверх или на равных».
 * Фаворит пары — большее число выигравших последний матч игроков; при
 * равенстве — больший процент выигранных матчей на турнире (количество
 * побед несправедливо при разном числе сыгранных матчей; при равенстве
 * обоих показателей матчап нейтрален). Матчап правильный, если сумма
 * рейтингов фаворита не больше суммы рейтингов соперников. Возвращаются
 * только правильные матчапы; если таких нет — исходный список
 * (настройка игнорируется, чтобы не блокировать подбор вовсе).
 */
const filterFifty = (candidates: CalculatedPair[]): CalculatedPair[] => {
  const winsLast = (p: ReadyRow[]) =>
    p.reduce((n, x) => n + (x.won === 1 ? 1 : 0), 0);
  // сравнение винрейтов перекрёстным умножением — без деления и его
  // погрешностей; пара без сыгранных матчей имеет винрейт 0
  const winsMore = (p: ReadyRow[], q: ReadyRow[]) => {
    const wins1 = p[0].wins + p[1].wins;
    const wins2 = q[0].wins + q[1].wins;
    const matches1 = p[0].matches + p[1].matches;
    const matches2 = q[0].matches + q[1].matches;
    return wins1 * matches2 > wins2 * matches1;
  };
  const sum = (p: ReadyRow[]) => p[0].rating + p[1].rating;
  // фаворит матчапа по моментуму: 1 — players1, 2 — players2,
  // 0 — нейтральный матчап (исходы последних матчей и винрейты равны)
  const favoriteOf = ({ players1, players2 }: CalculatedPair): 0 | 1 | 2 => {
    const wl1 = winsLast(players1 as ReadyRow[]);
    const wl2 = winsLast(players2 as ReadyRow[]);
    if (wl1 !== wl2) {
      return wl1 > wl2 ? 1 : 2;
    }
    if (winsMore(players1 as ReadyRow[], players2 as ReadyRow[])) {
      return 1;
    }
    if (winsMore(players2 as ReadyRow[], players1 as ReadyRow[])) {
      return 2;
    }
    return 0;
  };
  const correct = (pair: CalculatedPair) => {
    const fav = favoriteOf(pair);
    return fav === 0 ||
      (fav === 1
        ? sum(pair.players1 as ReadyRow[]) <= sum(pair.players2 as ReadyRow[])
        : sum(pair.players2 as ReadyRow[]) <= sum(pair.players1 as ReadyRow[]));
  };
  const filtered = candidates.filter(correct);
  const result = filtered.length > 0 ? filtered : candidates;
  // помечаем фаворита каждой возвращённой пары — в том числе в fallback,
  // где матчап может быть «неправильным», но фаворит по моментуму тот же
  for (const pair of result) {
    pair.favorite = favoriteOf(pair);
  }
  return result;
};

// предохранители автоподстройки дельты (не настройки): результат
// ограничен диапазоном [DELTA_MIN, DELTA_MAX], шаг сужения/расширения ±15%
const DELTA_MIN = 10;
const DELTA_MAX = 300;
const DELTA_AUTO_SHIFT = 0.15;

class Common {
  declare static _instance: Common | undefined;
  repository!: Repository;
  userRepository!: UserRepository;

  /**
   * Создаёт singleton-экземпляр. Повторные вызовы конструктора
   * возвращают существующий экземпляр вместо создания нового.
   */
  constructor() {
    if (Common._instance) {
      return Common._instance;
    }
    Common._instance = this;

    this.repository = new Repository();
    this.userRepository = new UserRepository();
  }

  /**
   * Определяет тип устройства клиента: на отладочном зеркале m.badmr.ru —
   * всегда "phone" независимо от User-Agent (можно смотреть мобильную
   * вёрстку с десктопа), иначе — по заголовку User-Agent.
   * @param req Express-запрос с применённым middleware `express-useragent`.
   * @returns "phone" для мобильных User-Agent и зеркала m.*, иначе "desktop".
   */
  device = (req: Request) => {
    const host = req.get('host') ?? '';
    if (host.startsWith('m.')) {
      return "phone";
    }
    const useragent = (req as Request & { useragent?: { isMobile?: boolean } })
      .useragent;
    if (useragent?.isMobile) {
      return "phone";
    } else {
      return "desktop";
    }
  };

  /**
   * Формирует пары для матчей на всех доступных кортах — раунд целиком.
   *
   * Кандидаты фильтруются настройками DELTA, PROC и FIFTY (семантика
   * прежнего посортового calcReadyRec), после чего оптимизатор
   * (src/services/pairing.ts) собирает набор непересекающихся матчей:
   * жадный старт и локальный поиск, минимизирующий агрегаты полей
   * фиксированного PRIORITY по всему раунду (порядок — выравнивание
   * числа матчей, анти-риматч, ротация отдыха, конкурентность, разница
   * рейтингов, совместный винрейт напарников).
   *
   * При включённой delta_auto дельта сужается/расширяется на 15% в
   * зависимости от доли матчей в три игры среди последних delta_auto_window
   * завершённых матчей турнира (меньше delta_auto_lower% — сузить,
   * больше delta_auto_upper% — расширить).
   * @returns Массив рассчитанных пар — до одного матча на доступный корт
   * (пустой, если доступных кортов нет или кандидатов нет).
   */
  ready = async (tournamentId?: number): Promise<CalculatedPair[]> => {
    const availableCourts = await courtService.countAvailable(tournamentId);
    if (availableCourts === 0) {
      return [];
    }
    const rawDelta = Number(settingsService.get(settingsService.opt.DELTA, tournamentId));
    const delta = await this.effectiveDelta(rawDelta, tournamentId);
    // Система 50%: фаворит по последним матчам подбирает соперников
    // не слабее себя
    const fifty = settingsService.get(settingsService.opt.FIFTY, tournamentId) === "1";
    // максимальный процент превышения среднего рейтинга пары одним из
    // игроков; 0 — не ограничивает
    const proc = Number(settingsService.get(settingsService.opt.PROC, tournamentId));

    const readyRows = await this.repository.ready([], tournamentId) as ReadyRow[];
    // лимит матчей (настройка matches, 0 — без ограничений): игроки,
    // сыгравшие все свои матчи, в подбор не попадают — так и пары
    // предлагаются только «до окончания турнира»
    const matchesLimit = Number(settingsService.get('matches', tournamentId));
    const eligibleRows = matchesLimit > 0
        ? readyRows.filter(r => Number(r.matches) < matchesLimit)
        : readyRows;
    if (eligibleRows.length < 4) {
      return [];
    }
    // последний матч турнира: до нормы всем оставшимся суммарно остаётся
    // сыграть ровно один матч (каждый матч — 4 участника). Применяется
    // единственный критерий — минимальная разница сумм рейтингов команд:
    // ограничения дельты, proc и fifty сняты, остальные приоритеты
    // (rematch, balance, played и пр.) не действуют — последний матч
    // обязан состояться, иначе турнир не закончится
    const remaining = matchesLimit > 0
        ? eligibleRows.reduce((sum, r) => sum + Math.max(0, matchesLimit - Number(r.matches)), 0)
        : 0;
    const lastMatch = remaining === 4;
    // «Шанс» пары — винрейт совместных доигранных матчей напарников:
    // getBuddiesById каждого готового игрока (сырой win_rate числом).
    // Нужен и для показа колонки «Шанс» в «Подборе» (chance1/chance2),
    // и для friends-приоритета; вместе не игравшие в списке отсутствуют
    const buddies = new Map<number, Map<number, number>>();
    for (const row of eligibleRows) {
      const partnerRates = new Map<number, number>();
      for (const b of await this.userRepository.getBuddiesById(row.user_id)) {
        partnerRates.set(b.user_id, b.win_rate);
      }
      buddies.set(row.user_id, partnerRates);
    }

    // повторные встречи: составы последних завершённых матчей турнира
    // (окно задаёт настройка rematch_window)
    const window = Number(settingsService.get(settingsService.opt.REMATCH_WINDOW, tournamentId));
    const recent = await this.repository.recentFinished(tournamentId, window);
    const duoKey = (a: number, b: number) => `${Math.min(a, b)}-${Math.max(a, b)}`;
    const quadKey = (ids: number[]) => [...ids].sort((x, y) => x - y).join("-");
    const recentDuos = new Set<string>();
    const recentQuads = new Set<string>();
    for (const m of recent) {
      const ids = [m.user_1_id, m.user_2_id, m.user_3_id, m.user_4_id];
      recentQuads.add(quadKey(ids));
      recentDuos.add(duoKey(ids[0], ids[1]));
      recentDuos.add(duoKey(ids[2], ids[3]));
    }

    // модель конкурентности: история «разница рейтингов → три игры?»
    const wins = Number(settingsService.get(settingsService.opt.WINS, tournamentId)) || 2;
    const history = await this.repository.threeGameHistory(tournamentId);
    const samples = history.map((h) => ({
      avgDiff: Math.abs((h.p1 + h.p2) / 2 - (h.p3 + h.p4) / 2),
      spread: Math.max(Math.abs(h.p1 - h.p2), Math.abs(h.p3 - h.p4)),
      threeGames: h.lost_1 === wins - 1 || h.lost_2 === wins - 1 ? 1 : 0,
    }));
    const model = fitThreeGameModel(samples);

    const candidates = buildCandidates(eligibleRows, buddies, recentDuos, recentQuads,
        {delta: lastMatch ? Infinity : delta, proc: lastMatch ? 0 : proc, fifty: lastMatch ? false : fifty, model});
    const pairs = optimize(candidates, availableCourts, lastMatch ? ['diff'] : PRIORITY);
    return pairs;
  };

  /**
   * Эффективная дельта подбора: при выключенной delta_auto — сама дельта.
   * При включённой — сдвиг на ±15% от доли матчей в три игры среди
   * последних delta_auto_window завершённых матчей турнира: меньше
   * delta_auto_lower% — матчи слишком односторонние, дельта сужается;
   * больше delta_auto_upper% — расширяется. Результат ограничен
   * диапазоном [10, 300].
   */
  private async effectiveDelta(rawDelta: number, tournamentId?: number): Promise<number> {
    if (settingsService.get(settingsService.opt.DELTA_AUTO, tournamentId) !== "1") {
      return rawDelta;
    }
    const wins = Number(settingsService.get(settingsService.opt.WINS, tournamentId)) || 2;
    const window = Number(settingsService.get(settingsService.opt.DELTA_AUTO_WINDOW, tournamentId));
    const lower = Number(settingsService.get(settingsService.opt.DELTA_AUTO_LOWER, tournamentId)) / 100;
    const upper = Number(settingsService.get(settingsService.opt.DELTA_AUTO_UPPER, tournamentId)) / 100;
    const history = await this.repository.threeGameHistory(tournamentId);
    const recent = history.slice(-window);
    if (recent.length === 0) {
      return rawDelta;
    }
    const threeGames = recent.filter((h) =>
        h.lost_1 === wins - 1 || h.lost_2 === wins - 1).length;
    const share = threeGames / recent.length;
    let delta = rawDelta;
    if (share < lower) {
      delta = Math.ceil(rawDelta * (1 - DELTA_AUTO_SHIFT));
    } else if (share > upper) {
      delta = Math.floor(rawDelta * (1 + DELTA_AUTO_SHIFT));
    }
    return Math.min(DELTA_MAX, Math.max(DELTA_MIN, delta));
  };
}

export default Common;
