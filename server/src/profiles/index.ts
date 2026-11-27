// Profiles on disk (030). `default` = the files directly in profile/ (and data/hireloop.db), as before profiles
// existed. Every other profile is a folder profile/<id>/ with the same files, and data/profiles/<id>.db.
// Paths only: no DB import, so config.ts and db/index.ts can use this.

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { currentProfileId, DEFAULT_PROFILE } from "./context.js";

export { currentProfileId, DEFAULT_PROFILE, perProfile, withProfile } from "./context.js";

export const PROFILE_ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;

export class ProfileError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

// Same resolution as config.ts (relative paths are from the project root). Repeated here because config.ts imports
// this file; read at call time so tests can set PROFILE_DIR / DB_PATH first.
const projectRoot = () => path.resolve(import.meta.dirname, "..", "..", "..");
const fromRoot = (p: string) => (path.isAbsolute(p) ? p : path.join(projectRoot(), p));
const root = () => fromRoot(process.env.PROFILE_DIR ?? "profile");
const dbDefault = () => fromRoot(process.env.DB_PATH ?? "data/hireloop.db");

/** Folder holding this profile's files. */
export function profileDirFor(id: string): string {
  return id === DEFAULT_PROFILE ? root() : path.join(root(), id);
}

/** This profile's SQLite file. */
export function dbPathFor(id: string): string {
  return id === DEFAULT_PROFILE ? dbDefault() : path.join(path.dirname(dbDefault()), "profiles", `${id}.db`);
}

/** Work shared by all profiles (the LLM extraction cache). */
export const sharedDbPath = (): string => path.join(path.dirname(dbDefault()), "shared.db");

/** `default` first, then profile/<id>/ folders in name order. */
export function listProfileIds(): string[] {
  let extra: string[] = [];
  try {
    extra = readdirSync(root())
      .filter((n) => PROFILE_ID_RE.test(n) && n !== DEFAULT_PROFILE && statSync(path.join(root(), n)).isDirectory())
      .sort();
  } catch {
    /* no profile folder yet */
  }
  return [DEFAULT_PROFILE, ...extra];
}

export const profileExists = (id: string): boolean => listProfileIds().includes(id);

/** The `# Name` heading of profile.md, else the id. */
export function profileName(id: string): string {
  try {
    const md = readFileSync(path.join(profileDirFor(id), "profile.md"), "utf8");
    const m = md.match(/^#\s+(.+?)\s*$/m);
    if (m && !/[<>[\]]|your (full )?name/i.test(m[1])) return m[1].slice(0, 60); // not the template's placeholder
  } catch {
    /* not written yet */
  }
  return id;
}

/** Creates profile/<id>/ (empty: the setup wizard fills it in). */
export function createProfile(idRaw: unknown): string {
  const id = typeof idRaw === "string" ? idRaw.trim().toLowerCase() : "";
  if (!PROFILE_ID_RE.test(id)) {
    throw new ProfileError(400, "Profile id: 1–32 lowercase letters, digits or dashes (not at the start or end), e.g. priya");
  }
  if (id === DEFAULT_PROFILE || existsSync(profileDirFor(id))) throw new ProfileError(409, `Profile "${id}" already exists`);
  mkdirSync(profileDirFor(id), { recursive: true });
  return id;
}

/** `<ID>` in per-profile env var names: uppercased, dashes → underscores. */
export const envSuffix = (id: string): string => id.toUpperCase().replace(/-/g, "_");

/**
 * A per-profile secret. `default` reads `NAME`, profile `x` reads `NAME__X`. Never falls back to another profile's
 * value, so one person's Gmail is never used for the other's email.
 */
export function profileEnv(name: string, id = currentProfileId()): string {
  return process.env[envName(name, id)] ?? "";
}

/** The env var name this profile reads, for messages: `GMAIL_USER` or `GMAIL_USER__FRIEND`. */
export const envName = (name: string, id = currentProfileId()): string => (id === DEFAULT_PROFILE ? name : `${name}__${envSuffix(id)}`);

/** The current profile's folder as shown in messages: `profile` or `profile/<id>`. */
export const relProfileDir = (id = currentProfileId()): string => (id === DEFAULT_PROFILE ? "profile" : `profile/${id}`);

/** `--profile <id>` from a script's arguments (030), checked; `default` when absent. */
export function profileFromArgs(args: string[]): string {
  const at = args.indexOf("--profile");
  if (at < 0) return DEFAULT_PROFILE;
  const id = (args[at + 1] ?? "").trim().toLowerCase();
  if (!profileExists(id)) throw new ProfileError(404, `Unknown profile "${id}". Profiles: ${listProfileIds().join(", ")}`);
  return id;
}
