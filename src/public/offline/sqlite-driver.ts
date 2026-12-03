// WASM-драйвер БД: подмена серверного db.ts под тем же интерфейсом
// (run/get/all/exec/transaction/close) для исполнения репозиториев
// и сервисов в браузере. Держит всю БД в памяти: персистентность —
// экспорт/импорт байтами (serializeBytes/deserializeBytes), клиент
// скидывает их в OPFS (задача 5).
//
// Типы пакета слишком широкие, сигнатуры фиксируем локально; серверный
// db.ts сознательно не импортируем — он тянет node:sqlite.
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";

export interface RunResult {
  id: number;
}

export type SqliteParam = string | number | bigint | null | Uint8Array;
export type SqliteParams = SqliteParam[] | Record<string, SqliteParam>;

/* eslint-disable @typescript-eslint/no-explicit-any */
type Sqlite3 = any;

let sqlite3: Sqlite3 | null = null;

// живая локальная БД воркера: репозитории создают new DB(path) со своим
// серверным путём — в офлайн-бандле все они обязаны получить одну и ту же
// локальную БД, поэтому конструктор возвращает прикреплённый инстанс
let live: DB | null = null;

/** Прикрепляет живую локальную БД (вызывается в воркере после ensureDb,
 *  до первого обращения к репозиториям). */
export function setLiveDb(db: DB): void {
  live = db;
}

/** Инициализация WASM-модуля — один раз до создания первого DB. */
export async function initSqlite(): Promise<void> {
  if (sqlite3) return;
  // в браузере wasm-бинарник копируется сборкой в /offline/; в node
  // (тесты) пакет находит его сам
  const inBrowser = typeof document !== "undefined" || typeof importScripts === "function";
  const init = sqlite3InitModule as unknown as (o?: unknown) => Promise<Sqlite3>;
  sqlite3 = await init(inBrowser ? { locateFile: () => "/offline/sqlite3.wasm" } : undefined);
}

class DB {
  db: Sqlite3;

  constructor(dbFilePath: string, vfs?: string) {
    if (!sqlite3) {
      throw new Error("sqlite-driver: сначала вызовите initSqlite()");
    }
    if (live) {
      // репозитории не знают про офлайн: все открытия «файла» — одна БД
      return live;
    }
    this.db = new sqlite3.oo1.DB(dbFilePath, "c", vfs);
  }

  /** Выполняет одиночный оператор записи, возвращает lastInsertRowid. */
  run(sql: string, params: SqliteParams = []): RunResult {
    this.db.exec({ sql, bind: params as any });
    const id = sqlite3.capi.sqlite3_last_insert_rowid(this.db);
    return { id: typeof id === "bigint" ? Number(id) : id };
  }

  get<T = Record<string, unknown>>(sql: string, params: SqliteParams = []): T | undefined {
    const rows: T[] = [];
    this.db.exec({ sql, bind: params as any, rowMode: "object", resultRows: rows });
    // как в db.ts — обычные объекты, не null-прототип
    return rows.length === 0 ? undefined : { ...rows[0] };
  }

  all<T = Record<string, unknown>>(sql: string, params: SqliteParams = []): T[] {
    const rows: T[] = [];
    this.db.exec({ sql, bind: params as any, rowMode: "object", resultRows: rows });
    return rows.map(row => ({ ...row }));
  }

  /** Выполняет многостатментный SQL-скрипт (схема, сиды, несколько операторов). */
  exec(sql: string) {
    this.db.exec(sql);
  }

  /** Выполняет набор операторов [sql, ...params] в транзакции,
   *  возвращает результаты каждого оператора. При ошибке — ROLLBACK. */
  transaction(statements: SqliteParam[][]): RunResult[] {
    this.db.exec("BEGIN");
    try {
      const results = statements.map(([sql, ...params]) => this.run(sql as string, params));
      this.db.exec("COMMIT");
      return results;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Полный дамп БД байтами (export на синк вниз/в OPFS). */
  serializeBytes(): Uint8Array {
    return new Uint8Array(sqlite3.capi.sqlite3_js_db_export(this.db));
  }

  /** Заменяет содержимое БД байтами дампа (import снапшота прода). */
  deserializeBytes(bytes: Uint8Array): void {
    // FREEONCLOSE: sqlite освобождает кучу за собой; без выделения в
    // WASM-куче биндинг не принимает байты (ожидает WasmPointer).
    // szBuf — потолок роста memdb: равный размеру дампа, он делает БД
    // read-only по факту — первая же запись после импорта даёт
    // SQLITE_FULL (кейс: op_log в ensureDb). Запас = x2: офлайн-дельты
    // — килобайты, снапшот прода ~3.4 МБ.
    const buf = new Uint8Array(bytes.length * 2);
    buf.set(bytes);
    const ptr = sqlite3.wasm.allocFromTypedArray(buf);
    const rc = sqlite3.capi.sqlite3_deserialize(this.db, "main", ptr, bytes.length, buf.length, 1);
    if (rc !== 0) {
      throw new Error(`sqlite-driver: deserialize не удался, код ${rc}`);
    }
  }

  close() {
    this.db.close();
  }
}

export default DB;
