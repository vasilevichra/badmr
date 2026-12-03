CREATE TABLE state
(
    id   INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    name TEXT    NOT NULL UNIQUE
);

CREATE TABLE region
(
    id       INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    state_id INTEGER NOT NULL CONSTRAINT state REFERENCES state,
    name     TEXT    NOT NULL,
    UNIQUE (state_id, name)
);

CREATE TABLE timezone
(
    id   INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    name TEXT    NOT NULL UNIQUE
);

CREATE TABLE region_timezone
(
    region_id   INTEGER NOT NULL PRIMARY KEY CONSTRAINT region REFERENCES region,
    timezone_id INTEGER NOT NULL CONSTRAINT timezone REFERENCES timezone
);

CREATE TABLE city
(
    id        INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    region_id INTEGER NOT NULL CONSTRAINT region REFERENCES region,
    name      TEXT    NOT NULL,
    UNIQUE (region_id, name)
);

CREATE TABLE unit
(
    id        INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    name      TEXT    NOT NULL,
    current   INTEGER NOT NULL DEFAULT 0,
    available INTEGER not null default 1,
    CHECK (current IN (0, 1)),
    CHECK (available IN (0, 1))
);

CREATE TABLE tournament_type
(
    id   INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    name TEXT    NOT NULL UNIQUE
);

CREATE TABLE tournament_status
(
    id   INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    name TEXT    NOT NULL UNIQUE
);

CREATE TABLE tournament
(
    id                   INTEGER  NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    user_id              INTEGER  NOT NULL CONSTRAINT creator REFERENCES user,
    user_club_id         INTEGER  NOT NULL CONSTRAINT user_club REFERENCES user_club,
    gym_id               INTEGER  NOT NULL CONSTRAINT gym REFERENCES gym,
    unit_id              INTEGER  NOT NULL CONSTRAINT unit REFERENCES unit,
    tournament_type_id   INTEGER  NOT NULL CONSTRAINT tournament_type REFERENCES tournament_type,
    tournament_status_id INTEGER  NOT NULL CONSTRAINT tournament_status REFERENCES tournament_status,
    name                 TEXT     NOT NULL,
    current              INTEGER  NOT NULL DEFAULT 0,
    available            INTEGER  not null default 1,
    reg_ended_at         DATETIME NOT NULL,
    started_at           DATETIME NOT NULL,
    ended_at             DATETIME,
    rules                TEXT,
    chat                 TEXT,
    -- id VK-чата турнира (peer = 2000000000 + id): нужен для отправки
    -- сообщений в чат; ссылка-приглашение (chat) его не содержит
    vk_chat_id           INTEGER,
    CHECK (current IN (0, 1)),
    CHECK (available IN (0, 1)),
    CHECK (reg_ended_at <= started_at),
    CHECK (started_at < ended_at)
);

CREATE TABLE defaults
(
    id          INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    name        TEXT    NOT NULL UNIQUE
                        CHECK (name IN ('state', 'region', 'city', 'timezone', 'delta', 'proc', 'type', 'matches', 'wins', 'game_point', 'max_point', 'B_max', 'C_max', 'D_max', 'E_max', 'F_max', 'G_max', 'H_max', 'capacity', 'courts', 'r_min', 'r_max', 'fee', 'fifty', 'calibration_matches', 'calibration_boost', 'calibration_cap', 'calibration_days', 'rating_diff_limit', 'rating_diff_divisor', 'delta_auto', 'rematch_window', 'delta_auto_window', 'delta_auto_lower', 'delta_auto_upper', 'crawl_cache_m', 'crawl_min_ms', 'crawl_max_ms', 'game_break', 'org_system.a', 'org_system.b', 'org_system.c', 'org_system.d', 'org_system.e', 'org_system.f', 'org_system.g', 'org_system.h', 'group_residents.a', 'group_residents.b', 'group_residents.c', 'group_residents.d', 'group_residents.e', 'group_residents.f', 'group_residents.g', 'group_residents.h')),
    value       TEXT    NOT NULL,
    description TEXT    NOT NULL,
    -- все настройки хранят неотрицательные целые
    CHECK (value <> '' AND value NOT GLOB '*[^0-9]*'),
    -- нижние границы значений (перекрёстные — триггерами ниже)
    CHECK (name NOT IN ('wins', 'game_point', 'max_point', 'capacity', 'courts', 'rating_diff_divisor') OR CAST(value AS INTEGER) >= 1),
    CHECK (name NOT IN ('delta', 'proc', 'matches', 'rating_diff_limit', 'rematch_window', 'delta_auto_window', 'game_break') OR CAST(value AS INTEGER) >= 0),
    CHECK (name NOT IN ('delta_auto_lower', 'delta_auto_upper') OR CAST(value AS INTEGER) BETWEEN 0 AND 100),
    CHECK (name <> 'fee' OR CAST(value AS INTEGER) > 0),
    CHECK (name <> 'H_max' OR CAST(value AS INTEGER) > 0),
    CHECK (name <> 'r_min' OR CAST(value AS INTEGER) > 0),
    -- выключатели подбора: Система 50% и автоподстройка дельты
    CHECK (name NOT IN ('fifty', 'delta_auto') OR value IN ('0', '1')),
    -- схема проведения котла (только 110): 1 - олимпийка с корзинами, 2 - круговая
    CHECK (name NOT GLOB 'org_system.[a-h]' OR CAST(value AS INTEGER) BETWEEN 1 AND 2),
    -- размер корзины группового этапа котла (только 110)
    CHECK (name NOT GLOB 'group_residents.[a-h]' OR CAST(value AS INTEGER) >= 1)
);

CREATE TABLE tournament_settings
(
    id            INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    defaults_id   INTEGER NOT NULL CONSTRAINT defaults REFERENCES defaults,
    tournament_id INTEGER NOT NULL CONSTRAINT tournament REFERENCES tournament,
    value         TEXT    NOT NULL,
    UNIQUE (defaults_id, tournament_id)
);

CREATE TABLE gym
(
    id        INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    name      TEXT    NOT NULL,
    city_id   INTEGER NOT NULL CONSTRAINT city REFERENCES city,
    address   TEXT    NOT NULL UNIQUE,
    latitude  REAL UNIQUE,
    longitude REAL UNIQUE,
    map_url   TEXT UNIQUE
);

CREATE TABLE user_club_gym
(
    id           INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    user_club_id INTEGER NOT NULL CONSTRAINT user_club REFERENCES user_club,
    gym_id       INTEGER NOT NULL CONSTRAINT gym REFERENCES gym,
    UNIQUE (user_club_id, gym_id)
);

CREATE TABLE court
(
    id            INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    tournament_id INTEGER NOT NULL CONSTRAINT tournament REFERENCES tournament,
    number        INTEGER NOT NULL,
    available     BOOLEAN NOT NULL DEFAULT 1,
    CHECK (available IN (0, 1)),
    UNIQUE (tournament_id, number)
);

CREATE TABLE "group"
(
    id   INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    name TEXT    NOT NULL UNIQUE
);

CREATE TABLE user
(
    id              INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    lastname        TEXT    NOT NULL,
    firstname       TEXT    NOT NULL,
    patronymic      TEXT,
    shortname       TEXT,
    phone           TEXT UNIQUE,
    email           TEXT UNIQUE,
    -- VK id и Telegram id — будущие идентификаторы входа; NULL — не задан
    vk_id           TEXT UNIQUE,
    tg_id           TEXT UNIQUE,
    -- ссылка на аватар VK (users.get photo_100), аватар Telegram
    -- (getUserProfilePhotos, хранится base64 — ссылки файлов живут час)
    -- и @username Telegram (бот видит его в /start) — NULL — не получены
    vk_photo        TEXT,
    tg_photo        TEXT,
    tg_username     TEXT,
    hashed_password BLOB,
    salt            BLOB,
    sex             INTEGER NOT NULL,
    city_id         INTEGER NOT NULL CONSTRAINT city REFERENCES city,
    birthday        DATE,
    CHECK (phone GLOB '+79[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'),
    CHECK (email LIKE '%_@_%._%' AND LENGTH(email) - LENGTH(REPLACE(email, '@', '')) = 1 AND
           SUBSTR(LOWER(email), 1, INSTR(email, '.') - 1) NOT GLOB '*[^@0-9a-z]*' AND
           SUBSTR(LOWER(email), INSTR(email, '.') + 1) NOT GLOB '*[^a-z]*' ),
    CHECK (sex IN (0, 1))
);

CREATE TABLE user_pic
(
    id      INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    user_id INTEGER NOT NULL CONSTRAINT user REFERENCES user,
    pic     TEXT    NOT NULL
);

CREATE TABLE user_club
(
    id      INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    name    TEXT UNIQUE NOT NULL,
    city_id INTEGER NOT NULL CONSTRAINT city REFERENCES city,
    UNIQUE (name, city_id)
);

CREATE TABLE user_lab
(
    id         INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    user_id    INTEGER NOT NULL CONSTRAINT user REFERENCES user,
    site_id    INTEGER,
    site_login TEXT,
    site_name  TEXT,
    rating_1   INTEGER,
    rating_2   INTEGER,
    img        TEXT,
    city       TEXT,
    club       TEXT,
    year       INTEGER,
    crawled_at TEXT,
    UNIQUE (user_id)
);

CREATE TABLE tournament_user
(
    id            INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    tournament_id INTEGER NOT NULL CONSTRAINT tournament REFERENCES tournament,
    user_id       INTEGER NOT NULL CONSTRAINT user REFERENCES user,
    available     BOOLEAN NOT NULL DEFAULT 1, -- Доступен ли игрок для взаимодействия: подбор пар и пр.
    archived      BOOLEAN NOT NULL DEFAULT 0, -- Игрок не отображается в основном списке участников турнира
    confirmed      BOOLEAN NOT NULL DEFAULT 0, -- Подтверждена ли предварительная регистрация
    paid          BOOLEAN NOT NULL DEFAULT 0, -- Оплата турнирного взноса
    created_at    DATETIME, -- момент регистрации; NULL у исторических строк до появления поля
    CHECK (available IN (0, 1)),
    CHECK (archived IN (0, 1)),
    CHECK (confirmed IN (0, 1)),
    CHECK (paid IN (0, 1)),
    UNIQUE (tournament_id, user_id)
);

CREATE TABLE "match"
(
    id            INTEGER  NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    tournament_id INTEGER  NOT NULL CONSTRAINT tournament REFERENCES tournament,
    created_at    DATETIME NOT NULL DEFAULT current_timestamp,
    user_1_id     INTEGER  NOT NULL CONSTRAINT user1 REFERENCES user,
    user_2_id     INTEGER  NOT NULL CONSTRAINT user2 REFERENCES user,
    user_3_id     INTEGER  NOT NULL CONSTRAINT user3 REFERENCES user,
    user_4_id     INTEGER  NOT NULL CONSTRAINT user4 REFERENCES user,
    court_id      INTEGER  NOT NULL CONSTRAINT court REFERENCES court,
    finished      INTEGER  NOT NULL DEFAULT 0,
    CHECK (finished IN (0, 1))
);

CREATE TABLE match_110
(
    id            INTEGER  NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    tournament_id INTEGER  NOT NULL CONSTRAINT tournament REFERENCES tournament,
    created_at    DATETIME NOT NULL DEFAULT current_timestamp,
    team_1_id     INTEGER  NOT NULL CONSTRAINT team1 REFERENCES team,
    team_2_id     INTEGER  NOT NULL CONSTRAINT team2 REFERENCES team,
    court_id      INTEGER  NOT NULL CONSTRAINT court REFERENCES court,
    -- котёл матча (группа команды 1); слот сетки идентифицируется вместе
    -- с group_id — уникальность в рамках котла
    group_id      INTEGER NULL CONSTRAINT match_110_group REFERENCES "group",
    -- слот в олимпийской сетке (см. src/services/bracket-structure.ts):
    -- stage upper/lower + round/pos идентифицируют матч структуры; 'group' —
    -- матч группового этапа (system 2); NULL — свободная матрица: сетка не
    -- генерировалась или круговая система
    stage         TEXT,
    round         INTEGER,
    pos           INTEGER,
    finished       INTEGER  NOT NULL DEFAULT 0,
    CHECK (finished IN (0, 1)),
    CHECK (stage IN ('upper', 'lower', 'group')),
    -- слот задан целиком (upper/lower), отсутствует (NULL) или групповой
    -- этап (group — без round/pos)
    CHECK (
        (stage IS NULL AND round IS NULL AND pos IS NULL)
        OR (stage = 'group' AND round IS NULL AND pos IS NULL)
        OR (stage IN ('upper', 'lower') AND round IS NOT NULL AND pos IS NOT NULL)
    ),
    -- один матч на слот котла (где сетка, там уникальные слоты); для
    -- stage NULL/'group' с NULL round/pos NULL-значения в UNIQUE различимы —
    -- групповые и матричные матчи не ограничены
    UNIQUE (tournament_id, group_id, stage, round, pos)
);

CREATE TABLE game
(
    id         INTEGER  NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    match_id   INTEGER  NOT NULL CONSTRAINT match REFERENCES match,
    created_at DATETIME NOT NULL DEFAULT current_timestamp,
    lost_1_by  INTEGER,
    lost_2_by  INTEGER,
    -- живое табло Новой лиги: счёт текущей игры (current = 1); при
    -- завершении игры счёт переписывается в lost_X_by проигравшей
    -- стороны, current сбрасывается — строка становится обычной игрой
    score_1    INTEGER  NOT NULL DEFAULT 0,
    score_2    INTEGER  NOT NULL DEFAULT 0,
    -- подающий игрок (id из match.user_1..4_id) текущей игры; null —
    -- не задан (в начале матча выставляется двойным кликом по игроку)
    serve_user_id  INTEGER,
    -- кто в паре стоит в «чётном» (правом) корте сейчас: пары меняются
    -- кортами, выигрывая очко на своей подаче; в начале игры сбрасывается
    -- к базе — первый в паре (user_1_id / user_3_id)
    even_1_user_id INTEGER,
    even_2_user_id INTEGER,
    current    INTEGER  NOT NULL DEFAULT 0 CHECK (current IN (0, 1))
);

CREATE TABLE game_110
(
    id           INTEGER  NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    match_110_id INTEGER  NOT NULL CONSTRAINT match_110 REFERENCES match_110,
    created_at   DATETIME NOT NULL DEFAULT current_timestamp,
    game_type_id INTEGER  NOT NULL CONSTRAINT game_type REFERENCES game_type,
    score_1      INTEGER  NOT NULL DEFAULT 0,
    score_2      INTEGER  NOT NULL DEFAULT 0,
    -- чётность/подача табло: как в game (Новая лига), но ростер пары
    -- вычисляется по разряду текущей строки (game_type_pos)
    even_1_user_id INTEGER NULL,
    even_2_user_id INTEGER NULL,
    serve_user_id  INTEGER NULL,
    -- индекс текущей строки разряда на табло (0..9, «•» не нумеруется):
    -- сервер не знает разряд из счёта (автозачёт/корректировки его ломают)
    game_type_pos  INTEGER NOT NULL DEFAULT 0,
    -- счёт текущей партии (сбрасывается в 0 на старте партии — type-pos,
    -- границе decrease, инкремент/декремент вместе со счётом матча):
    -- гейт свапа чётности «только до первого очка партии» из кумулятивного
    -- счёта матча не выводим (11:6 — либо граница, либо партия 2 при 11:5)
    party_score_1 INTEGER  NOT NULL DEFAULT 0,
    party_score_2 INTEGER  NOT NULL DEFAULT 0,
    current      INTEGER NOT NULL DEFAULT 0,
    CHECK (current IN (0, 1)),
    CHECK (score_1 >= 0 AND score_1 <= 110),
    CHECK (score_2 >= 0 AND score_2 <= 110),
    CHECK (party_score_1 >= 0 AND party_score_1 <= 11),
    CHECK (party_score_2 >= 0 AND party_score_2 <= 11)
);

CREATE TABLE game_type
(
    id          INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    name        TEXT    NOT NULL,
    description TEXT    NOT NULL,
    UNIQUE (name),
    UNIQUE (description)
);

CREATE TABLE rating
(
    id       INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    user_id  INTEGER NOT NULL CONSTRAINT user REFERENCES user,
    match_id INTEGER CONSTRAINT match REFERENCES match,
    previous INTEGER,
    -- дельта округляется до десятых (0.1); формулы начисления — триггер
    -- calculate_rating_when_match_finished и src/services/rating.ts —
    -- уже возвращают round(..., 1), CHECK страхует ручные правки и синк
    delta    INTEGER CHECK (delta IS NULL OR delta = ROUND(delta, 1)),
    -- калибровка рейтинга: серия игрока, начавшаяся с неактуального рейтинга.
    -- stale — серия началась с протухшего (или отсутствующего) рейтинга;
    -- series — номер матча в текущей серии, 0 для сидов (ручных установок);
    -- дата последнего обновления рейтинга не хранится — берётся из связки
    -- с матчем (match.created_at), у сидов её нет, они считаются протухшими.
    stale    INTEGER NOT NULL DEFAULT 0 CHECK (stale IN (0, 1)),
    series   INTEGER NOT NULL DEFAULT 0 CHECK (series >= 0),
    UNIQUE (user_id, match_id)
);

CREATE TABLE team_color
(
    id   INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    hex  TEXT    NOT NULL UNIQUE,
    name TEXT    NOT NULL UNIQUE
);

CREATE TABLE team
(
    id            INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    tournament_id INTEGER NOT NULL CONSTRAINT tournament REFERENCES tournament,
    group_id      INTEGER NOT NULL CONSTRAINT "group" REFERENCES "group",
    name          TEXT    NOT NULL,
    city_id       INTEGER NOT NULL CONSTRAINT city REFERENCES city,
    team_color_id INTEGER NOT NULL CONSTRAINT team_color REFERENCES team_color,
    -- номер корзины группового этапа внутри котла (1-based; org_system = 1
    -- и group_residents > 1); NULL — команда вне группового этапа
    basket        INTEGER NULL,
    UNIQUE (tournament_id, city_id, name),
    UNIQUE (tournament_id, group_id, team_color_id)
);

CREATE TABLE team_user
(
    id       INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    team_id  INTEGER NOT NULL CONSTRAINT team REFERENCES team,
    user_id  INTEGER NOT NULL CONSTRAINT user REFERENCES user,
    group_id INTEGER NOT NULL CONSTRAINT "group" REFERENCES "group",
    UNIQUE (team_id, user_id)
);

CREATE TABLE team_order_110
(
    id      INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT UNIQUE,
    team_id INTEGER NOT NULL CONSTRAINT team REFERENCES team,
    ms1     INTEGER NULL CONSTRAINT ms1  REFERENCES team_user,
    ws1     INTEGER NULL CONSTRAINT ws1  REFERENCES team_user,
    md11    INTEGER NULL CONSTRAINT md11 REFERENCES team_user,
    md12    INTEGER NULL CONSTRAINT md12 REFERENCES team_user,
    wd11    INTEGER NULL CONSTRAINT wd11 REFERENCES team_user,
    wd12    INTEGER NULL CONSTRAINT wd12 REFERENCES team_user,
    xd11    INTEGER NULL CONSTRAINT xd11 REFERENCES team_user,
    xd12    INTEGER NULL CONSTRAINT xd12 REFERENCES team_user,
    ms2     INTEGER NULL CONSTRAINT ms2  REFERENCES team_user,
    ws2     INTEGER NULL CONSTRAINT ws2  REFERENCES team_user,
    md21    INTEGER NULL CONSTRAINT md21 REFERENCES team_user,
    md22    INTEGER NULL CONSTRAINT md22 REFERENCES team_user,
    wd21    INTEGER NULL CONSTRAINT wd21 REFERENCES team_user,
    wd22    INTEGER NULL CONSTRAINT wd22 REFERENCES team_user,
    xd21    INTEGER NULL CONSTRAINT xd21 REFERENCES team_user,
    xd22    INTEGER NULL CONSTRAINT xd22 REFERENCES team_user,
    UNIQUE (team_id),
    CHECK (md11 != md12),
    CHECK (wd11 != wd12),
    CHECK (md21 != md22),
    CHECK (wd21 != wd22),
    CHECK (ms1 != ms2),
    CHECK (ws1 != ws2)
);

-- версия данных для офлайн-синка: растёт на каждой успешной мутации
-- (инкремент в res.promise); гейт реплея журнала — сверка baseVersion
CREATE TABLE sync_meta
(
    id           INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
    data_version INTEGER NOT NULL DEFAULT 0
);

-- перекрёстные ограничения значений defaults (CHECK не видит другие строки):
-- max_point > game_point, B_max > C_max > D_max > E_max > F_max > G_max > H_max, r_max >= r_min;
-- пока одной из строк нет, сравнение с NULL просто не срабатывает
CREATE TRIGGER defaults_cross_value_insert
    AFTER INSERT ON defaults
BEGIN
    SELECT RAISE(ABORT, 'defaults.value: max_point должен быть больше game_point')
    WHERE NEW.name IN ('max_point', 'game_point')
      AND (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'max_point')
        <= (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'game_point');
    SELECT RAISE(ABORT, 'defaults.value: B_max должен быть больше C_max')
    WHERE NEW.name IN ('B_max', 'C_max')
      AND (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'B_max')
        <= (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'C_max');
    SELECT RAISE(ABORT, 'defaults.value: C_max должен быть больше D_max')
    WHERE NEW.name IN ('C_max', 'D_max')
      AND (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'C_max')
        <= (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'D_max');
    SELECT RAISE(ABORT, 'defaults.value: D_max должен быть больше E_max')
    WHERE NEW.name IN ('D_max', 'E_max')
      AND (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'D_max')
        <= (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'E_max');
    SELECT RAISE(ABORT, 'defaults.value: E_max должен быть больше F_max')
    WHERE NEW.name IN ('E_max', 'F_max')
      AND (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'E_max')
        <= (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'F_max');
    SELECT RAISE(ABORT, 'defaults.value: F_max должен быть больше G_max')
    WHERE NEW.name IN ('F_max', 'G_max')
      AND (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'F_max')
        <= (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'G_max');
    SELECT RAISE(ABORT, 'defaults.value: G_max должен быть больше H_max')
    WHERE NEW.name IN ('G_max', 'H_max')
      AND (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'G_max')
        <= (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'H_max');
    SELECT RAISE(ABORT, 'defaults.value: r_max должен быть не меньше r_min')
    WHERE NEW.name IN ('r_max', 'r_min')
      AND (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'r_max')
        < (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'r_min');
END;

CREATE TRIGGER defaults_cross_value_update
    AFTER UPDATE OF value ON defaults
BEGIN
    SELECT RAISE(ABORT, 'defaults.value: max_point должен быть больше game_point')
    WHERE NEW.name IN ('max_point', 'game_point')
      AND (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'max_point')
        <= (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'game_point');
    SELECT RAISE(ABORT, 'defaults.value: B_max должен быть больше C_max')
    WHERE NEW.name IN ('B_max', 'C_max')
      AND (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'B_max')
        <= (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'C_max');
    SELECT RAISE(ABORT, 'defaults.value: C_max должен быть больше D_max')
    WHERE NEW.name IN ('C_max', 'D_max')
      AND (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'C_max')
        <= (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'D_max');
    SELECT RAISE(ABORT, 'defaults.value: D_max должен быть больше E_max')
    WHERE NEW.name IN ('D_max', 'E_max')
      AND (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'D_max')
        <= (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'E_max');
    SELECT RAISE(ABORT, 'defaults.value: E_max должен быть больше F_max')
    WHERE NEW.name IN ('E_max', 'F_max')
      AND (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'E_max')
        <= (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'F_max');
    SELECT RAISE(ABORT, 'defaults.value: F_max должен быть больше G_max')
    WHERE NEW.name IN ('F_max', 'G_max')
      AND (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'F_max')
        <= (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'G_max');
    SELECT RAISE(ABORT, 'defaults.value: G_max должен быть больше H_max')
    WHERE NEW.name IN ('G_max', 'H_max')
      AND (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'G_max')
        <= (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'H_max');
    SELECT RAISE(ABORT, 'defaults.value: r_max должен быть не меньше r_min')
    WHERE NEW.name IN ('r_max', 'r_min')
      AND (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'r_max')
        < (SELECT CAST(value AS INTEGER) FROM defaults WHERE name = 'r_min');
END;