import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { extractPhones } from "../lib/text.js";
import { currentProfileId, dbPathFor, listProfileIds, sharedDbPath } from "../profiles/index.js";
import { MIGRATIONS, SHARED_MIGRATIONS } from "./migrations.js";

// 030: one SQLite file per profile. `db` keeps the node:sqlite API the code was written against (prepare / exec),
// but every statement runs on the CURRENT profile's connection (see profiles/context.ts). Statements are prepared
// lazily and cached per connection, so module-level `const q = { x: db.prepare(...) }` objects keep working.

function open(file: string): DatabaseSync {
  mkdirSync(path.dirname(file), { recursive: true });
  const conn = new DatabaseSync(file);
  conn.exec("PRAGMA journal_mode = WAL;");
  conn.exec("PRAGMA foreign_keys = ON;");
  conn.exec("PRAGMA busy_timeout = 5000;");
  return conn;
}

const versionOf = (conn: DatabaseSync): number => (conn.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;

function migrate(conn: DatabaseSync, migrations: string[], label: string): void {
  const current = versionOf(conn);
  if (current > migrations.length) {
    throw new Error(
      `Database ${label} schema v${current} is newer than this code (v${migrations.length}). Update the code or use a different DB_PATH.`,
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
      console.log(`[db] ${label} migrated to v${v + 1}`);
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

const conns = new Map<string, DatabaseSync>();

/** This profile's connection, opened (and migrated) on first use. */
export function connFor(profile: string): DatabaseSync {
  let c = conns.get(profile);
  if (!c) {
    c = open(dbPathFor(profile));
    migrate(c, MIGRATIONS, profile);
    backfillPhones(c);
    conns.set(profile, c);
  }
  return c;
}

const current = (): DatabaseSync => connFor(currentProfileId());

type Args = SQLInputValue[];

/** A statement that prepares itself on whichever profile's connection runs it. */
export class ProfileStatement {
  private readonly cache = new WeakMap<DatabaseSync, StatementSync>();
  constructor(readonly sql: string) {}
  /** The prepared statement on a given connection (the current profile's by default). */
  on(conn: DatabaseSync = current()): StatementSync {
    let s = this.cache.get(conn);
    if (!s) this.cache.set(conn, (s = conn.prepare(this.sql)));
    return s;
  }
  run(...a: Args) {
    return this.on().run(...a);
  }
  get(...a: Args) {
    return this.on().get(...a);
  }
  all(...a: Args) {
    return this.on().all(...a);
  }
}

/** Sum of a `SELECT COUNT(*) AS n …` over every profile's DB (030: e.g. LLM calls today, since the API keys are shared). */
export function countAllProfiles(stmt: ProfileStatement, ...a: Args): number {
  return listProfileIds().reduce((sum, id) => sum + Number((stmt.on(connFor(id)).get(...a) as { n: number } | undefined)?.n ?? 0), 0);
}

export const db = {
  prepare: (sql: string): ProfileStatement => new ProfileStatement(sql),
  exec: (sql: string): void => current().exec(sql),
};

// ---- shared DB (030): work that doesn't depend on the person, e.g. the LLM extraction cache ----

let shared: DatabaseSync | null = null;
export function sharedDb(): DatabaseSync {
  if (!shared) {
    shared = open(sharedDbPath());
    migrate(shared, SHARED_MIGRATIONS, "shared");
  }
  return shared;
}

export function schemaVersion(): number {
  return versionOf(current());
}

export function dbHealth(): { ok: boolean; schemaVersion: number; path: string; profile: string; error?: string } {
  const profile = currentProfileId();
  try {
    current().prepare("SELECT 1").get();
    return { ok: true, schemaVersion: schemaVersion(), path: dbPathFor(profile), profile };
  } catch (err) {
    return { ok: false, schemaVersion: -1, path: dbPathFor(profile), profile, error: String(err) };
  }
}

// The default profile's DB opens (and migrates) at startup, as before 030; others open on first use.
connFor("default");
