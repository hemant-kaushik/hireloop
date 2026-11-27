// npm run db:reset — fresh start (020). Moves data/hireloop.db (+ -wal, -shm) into data/backups/ instead of erasing
// it, so nothing is lost by accident. The next `npm run dev` creates a new empty database.
// Refuses while the HireLoop API is running (it holds the database open): stop `npm run dev` first.
//
//   npm run db:reset              move the database to data/backups/
//   npm run db:reset -- --dry-run show what would be moved
//   npm run db:reset -- --profile <id>   that profile's database instead of the default one (030)

import { existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { config } from "../config.js";
import { dbPathFor, profileFromArgs } from "../profiles/index.js";

export type ResetResult = { moved: { from: string; to: string }[]; backupDir: string; dryRun: boolean };

/** True if something answers as HireLoop on the API port. */
export async function apiRunning(port = config.port): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    const body = (await res.json().catch(() => null)) as { app?: string } | null;
    return body?.app === "hireloop";
  } catch {
    return false;
  }
}

export function resetDb(dbPath = config.dbPath, opts: { dryRun?: boolean; now?: Date } = {}): ResetResult {
  const stamp = (opts.now ?? new Date()).toISOString().replace(/[:.]/g, "-");
  const backupDir = path.join(path.dirname(dbPath), "backups");
  const moved: ResetResult["moved"] = [];
  for (const suffix of ["", "-wal", "-shm"]) {
    const from = dbPath + suffix;
    if (!existsSync(from) || !statSync(from).isFile()) continue;
    const to = path.join(backupDir, `${path.basename(dbPath, ".db")}-${stamp}.db${suffix}`);
    moved.push({ from, to });
  }
  if (!opts.dryRun && moved.length) {
    mkdirSync(backupDir, { recursive: true });
    for (const m of moved) renameSync(m.from, m.to);
  }
  return { moved, backupDir, dryRun: !!opts.dryRun };
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  if (await apiRunning()) {
    console.error(`HireLoop is running on port ${config.port} and has the database open.\nStop \`npm run dev\` (Ctrl+C), then run this again.`);
    process.exit(1);
  }
  const dbPath = dbPathFor(profileFromArgs(process.argv.slice(2)));
  const r = resetDb(dbPath, { dryRun });
  if (!r.moved.length) {
    console.log(`No database at ${dbPath}: already a fresh start. \`npm run dev\` will create one.`);
    return;
  }
  for (const m of r.moved) console.log(`${dryRun ? "Would move" : "Moved"} ${path.relative(process.cwd(), m.from)} → ${path.relative(process.cwd(), m.to)}`);
  console.log(
    dryRun
      ? "\nDry run: nothing was moved."
      : `\nFresh start ready. Run \`npm run dev\`; a new empty database is created.\nThe old one is kept in ${r.backupDir} (delete it when you don't need it).`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`db:reset failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
