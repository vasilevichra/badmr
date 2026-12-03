import Express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const router = Express.Router();
import { ensureLoggedIn } from 'connect-ensure-login';
import SyncRepo from '../repositories/sync.ts';
const syncRepo = new SyncRepo();

// полный дамп БД (VACUUM INTO): офлайн-клиент стартует с точной копии
// прода, включая рейтинги прошлых турниров; байты — тело ответа,
// версия данных — заголовок X-Sync-Version
router.get('/snapshot', ensureLoggedIn(), (req, res) => {
  const tmp = path.join(os.tmpdir(), `badmr-snapshot-${process.pid}-${Date.now()}.sqlite3`);
  try {
    const version = syncRepo.vacuumInto(tmp);
    res.set('X-Sync-Version', String(version));
    res.status(200).send(fs.readFileSync(tmp));
  } finally {
    fs.rmSync(tmp, { force: true });
  }
});

export default router;
