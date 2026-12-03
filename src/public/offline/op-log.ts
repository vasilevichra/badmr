// Журнал офлайн-операций в локальной БД: таблица клиентская, серверу
// неизвестна — на снапшот не влияет и с прода не приходит.
//
// Инварианты:
//  - порядок реплея = порядок ввода: ts монотонный (коллизия одной
//    миллисекунды сдвигает вторую запись на +1, порядок вставки сохранён);
//  - clearOps удаляет применённый при синке префикс (ts <= upToTs),
//    неотправленный хвост обязан пережить частично отклонённый синк.
import DB from "./sqlite-driver.ts";

export interface OpRecord {
  ts: number;
  method: string;
  url: string;
  query: string;
  body: string;
}

class OpLog {
  db!: DB;

  constructor(db: DB) {
    this.db = db;
    this.db.exec(`CREATE TABLE IF NOT EXISTS op_log
                  (
                      ts     INTEGER PRIMARY KEY,
                      method TEXT NOT NULL,
                      url    TEXT NOT NULL,
                      query  TEXT NOT NULL,
                      body   TEXT NOT NULL
                  )`);
  }

  appendOp(op: Omit<OpRecord, "ts"> & { ts?: number }): OpRecord {
    // ts монотонный для авто-пути; явный ts вставляется как есть,
    // коллизия первичного ключа сдвигает запись за последнюю
    const last = this.db.get<{ ts: number }>("SELECT max(ts) AS ts FROM op_log")?.ts ?? 0;
    let ts = op.ts ?? Math.max(Date.now(), last + 1);
    if (this.db.get("SELECT ts FROM op_log WHERE ts = ?", [ts])) {
      ts = last + 1;
    }
    this.db.run("INSERT INTO op_log (ts, method, url, query, body) VALUES (?, ?, ?, ?, ?)",
        [ts, op.method, op.url, op.query, op.body]);
    return { ...op, ts };
  }

  pendingOps(): OpRecord[] {
    return this.db.all<OpRecord>("SELECT ts, method, url, query, body FROM op_log ORDER BY ts");
  }

  clearOps(upToTs: number): void {
    this.db.run("DELETE FROM op_log WHERE ts <= ?", [upToTs]);
  }
}

export default OpLog;
