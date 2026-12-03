// WASM-драйвер БД: подмена серверного db.ts под тем же интерфейсом
// (run/get/all/transaction) для исполнения репозиториев и сервисов
// в браузере. Реализация — в задаче 3 плана offline-pwa.
//
// Типы дублируются локально (import type из серверного db.ts допустим,
// но сигнатуры фиксируем здесь, чтобы драйвер не зависел от node-модуля).

export interface RunResult {
  id: number;
}

export type SqliteParam = string | number | bigint | null | Uint8Array;
export type SqliteParams = SqliteParam[] | Record<string, SqliteParam>;

export class OfflineDB {
  run(_sql: string, _params: SqliteParams = []): RunResult {
    throw new Error("sqlite-driver: не инициализирован");
  }

  get<T = Record<string, unknown>>(_sql: string, _params: SqliteParams = []): T | undefined {
    throw new Error("sqlite-driver: не инициализирован");
  }

  all<T = Record<string, unknown>>(_sql: string, _params: SqliteParams = []): T[] {
    throw new Error("sqlite-driver: не инициализирован");
  }

  transaction(_statements: [string, ...SqliteParam[]][]): RunResult[] {
    throw new Error("sqlite-driver: не инициализирован");
  }
}

export default new OfflineDB();
