# Офлайн-режим PWA с расчётами в браузере — план внедрения

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** судья с планшета доигрывает турнир без интернета (счёт, подбор пар, корты — расчёты в браузере на SQLite WASM + OPFS), при появлении связи полный двусторонний синк с продом.

**Architecture:** PWA (manifest + Service Worker) кеширует статику и последние HTML страниц `/t/*`. Расчётный слой сервера (pairing/rating/standings/game) исполняется в Worker'е поверх официального SQLite WASM с OPFS-VFS — репозитории не переписываются: драйвер `db.ts` (интерфейс `run/get/all/transaction`) подменяется esbuild-алиасом. Синк вниз — полный файл БД прода (~2.8 МБ, VACUUM INTO); синк наверх — журнал элементарных команд, реплеемый сервером через существующие сервисы.

**Tech Stack:** SQLite WASM (`@sqlite.org/sqlite-wasm`) + OPFS, Service Worker, esbuild (только клиент), Node `node:sqlite` на сервере, jQuery-клиент без фреймворков.

**Spec:** `docs/superpowers/specs/2026-12-03-offline-pwa-design.md`

## Global Constraints

- Сервер без сборки: `node --experimental-strip-types`, импорты всегда с расширением `.ts`.
- Клиентская сборка — только esbuild: бандл `src/public/js/offline-bundle.js` + копия WASM-ассетов; серверный код не бандлится никогда.
- Новые npm-зависимости только две: `esbuild`, `@sqlite.org/sqlite-wasm`.
- SQL-правки вносятся в существующие миграции (`migrations/01-tables-up.sql`, сиды — `03-data-up.sql`), новые файлы миграций не плодить.
- Синтаксис SQL — SQLite `node:sqlite` на сервере; в браузере тот же диалект через WASM.
- Комментарии и идентификаторы — на русском; комментарий объясняет инвариант.
- Скриплет-комментарий в EJS — только однострочный (многострочный ломает компиляцию).
- Браузерные `src/public/js/*.js` и `src/public/css/*` юнит-тестами не покрываются; новый код, исполняемый и в node (драйвер, обработчики, журнал), — покрывается.
- База приёма: тесты 624 pass / 0 fail, typecheck 43 ошибки. Сравнивать с базой, не требовать нуля.
- Коммиты — локальные, на фичевой ветке `feature/offline-pwa` от актуального `origin/master`, семантические префиксы. **Пуш и деплой — только по явному разрешению владельца.**
- Перед каждым коммитом: `rm -f .data/test.stamp && npm run test` (тесты гоняются раннером `src/bin/run-tests.ts`).

## Review Focus

1. **Эксклюзивная блокировка OPFS** — вторая вкладка с открытым приложением не должна зависать или молча терять запись: ожидание — вторая вкладка получает read-only копию в памяти и баннер «офлайн-режим уже активен в другой вкладке». Пинит тест в Задаче 5 (шаг «повторный ensureDb»).
2. **Неидемпотентный реплей** — повторная отправка того же журнала не должна удваивать счёт: ожидание — синк с уже применённым журналом отклоняется по версии (409), а не применяется повторно. Пинит тест в Задаче 9.
3. **Устаревший снапшот** — чужие изменения на проде во время офлайна: ожидание — сервер отклоняет весь журнал целиком (ничего не применяет частично), клиент получает свежий снапшот. Пинит тест в Задаче 9.
4. **Вычистка OPFS браузером** — без `navigator.storage.persist()` хранилище может быть молча очищено: ожидание — данные переживают перезапуск браузера. Пинит ручная проверка в Задаче 11 + persist в Задаче 5.
5. **CSRF на sync-эндпоинтах** — `POST /api/sync/*` за csurf, как остальные мутации: ожидание — 403 без токена. Пинит тест в Задаче 9.

---

### Task 1: Манифест PWA + каркас Service Worker

**Files:**
- Create: `src/public/manifest.webmanifest`
- Create: `src/public/sw.js`
- Modify: `src/public/views/index.ejs` (тег `<link rel="manifest">`, `<meta name="theme-color">`)
- Modify: `src/public/js/index.js` (регистрация SW в `$(document).ready`)
- Test: `tests/routes/pwa.test.ts`

**Interfaces:**
- Produces: `GET /manifest.webmanifest`, `GET /sw.js` (200; раздаются существующей статикой express — проверить фактический mount в `app.ts` и добавить явный маршрут, если статика смонтирована не на корень).

- [ ] **Step 1: Write the failing test** — в `tests/routes/pwa.test.ts` два теста: `GET /manifest.webmanifest` → 200, body парсится как JSON, содержит `name` и `start_url`; `GET /sw.js` → 200, Content-Type JavaScript.
- [ ] **Step 2: Run test to verify it fails** — `rm -f .data/test.stamp && npm run test` → fail 2.
- [ ] **Step 3: Implement** — manifest: `name: "Бадминтон и ром"`, `short_name: "badmr"`, `start_url: "/"`, `display: "standalone"`, иконки из существующих favicon/PNG ассетов (найти в `src/public/`); sw.js: версия-константа `CACHE`, precache статики (`/css/index.css`, `/js/*.js` из `src/public/js`, WASM-ассеты появятся в Задаче 2), стратегии: cache-first для статики, network-only для `/api/`.
- [ ] **Step 4: Run test to verify it passes** — `npm run test` → pass 626 / fail 0.
- [ ] **Step 5: Commit** — `git add ... && git commit -m "feat: PWA-манифест и каркас service worker"`.

### Task 2: Клиентская сборка esbuild

**Files:**
- Create: `src/bin/build-client.ts` (скрипт сборки, запускается `node --experimental-strip-types`)
- Create: `src/public/offline/sqlite-driver.ts`, `src/public/offline/db-worker.ts` (каркасы, наполнение в Задаче 3)
- Modify: `package.json` (зависимость `esbuild`, `@sqlite.org/sqlite-wasm`; скрипт `build:client`)
- Modify: `src/public/sw.js` (прекache продуктов сборки)

**Interfaces:**
- Produces: `npm run build:client` → `src/public/js/offline-bundle.js`, `src/public/offline/sqlite3-bundle.mjs`, WASM-бинарник в `src/public/offline/`. Алиас: импорт `../db.ts` внутри клиентских модулей резолвится в `src/public/offline/sqlite-driver.ts` (esbuild `alias`).

- [ ] **Step 1: Install deps** — `npm i -D esbuild && npm i @sqlite.org/sqlite-wasm`; проверить, что WASM-ассеты пакета копируются скриптом в `src/public/offline/` (или отдаются из `node_modules` через маршрут — выбрать по факту структуры пакета).
- [ ] **Step 2: Implement build script** — esbuild API: две сборки — воркер (`db-worker.ts` → `offline-worker.js`) и главный поток (`offline-main.ts`-точка → `offline-bundle.js`), `alias: {'../db.ts': './src/public/offline/sqlite-driver.ts'}`; sqlite-driver на этом шаге — заглушка, бросающая `Error('не инициализирован')`, с той же сигнатурой класса, что `db.ts` (`run/get/all/transaction`, типы `SqliteParam/SqliteParams/RunResult` продублировать локально — импорт типов из серверного `db.ts` только `import type`).
- [ ] **Step 3: Verify** — `npm run build:client` выходит 0, артефакты существуют; `npm run test` → 624/0 (ничего не сломано).
- [ ] **Step 4: Commit** — `git commit -m "chore: клиентская сборка esbuild с алиасом драйвера БД"`.

### Task 3: WASM-драйвер БД в воркере

**Files:**
- Modify: `src/public/offline/sqlite-driver.ts`, `src/public/offline/db-worker.ts`
- Test: `tests/offline/sqlite-driver.test.ts` (новая директория тестов; подключить в раннер, если он требует явного списка — посмотреть `src/bin/run-tests.ts`)

**Interfaces:**
- Consumes: сигнатуры `db.ts` — `run(sql, params?): RunResult`, `get<T>(sql, params?): T | undefined`, `all<T>(sql, params?): T[]`, `transaction(statements: [sql, ...params][]): RunResult[]`.
- Produces: класс `OfflineDB` с теми же четырьмя методами; протокол воркера `{id, op: 'exec', method, sql, params}` → `{id, ok, result | error}` и `{id, op: 'importBytes', bytes}` / `{id, op: 'exportBytes'}`.

- [ ] **Step 1: Write the failing test** — в node (@sqlite.org/sqlite-wasm умеет работать в node): создать `OfflineDB` на in-memory VFS; `run("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)")`; `run("INSERT INTO t (v) VALUES (?)", ["a"])` → `RunResult.id === 1`; `get` возвращает объект по обоим формам параметров (массив и `{":имя": значение}`); `all<T>` типизируется; `transaction` откатывает при ошибке середины пакета (инвариант атомарности — проверить: вторая команда пакета нарушает UNIQUE, первая не сохраняется).
- [ ] **Step 2: Run test to verify it fails** — fail (драйвер-заглушка).
- [ ] **Step 3: Implement** — sqlite3 WASM init, OPFS-VFS (`sqlite3.OpfsDb`/`opfs` VFS пакета) в воркере; для node-тестов конструктор принимает опцию VFS (`'opfs' | 'memory'`). `transaction` — `BEGIN`/`COMMIT`/`ROLLBACK` поверх `run` (в WASM-драйвере нет отдельного метода). Экспорт/импорт байтов: API пакета для чтения/записи файла OPFS байтами (по факту доступного API пакета).
- [ ] **Step 4: Run test to verify it passes** — pass.
- [ ] **Step 5: Rebuild + commit** — `npm run build:client && git commit -m "feat: WASM-драйвер db.run/get/all/transaction поверх SQLite OPFS"`.

### Task 4: Версия данных + эндпоинт снапшота

**Files:**
- Modify: `migrations/01-tables-up.sql` (таблица `sync_meta`: `id INTEGER PRIMARY KEY CHECK (id = 1)`, `data_version INTEGER NOT NULL DEFAULT 0`), `migrations/03-data-up.sql` (сид строки `id=1`)
- Create: `src/routes/sync.ts` (`GET /api/sync/snapshot`)
- Modify: `src/routes/common.ts` — место, где живёт `res.promise` (проверить фактический файл): после успешного разрешения не-GET запроса инкремент `sync_meta.data_version`
- Modify: `app.ts` (монтирование роута)
- Test: `tests/routes/sync.test.ts`

**Interfaces:**
- Produces: `GET /api/sync/snapshot` → 200, тело — байты SQLite-файла БД, заголовок `X-Sync-Version: <data_version>`; `sync_meta.data_version` растёт на каждом успешном не-GET запросе.

- [ ] **Step 1: Write the failing test** — (а) `GET /api/sync/snapshot` → 200, байты пишутся во временный файл и открываются `DatabaseSync`: таблицы `user`, `tournament`, `sync_meta` существуют, строки на месте; заголовок `X-Sync-Version` равен `SELECT data_version FROM sync_meta`. (б) успешный `POST /api/games/current/increase?...` увеличивает `data_version` ровно на 1.
- [ ] **Step 2: Run test to verify it fails** — fail.
- [ ] **Step 3: Implement** — снапшот: `VACUUM INTO '<temp-file>'` через существующий `db.run` (уникальное имя в os.tmpdir), файл читается и отдаётся, после ответа удаляется; инкремент версии — в `res.promise` для не-GET после успешного `promise`, тем же стилем обработки ошибок (инкремент лучший-усилие: сбой инкремента не ломает ответ мутации, но пишется в лог).
- [ ] **Step 4: Run test to verify it passes** — pass.
- [ ] **Step 5: Commit** — `git commit -m "feat: версия данных и выгрузка полного снапшота БД"`.

### Task 5: Импорт снапшота в OPFS + persist

**Files:**
- Create: `src/public/offline/client-db.ts` — `ensureDb(): Promise<{db: OfflineDB, version: number}>`
- Modify: `src/public/offline/db-worker.ts` (обработка `importBytes`/`exportBytes`), `src/public/js/offline-bundle` точка (экспорт `ensureDb`)
- Test: `tests/offline/client-db.test.ts` (node, memory-VFS вариант)

**Interfaces:**
- Consumes: `OfflineDB` из Задачи 3; `GET /api/sync/snapshot` из Задачи 4.
- Produces: `ensureDb()` — единственная точка получения БД на клиенте: OPFS пуст и есть сеть → скачать снапшот, импортировать, вернуть версию; OPFS не пуст → открыть существующую; вызов при уже открытой БД в другой вкладке → `Error('offline-db-locked')` (Web Locks API как мьютекс).

- [ ] **Step 1: Write the failing test** — (а) первый `ensureDb` на пустом хранилище (memory-VFS, fetch замокан байтами тестовой БД из Задачи 4 фикстуры) импортирует и возвращает версию; (б) второй параллельный `ensureDb` → `offline-db-locked`; (в) `importBytes` → `exportBytes` → байты открываются `DatabaseSync` (roundtrip).
- [ ] **Step 2: Run to verify fails** → **Step 3: Implement** (Web Locks: `navigator.locks` отсутствует в node-тесте — интерфейс лок-функции инъекцией, в браузере `navigator.locks.request`, в тестах — заглушка) → **Step 4: passes**.
- [ ] **Step 5: Commit** — `git commit -m "feat: локальная OPFS-БД из снапшота с persist и мьютексом вкладок"`.

### Task 6: Журнал офлайн-операций

**Files:**
- Create: `src/public/offline/op-log.ts` — `appendOp(op: OpRecord)`, `pendingOps(): OpRecord[]`, `clearOps(upToTs: number)`
- Modify: `src/public/offline/db-worker.ts` (создание `CREATE TABLE IF NOT EXISTS op_log (ts INTEGER PRIMARY KEY, method TEXT, url TEXT, query TEXT, body TEXT)` в локальной БД — таблица клиентская, серверу неизвестна)
- Test: `tests/offline/op-log.test.ts`

**Interfaces:**
- Produces: `interface OpRecord { ts: number; method: string; url: string; query: string; body: string }` — элементарная команда в формате вызова роута (`url: '/api/games/current/increase'`, `query: 'match_id=5&team_number=1'`); `pendingOps()` упорядочен по `ts`.

- [ ] **Step 1: failing test** — append 3 операций (перемешанный порядок вставки) → `pendingOps()` по возрастанию ts; `clearOps(upToTs)` удаляет только хвост ≤ upToTs (инвариант: после частичного отклонённого синка неотправленный хвост живёт).
- [ ] **Step 2–4: fail → implement → pass** (стандартный цикл).
- [ ] **Step 5: Commit** — `git commit -m "feat: журнал офлайн-операций в локальной БД"`.

### Task 7: Офлайн-обработчики API

**Files:**
- Create: `src/public/offline/api-handlers.ts` — реестр `OFFLINE_API: Array<{match: RegExp, method: string, handle: (ctx) => Promise<unknown>}>`
- Modify: `src/public/offline/client-db.ts` (инициализация сервисов над `OfflineDB` — те же классы из `src/services/*`, собранные esbuild-алиасом)
- Test: `tests/offline/api-handlers.test.ts`

**Interfaces:**
- Consumes: сервисы `game`, `state`, `standings`, `pairing` (через `common`), репозитории — над `OfflineDB`.
- Produces: `handleOffline(method, url, query, body): Promise<{status: number, json: unknown}>` — ответы в формате роутов (`res.promise` отдаёт JSON напрямую, а не `{result}`-обёртку — сверить фактический формат `res.promise` в `src/routes/common.ts` и воспроизвести точно).

Обязательный состав реестра (по фактическому использованию в `src/public/js/game.js`, `group.js`, `court.js`): `GET /api/games/current`, `GET/POST /api/games/current/(increase|decrease|serve|swap)`, `GET/POST /api/games/current110/*`, `POST /api/games/create`, `GET /api/matches/unfinished`, `GET /api/matches/bracket110`, `POST /api/matches/delete/:id`, `GET /api/games/110/results`, `GET /api/games/110/standings`, `GET /api/state/select/:id`, корты `GET/POST /api/courts*` (сверить фактические пути в `src/routes/court.ts`).

- [ ] **Step 1: failing test** — на memory-БД с фикстурой миграций + `migrations/fixture-for-tests.sql`: (а) `increase` × 2 по одному матчу → `GET /api/games/current` показывает счёт 2; (б) `decrease` → 1; (в) `swap` меняет подающего по гейту чётности; (г) каждый POST добавил запись в `op_log`; (д) GET-обработчик не пишет журнал; (е) путь вне реестра → `{status: 501}` (инвариант: незнакомый офлайн-запрос честно признаётся нереализованным, а не падает).
- [ ] **Step 2–4: fail → implement → pass**.
- [ ] **Step 5: Rebuild + commit** — `git commit -m "feat: офлайн-обработчики игрового API над локальной БД"`.

### Task 8: Перехват запросов клиента + кеш HTML страниц

**Files:**
- Create: `src/public/offline/offline-fetch.ts` — режим работы: перехват `$.ajaxTransport`/`fetch` при активном офлайне
- Modify: `src/public/sw.js` (cache-first для навигаций `/t/*`: последний HTML ответ кешируется при каждом онлайн-визите; офлайн — из кеша; нет кеша → `/offline`-страница-заглушка)
- Create: `src/public/views/offline.ejs` (заглушка «нет сети, страница не открывалась онлайн», монтируется роутом в `src/routes/web/`)
- Test: `tests/routes/offline-page.test.ts` (`GET /offline` → 200)

**Interfaces:**
- Consumes: `handleOffline` (Задача 7), `ensureDb` (Задача 5), `pendingOps` (Задача 6).
- Produces: глобальное состояние `offlineMode: 'online' | 'offline-pending' | 'offline-clean'` (публикуется событием `badmr:offline-mode`, слушатель в Задаче 10). POST при офлайне: сначала применяется локально (`handleOffline`), затем `appendOp` — инвариант: локальное состояние и журнал не расходятся.

- [ ] **Step 1: failing test** — только `GET /offline` (клиентская логика не тестируется по конвенции проекта; поведение перехвата проверяется сценарием Задачи 11).
- [ ] **Step 2–4: fail → implement → pass**. Важно: перехват включается только когда `navigator.onLine === false` ИЛИ fetch упал с сетевой ошибкой (транзиентный разрыв во время игры — самый частый реальный случай); после восстановления сети перехват выключается.
- [ ] **Step 5: Commit** — `git commit -m "feat: перехват запросов в офлайне и кеш HTML страниц турниров"`.

### Task 9: Синк наверх — реплей журнала на сервере

**Files:**
- Create: `src/services/sync.ts` — `applyOps(ops: OpRecord[], baseVersion: number): {applied: number}`
- Modify: `src/routes/sync.ts` (`POST /api/sync/ops`), `app.ts` (роут за `ensureLoggedIn()`)
- Test: `tests/routes/sync.test.ts` (расширить), `tests/services/sync.test.ts`

**Interfaces:**
- Consumes: формат `OpRecord` (Задача 6); `sync_meta.data_version` (Задача 4); сигнатуры сервисов из роутов `src/routes/game.ts` (реплей вызывает те же методы сервисов с теми же аргументами, что вызвал бы роут — соответствие url→сервис фиксируется в `src/services/sync.ts` таблицей и покрывается тестом на каждый url из реестра Задачи 7).
- Produces: `POST /api/sync/ops` `{baseVersion, ops}` → 200 `{applied, version}` (версия после реплея) | 409 `{version}` без применения (baseVersion ≠ текущей) | 422 `{applied, failedOp}` — первая же упавшая операция, ничего после неё не применено.

- [ ] **Step 1: failing tests** — (а) два `increase` из журнала применяются: счёт матча вырос на 2, `data_version` вырос на 2 (инкремент из Задачи 4 срабатывает и на реплей); (б) повторный POST того же журнала с тем же baseVersion → 409, счёт не изменился (пинит Review Focus №2); (в) POST с чужими изменениями между снапшотом и синком (вручную инкрементировать версию) → 409 и ноль применённых операций (пинит №3); (г) POST без CSRF-токена → 403 (пинит №5); (д) реплей уведомляет: `notifyService` вызывается (замокать шину уведомлений и проверить один вызов — поведение «задержанная доставка» из спеки).
- [ ] **Step 2–4: fail → implement → pass**. Реплей — в транзакции уровня «операция» (каждая op атомарна), не всего журнала; при 409 не применяется ничего.
- [ ] **Step 5: Commit** — `git commit -m "feat: реплей офлайн-журнала через сервисы с гейтом версии"`.

### Task 10: UI офлайна — индикатор и кнопка синка

**Files:**
- Modify: `src/public/js/index.js`, `src/public/css/index.css`, `src/public/views/index.ejs` (плашка в шапке)
- Create: `src/public/offline/sync.ts` — клиентская логика: `syncNow()` = POST журнала → при 200 импорт свежего снапшота (Задача 5) → `clearOps`; при 409/422 — баннер конфликта + перечитать снапшот
- Modify: `src/public/sw.js` (финальный precache-манифест: сборки Задачи 2, шаблоны-заглушки)

**Interfaces:**
- Consumes: `badmr:offline-mode` (Задача 8), `syncNow` вызывается автоматически по `online`-событию и вручную кнопкой.
- Produces: состояния плашки: «онлайн» (скрыта) / «офлайн — N несинхронизированных» / «синхронизация…» / «конфликт — данные обновлены, проверьте счёт». Клиентская логика тестами не покрывается (конвенция проекта) — проверяется сценарием Задачи 11.

- [ ] **Step 1: implement** плашка + кнопка + авто-синк по `online`; стиль — существующие bootstrap-переменные (тёмная тема работает).
- [ ] **Step 2: verify** — `npm run build:client`, `npm run test` → 624+N/0, `npm run typecheck` ≤ 43.
- [ ] **Step 3: Commit** — `git commit -m "feat: индикатор офлайна и кнопка синка"`.

### Task 11: Приёмка вживую + документация

**Files:**
- Modify: `README.md` или `docs/` (раздел «Офлайн-режим»: как включается, что работает, что нет)
- Modify: `docs/superpowers/specs/2026-12-03-offline-pwa-design.md` (пометка «внедрено», отклонения от спеки перечислить)

**Interfaces:**
- Consumes: всё выше.

- [ ] **Step 1: ручной сценарий на телефоне (прод или staging)** — зайти онлайн на `/t/<id>` → авиарежим → ввести счёт двух игр, сделать `swap`, открыть подбор → связь вернулась → кнопка «Синк» → на сервере (второе устройство) видны те же счёты; уведомления пришли после синка; перезапуск браузера при авиарежиме — данные на месте (пинит Review Focus №4); вторая вкладка — баннер блокировки (пинит №1).
- [ ] **Step 2: зафиксировать отклонения** от спеки в её тексте.
- [ ] **Step 3: финальная проверка** — `npm run test`, `npm run typecheck` против базы.
- [ ] **Step 4: Commit** — `git commit -m "docs: офлайн-режим — итоги приёмки"`.
