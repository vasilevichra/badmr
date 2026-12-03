import Repository from './common.ts';
import DB from "../db.ts";

class Sync {
  declare static _instance: Sync | undefined;
  db!: DB;

  constructor() {
    if (Sync._instance) {
      return Sync._instance;
    }
    Sync._instance = this;

    this.db = new Repository().db;
  }

  version(): number {
    return this.db.get<{ data_version: number }>("SELECT data_version FROM sync_meta WHERE id = 1")?.data_version ?? 0;
  }

  /** Инкремент версии данных: вызывается на каждой успешной мутации
   *  (res.promise) и на реплее журнала; сбой не должен ломать ответ. */
  bumpVersion(): void {
    this.db.run("UPDATE sync_meta SET data_version = data_version + 1 WHERE id = 1");
  }

  /** Полный дамп БД в файл (VACUUM INTO). Возвращает версию, прочитанную
   *  ДО дампа: мутация между чтением и дампом делает снапшот новее версии —
   *  клиент с устаревшим baseVersion будет отвергнут при синке (fail-closed);
   *  обратный порядок дал бы клиенту «будущее», которое не применится. */
  vacuumInto(filePath: string): number {
    const version = this.version();
    // VACUUM INTO не параметризуется путём — экранируем вручную
    const quoted = filePath.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${quoted}'`);
    return version;
  }
}

export default Sync;
