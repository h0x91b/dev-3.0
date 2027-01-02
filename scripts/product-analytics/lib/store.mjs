// Append-only local history. Old snapshots are never updated or deleted.
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
export const SCHEMA_VERSION = 1;
export const hash = v => createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex').slice(0, 32);

export class Store {
  constructor(dir, { backup = true } = {}) {
    const file = join(dir, 'data', 'history.sqlite');
    const fresh = !existsSync(file);
    this.db = new DatabaseSync(file);
    chmodSync(file, 0o600);
    this.db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
    const version = this.db.prepare('PRAGMA user_version').get().user_version;
    if (version > SCHEMA_VERSION) throw new Error(`history.sqlite schema ${version} is newer than this tool (${SCHEMA_VERSION})`);
    if (version < 1) this.db.exec(`BEGIN;
      CREATE TABLE runs(id INTEGER PRIMARY KEY, report_date TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT, status TEXT NOT NULL,
        tool_version TEXT NOT NULL, schema_version INTEGER NOT NULL, error_code TEXT, stats TEXT);
      CREATE TABLE snapshots(id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES runs(id), qhash TEXT NOT NULL, qkey TEXT NOT NULL,
        start_date TEXT NOT NULL, end_date TEXT NOT NULL, query TEXT NOT NULL, rows TEXT, flags TEXT, unavailable TEXT, fetched_at TEXT NOT NULL, fetched_day TEXT NOT NULL);
      CREATE INDEX snap_hash ON snapshots(qhash, id);
      CREATE TABLE metrics(run_id INTEGER NOT NULL REFERENCES runs(id), report_date TEXT NOT NULL, name TEXT NOT NULL, value REAL, state TEXT NOT NULL, PRIMARY KEY(run_id, name));
      CREATE TABLE reports(run_id INTEGER PRIMARY KEY REFERENCES runs(id), report_date TEXT NOT NULL, revision INTEGER NOT NULL, content_hash TEXT NOT NULL, dir TEXT NOT NULL);
      PRAGMA user_version=1; COMMIT;`);
    if (!fresh && backup) {
      const day = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14), dst = join(dir, 'backups', `history-${day}.sqlite`);
      if (!existsSync(dst)) { this.db.exec(`VACUUM INTO '${dst.replaceAll("'", "''")}'`); chmodSync(dst, 0o600); }
      for (const f of readdirSync(join(dir, 'backups')).filter(f => /^history-\d{14}\.sqlite$/.test(f)).sort().slice(0, -7)) rmSync(join(dir, 'backups', f));
    }
  }
  latest(qhash) { return this.db.prepare('SELECT * FROM snapshots WHERE qhash=? ORDER BY id DESC LIMIT 1').get(qhash); }
  /** One transaction: a run is either all there or not at all. */
  commit(run, snapshots, metrics, report) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const id = Number(this.db.prepare('INSERT INTO runs(report_date,started_at,finished_at,status,tool_version,schema_version,error_code,stats) VALUES(?,?,?,?,?,?,?,?)')
        .run(run.reportDate, run.startedAt, new Date().toISOString(), run.status, run.toolVersion, SCHEMA_VERSION, run.errorCode ?? null, JSON.stringify(run.stats ?? {})).lastInsertRowid);
      const s = this.db.prepare('INSERT INTO snapshots(run_id,qhash,qkey,start_date,end_date,query,rows,flags,unavailable,fetched_at,fetched_day) VALUES(?,?,?,?,?,?,?,?,?,?,?)');
      for (const x of snapshots) s.run(id, x.qhash, x.qkey, x.start, x.end, x.query, x.rows, x.flags, x.unavailable ?? null, x.fetchedAt, x.fetchedDay);
      const m = this.db.prepare('INSERT INTO metrics VALUES(?,?,?,?,?)');
      for (const [name, v] of Object.entries(metrics ?? {})) m.run(id, run.reportDate, name, v === null || v === undefined || !Number.isFinite(v) ? null : v, v === null || v === undefined ? 'unavailable' : 'ok');
      if (report) this.db.prepare('INSERT INTO reports VALUES(?,?,?,?,?)').run(id, run.reportDate, report.revision, report.hash, report.dir);
      this.db.exec('COMMIT');
      return id;
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  lastReport(date) { return this.db.prepare('SELECT * FROM reports WHERE report_date=? ORDER BY revision DESC LIMIT 1').get(date); }
  lastOkDate() { return this.db.prepare('SELECT MAX(report_date) d FROM reports').get().d; }
  integrity() { return this.db.prepare('PRAGMA integrity_check').get().integrity_check; }
  close() { this.db.close(); }
}
