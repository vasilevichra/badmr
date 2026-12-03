import cookieParser from 'cookie-parser';
import cors from 'cors';
import csrf from 'csurf';
import createError from 'http-errors';
import express from 'express';
import logger from 'morgan';
import passport from 'passport';
import promiseMiddleware from './src/middleware/promise.ts';
import session from 'express-session';
import useragent from 'express-useragent';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();

// BADMR_HOME — корень кода, BADMR_DATA — корень данных (задаются в Electron-приложении);
// по умолчанию — cwd, как раньше
const home = process.env.BADMR_HOME ?? '.';
const dataRoot = process.env.BADMR_DATA ?? '.';

// версия статики для ?v= в шаблонах: mtime файла — после релиза браузер
// получает новый URL и не подмешивает старый js/css из кэша
app.locals.jsVer = (p: string) => {
  try {
    return Math.floor(fs.statSync(path.join(home, 'src/public', p)).mtimeMs);
  } catch {
    return 0;
  }
};
const SQLiteStore = ((await import('connect-sqlite3')).default as unknown as (connect: unknown) => new (options: { db: string }) => import('express-session').Store)(session);
const store = new SQLiteStore({ db: 'sessions.db', dir: path.join(dataRoot, '.data') });

app.set('views', path.join(home, 'src/public/views'));
app.set('view engine', 'ejs');

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({extended: false}));
app.use(cookieParser());
app.use(promiseMiddleware());

// раздача статики с no-cache: без Cache-Control браузер кэширует эвристически
// и может не ревалидировать вовсе — обновлённые js/css «не подхватывались»
// без Cmd+Shift+R. no-cache разрешает кэш, но требует ревалидацию (ETag, 304).
const assets = (dir: string) => express.static(dir, {
  setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache')
});

app.use(assets(path.join(home, 'src/public')));
app.use(logger('dev'));
app.use(useragent.express());
app.use(session({
  secret: 'keyboard cat',
  resave: false, // don't save session if unmodified
  saveUninitialized: false, // don't create session until something stored
  store: store,
  // На проде кука общая для badmr.ru и зеркала m.badmr.ru: залогинился
  // на одном домене — залогинен на другом. Переменную задаёт только
  // прод-systemd: на localhost браузер отбросил бы доменную куку и
  // авторизация сломалась бы.
  ...(process.env.SESSION_COOKIE_DOMAIN
    // proxy: за nginx приложение видит HTTP — доверяем X-Forwarded-Proto,
    // иначе secure-кука подавляется
    ? { cookie: { domain: process.env.SESSION_COOKIE_DOMAIN, secure: true }, proxy: true }
    : {}),
}));
app.use(csrf({ cookie: true }));
app.use(passport.initialize());
app.use(passport.authenticate('session'));
app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
  const sess = req.session as unknown as { messages?: string[] };
  const messages = sess.messages || [];
  res.locals.messages = messages;
  res.locals.hasMessages = !!messages.length;
  sess.messages = [];
  next();
});
app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
  (res.locals as Record<string, unknown>).csrfToken = (req as unknown as { csrfToken: () => string }).csrfToken();
  next();
});

// HTML одного и того же URL различается по User-Agent (phone/desktop):
// без Vary общий HTTP-кэш браузера (обычный режим и режим отклика Safari —
// один и тот же origin) подменяет телефонную версию десктопной, а no-cache
// гарантирует ревалидацию после перезапуска сервера. Service worker тоже
// опирается на Vary: caches.match различает записи по заголовкам запроса.
// no-store, а не no-cache: Safari (iOS) при ревалидации HTML всё равно
// подмешивает закэшированный HTML, если сервер недоступен в момент запроса,
// и держит старые ссылки на js/css — телефон исполняет прежний код после
// релиза. HTML динамический (csrf, сессия) — кэшировать нечего вовсе
app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
  res.vary('User-Agent');
  res.set('Cache-Control', 'no-store, must-revalidate');
  next();
});

// pushed throw npm frontend dependencies
app.use('/js', assets(path.join(__dirname, '/node_modules/jquery/dist')));
app.use('/js', assets(path.join(__dirname, '/node_modules/jquery.cookie')));
app.use('/js', assets(path.join(__dirname, '/node_modules/jquery.countdown')));
app.use('/js', assets(path.join(__dirname, '/node_modules/bootstrap/dist/js')));
app.use('/js', assets(path.join(__dirname, '/node_modules/bootstrap-table/dist')));
app.use('/js', assets(path.join(__dirname, '/node_modules/express-useragent/dist/browser')));
app.use('/js', assets(path.join(__dirname, '/node_modules/select2/dist/js')));
app.use('/js', assets(path.join(__dirname, '/node_modules/moment/min')));
app.use('/js', assets(path.join(__dirname, '/node_modules/lodash')));
app.use('/js', assets(path.join(__dirname, '/node_modules/chart.js/dist')));
app.use('/js', assets(path.join(__dirname, '/node_modules/chartjs-adapter-moment/dist')));
app.use('/js', assets(path.join(__dirname, '/node_modules/sex-by-russian-name/dist')));
app.get('/js/ejs.js', (req, res) => res.sendFile(path.join(__dirname, '/node_modules/ejs/ejs.min.js')));
app.get('/js/share.js', (req, res) => res.sendFile(path.join(__dirname, '/src/share.cjs')));
app.get('/js/index.js', (req, res) => res.sendFile(path.join(__dirname, '/src/public/js/index.js')));
app.use('/css', assets(path.join(__dirname, '/node_modules/bootstrap/dist/css')));
app.use('/css', assets(path.join(__dirname, '/node_modules/bootstrap-table/dist')));
app.use('/css', assets(path.join(__dirname, '/node_modules/select2/dist/css')));
app.use('/css', assets(path.join(__dirname, '/node_modules/select2-bootstrap-5-theme/dist')));
app.use('/assets', assets(path.join(__dirname, '/src/public/assets')));
app.use('/assets', assets(path.join(__dirname, '/node_modules/bootstrap-icons')));
app.use('/views', assets(path.join(__dirname, '/src/public/views')));

app.use('/', await import('./src/routes/index.ts').then(m => m.default));

// todo взять файлы в routes и помапить их ниже, кроме cities

app.use('/api/settings', await import('./src/routes/settings.ts').then(m => m.default));
app.use('/api/common', await import('./src/routes/common.ts').then(m => m.default));
app.use('/api/gyms', await import('./src/routes/gym.ts').then(m => m.default));
app.use('/api/courts', await import('./src/routes/court.ts').then(m => m.default));
app.use('/api/games', await import('./src/routes/game.ts').then(m => m.default));
app.use('/api/matches', await import('./src/routes/match.ts').then(m => m.default));
app.use('/api/tournament-types', await import('./src/routes/tournament-type.ts').then(m => m.default));
app.use('/api/tournaments', await import('./src/routes/tournament.ts').then(m => m.default));
app.use('/api/users', await import('./src/routes/user.ts').then(m => m.default));
app.use('/api/user-clubs', await import('./src/routes/user-club.ts').then(m => m.default));
app.use('/api/ratings', await import('./src/routes/rating.ts').then(m => m.default));
app.use('/api/groups', await import('./src/routes/group.ts').then(m => m.default));
app.use('/api/states', await import('./src/routes/state.ts').then(m => m.default));
app.use('/api/regions', await import('./src/routes/region.ts').then(m => m.default));
app.use('/api/cities', await import('./src/routes/city.ts').then(m => m.default));
app.use('/api/teams', await import('./src/routes/team.ts').then(m => m.default));
app.use('/api/units', await import('./src/routes/unit.ts').then(m => m.default));
app.use('/api/auth', await import('./src/routes/auth.ts').then(m => m.default));
app.use('/api/sync', await import('./src/routes/sync.ts').then(m => m.default));
app.use('/api/vk', await import('./src/routes/vk.ts').then(m => m.default));

app.use('/web/players', await import('./src/routes/web/player.ts').then(m => m.default));
app.use('/web/tournaments/new/rules', await import('./src/routes/web/tournaments/new/rules.ts').then(m => m.default));

app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
  (res as unknown as { promise: (p: unknown) => void }).promise(Promise.reject(createError(404)));
});

app.use((err: Error, req: express.Request, res: express.Response, next: express.NextFunction) => {
  // set locals, only providing error in dev mode
  res.locals.message = err.message;
  res.locals.error = req.app.get('env') === 'dev' ? err : {};

  // render the error page
  res.status((err as createError.HttpError).status || 500);
  res.render('error');
});

export default app;
