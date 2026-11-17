import { mkdirSync } from "node:fs";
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

export function schemaVersion(): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  return row.user_version;
}

function migrate(): void {
  const current = schemaVersion();
  if (current > MIGRATIONS.length) {
    throw new Error(
      `Database schema v${current} is newer than this code (v${MIGRATIONS.length}). Update the code or use a different DB_PATH.`,
    );
  }
  for (let v = current; v < MIGRATIONS.length; v++) {
    // A table rebuild (SQLite's 12-step ALTER procedure) needs foreign keys off, or DROP TABLE would cascade.
    // The pragma can't change inside a transaction, so it's switched around it, and keys are checked before COMMIT.
    const fkOff = MIGRATIONS[v].includes("-- @fk-off");
    if (fkOff) db.exec("PRAGMA foreign_keys = OFF;");
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[v]);
      if (fkOff) {
        const bad = db.prepare("PRAGMA foreign_key_check").all();
        if (bad.length) throw new Error(`Migration v${v + 1} broke ${bad.length} foreign key(s)`);
      }
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec("COMMIT");
      console.log(`[db] migrated to v${v + 1}`);
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    } finally {
      if (fkOff) db.exec("PRAGMA foreign_keys = ON;");
    }
  }
}

migrate();

/** 021: posts stored before phones were extracted get them once. */
function backfillPhones(): void {
  const rows = db.prepare("SELECT id, text, raw_text FROM posts WHERE phones IS NULL").all() as { id: number; text: string; raw_text: string }[];
  if (!rows.length) return;
  const set = db.prepare("UPDATE posts SET phones = ? WHERE id = ?");
  db.exec("BEGIN");
  try {
    for (const r of rows) set.run(JSON.stringify(extractPhones(r.text || r.raw_text)), r.id);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
backfillPhones();

export function dbHealth(): { ok: boolean; schemaVersion: number; path: string; error?: string } {
  try {
    db.prepare("SELECT 1").get();
    return { ok: true, schemaVersion: schemaVersion(), path: config.dbPath };
  } catch (err) {
    return { ok: false, schemaVersion: -1, path: config.dbPath, error: String(err) };
  }
}
