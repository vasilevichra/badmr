import Express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
const router = Express.Router();
import { ensureLoggedIn } from 'connect-ensure-login';
import SyncRepo from '../repositories/sync.ts';
import SyncService, { type SyncOp } from '../services/sync.ts';
const syncRepo = new SyncRepo();
const syncService = new SyncService();

// Дамп качает любой зарегистрированный игрок — секреты и ПДн в нём
// недопустимы: клиенту для расчётов нужны имена/рейтинги, но не
// пароли и контакты (уведомления шлёт сервер из своей БД).
const STRIP = "UPDATE user SET hashed_password = NULL, phone = NULL, email = NULL, tg_id = NULL, vk_id = NULL";

// полный дамп БД (VACUUM INTO): офлайн-клиент стартует с точной копии
// прода, включая рейтинги прошлых турниров; байты — тело ответа,
// версия данных — заголовок X-Sync-Version
router.get('/snapshot', ensureLoggedIn(), (req, res) => {
  const tmp = path.join(os.tmpdir(), `badmr-snapshot-${process.pid}-${Date.now()}.sqlite3`);
  try {
    const version = syncRepo.vacuumInto(tmp);
    const dump = new DatabaseSync(tmp);
    try {
      dump.exec(STRIP);
    } finally {
      dump.close();
    }
    res.set('X-Sync-Version', String(version));
    res.status(200).send(fs.readFileSync(tmp));
  } finally {
    fs.rmSync(tmp, { force: true });
  }
});

// реплей офлайн-журнала. Ответ маппится вручную (не res.promise):
// версию данных инкрементирует сам applyOps — по одной на применённую
// операцию, инкремент middleware задвоил бы счёт
router.post('/ops', ensureLoggedIn(), (req, res) => {
  const { baseVersion, ops } = (req.body ?? {}) as { baseVersion?: unknown; ops?: unknown };
  syncService.applyOps(ops as SyncOp[], Number(baseVersion))
      .then(({ status, applied, version, failedOp }) => {
        if (status === 409) {
          return res.status(409).send({ version });
        }
        if (status === 422) {
          return res.status(422).send({ applied, failedOp });
        }
        res.status(200).send({ applied, version });
      })
      .catch((error: Error) =>
          res.status((error as { status?: number }).status || 500).send({ error: error.message }));
});

export default router;
