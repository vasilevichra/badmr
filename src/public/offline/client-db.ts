// Локальная БД офлайн-режима: единственная точка получения БД.
// Исполняется в воркере (см. db-worker.ts); в node-тестах — напрямую
// с заглушками лока, сети и хранилища.
//
// Инварианты:
//  - лок «badmr-offline-db» держится всю жизнь вкладки — писатель один
//    («за судейским планшетом»), вторая вкладка получает offline-db-locked;
//  - пустое хранилище = первый запуск: снапшот прода скачивается целиком;
//  - непустое = продолжение офлайна: сеть не трогаем до явного синка.
import DB, { initSqlite } from "./sqlite-driver.ts";

export interface DbHandle {
  db: DB;
  /** версия данных снапшота, из которого собрана локальная БД */
  version: number;
}

export interface ClientDbDeps {
  /** Web Locks с семантикой ifAvailable: null — лок занят другой вкладкой;
   *  после успешного захвата лок удерживается до выгрузки вкладки
   *  (браузер держит его через неразрешённый gate, заглушка — навсегда) */
  lock<T>(fn: () => Promise<T>): Promise<T | null>;
  /** GET /api/sync/snapshot: байты дампа и версия из заголовка */
  fetchSnapshot(): Promise<{ bytes: Uint8Array; version: number }>;
  /** OPFS-файл локальной копии: байты или null, если файла нет */
  storage: {
    read(): Promise<Uint8Array | null>;
    write(bytes: Uint8Array): Promise<void>;
  };
}

export interface ClientDb {
  ensureDb(): Promise<DbHandle>;
}

export function createClientDb(deps: ClientDbDeps): ClientDb {
  let instance: Promise<DbHandle> | null = null;

  const acquire = async (): Promise<DbHandle> => {
    await initSqlite();

    const acquired = await deps.lock(async (): Promise<DbHandle> => {
      const saved = await deps.storage.read();
      const db = new DB(":memory:");

      if (saved) {
        db.deserializeBytes(saved);
        const version = db.get<{ data_version: number }>("SELECT data_version FROM sync_meta")?.data_version ?? 0;
        return { db, version };
      }

      const { bytes, version } = await deps.fetchSnapshot();
      db.deserializeBytes(bytes);
      await deps.storage.write(bytes);
      return { db, version };
    });

    if (acquired === null) {
      // лок уже держит другая вкладка — писать из двух мест нельзя
      throw new Error("offline-db-locked");
    }
    return acquired;
  };

  return {
    ensureDb(): Promise<DbHandle> {
      if (!instance) {
        instance = acquire();
      }
      return instance;
    },
  };
}
