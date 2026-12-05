import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "../config.js";
import { extractPhones } from "../lib/text.js";
import { MIGRATIONS } from "./migrations.js";

mkdirSync(path.dirname(config.dbPath), { recursive: true });

export const db = new DatabaseSync(config.dbPath);
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = ON;");
db.exec("PRAGMA busy_timeout = 5000;");

const versionOf = (conn: DatabaseSync): number => (conn.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;

function migrate(conn: DatabaseSync, migrations: string[]): void {
  const current = versionOf(conn);
  if (current > migrations.length) {
    throw new Error(
      `Database schema v${current} is newer than this code (v${migrations.length}). Update the code or use a different DB_PATH.`,
    );
  }
  for (let v = current; v < migrations.length; v++) {
    // A table rebuild (SQLite's 12-step ALTER procedure) needs foreign keys off, or DROP TABLE would cascade.
    // The pragma can't change inside a transaction, so it's switched around it, and keys are checked before COMMIT.
    const fkOff = migrations[v].includes("-- @fk-off");
    if (fkOff) conn.exec("PRAGMA foreign_keys = OFF;");
    conn.exec("BEGIN");
    try {
      conn.exec(migrations[v]);
      if (fkOff) {
        const bad = conn.prepare("PRAGMA foreign_key_check").all();
        if (bad.length) throw new Error(`Migration v${v + 1} broke ${bad.length} foreign key(s)`);
      }
      conn.exec(`PRAGMA user_version = ${v + 1}`);
      conn.exec("COMMIT");
      console.log(`[db] migrated to v${v + 1}`);
    } catch (err) {
      conn.exec("ROLLBACK");
      throw err;
    } finally {
      if (fkOff) conn.exec("PRAGMA foreign_keys = ON;");
    }
  }
}

/** 021: posts stored before phones were extracted get them once. */
function backfillPhones(conn: DatabaseSync): void {
  const rows = conn.prepare("SELECT id, text, raw_text FROM posts WHERE phones IS NULL").all() as { id: number; text: string; raw_text: string }[];
  if (!rows.length) return;
  const set = conn.prepare("UPDATE posts SET phones = ? WHERE id = ?");
  conn.exec("BEGIN");
  try {
    for (const r of rows) set.run(JSON.stringify(extractPhones(r.text || r.raw_text)), r.id);
    conn.exec("COMMIT");
  } catch (err) {
    conn.exec("ROLLBACK");
    throw err;
  }
}

/** 036: the job-source history lived in data/shared.db (removed with profiles). Copied once, when v13 creates the table. */
function copySharedSourceRuns(conn: DatabaseSync): void {
  const old = path.join(path.dirname(config.dbPath), "shared.db");
  if (!existsSync(old)) return;
  const cols = "run, at, trigger, source, target, found, kept, new_jobs, calls, error";
  conn.prepare("ATTACH DATABASE ? AS old").run(old);
  try {
    if (conn.prepare("SELECT 1 FROM old.sqlite_master WHERE type = 'table' AND name = 'source_runs'").get()) {
      const { changes } = conn.prepare(`INSERT INTO source_runs (${cols}) SELECT ${cols} FROM old.source_runs ORDER BY id`).run();
      console.log(`[db] copied ${changes} job-source run(s) from shared.db`);
    }
  } finally {
    conn.exec("DETACH DATABASE old");
  }
}

const before = versionOf(db);
migrate(db, MIGRATIONS);
if (before < 13) copySharedSourceRuns(db);
backfillPhones(db);

export function schemaVersion(): number {
  return versionOf(db);
}

export function dbHealth(): { ok: boolean; schemaVersion: number; path: string; error?: string } {
  try {
    db.prepare("SELECT 1").get();
    return { ok: true, schemaVersion: schemaVersion(), path: config.dbPath };
  } catch (err) {
    return { ok: false, schemaVersion: -1, path: config.dbPath, error: String(err) };
  }
}
