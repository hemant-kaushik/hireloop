// 045: the one way the app asks Claude (drafts, Apply-manually notes, tailored resumes; 047: find-companies). Your Claude Code login,
// one shared concurrency limit, one daily limit for every run, a 1-hour pause after a usage-limit or login error,
// and every run logged to `events` as `claude_run`. No fallback: when Claude can't run, the work waits.

import type { z } from "zod";
import { config } from "../config.js";
import { db } from "../db/index.js";
import { logEvent } from "../lib/events.js";
import { ClaudeError, runClaude, type ClaudeTool } from "./runner.js";

/** Claude can't run now (off, not installed, paused, daily limit). The caller leaves the work waiting. */
export class ClaudeUnavailableError extends Error {
  constructor(message: string, readonly until: number | null = null) {
    super(message);
  }
}

/** One run failed (bad reply, timeout, crash): reported like any failure; the next run may work. */
export class ClaudeRunError extends Error {}

export type ClaudeJob = "draft" | "note" | "resume" | "resume_ja" | "cv" | "companies"; // 047: companies = find-companies; 049: resume_ja; 050: cv

const PAUSE_MS = 60 * 60_000;
let pausedUntil = 0;
let lastError: string | null = null;
const runsSince = db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'claude_run' AND at >= ?");
const startOfToday = () => new Date().setHours(0, 0, 0, 0);
const hhmm = (t: number) => new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

export const claudeState = () => ({
  usedToday: Number((runsSince.get(startOfToday()) as { n: number }).n),
  limit: config.claude.dailyRuns,
  pausedUntil: pausedUntil > Date.now() ? pausedUntil : null,
  lastError,
});

/** Why Claude can't run right now, or null. */
export function claudeBlocker(): ClaudeUnavailableError | null {
  const c = config.claude;
  if (!c.enabled) return new ClaudeUnavailableError("Claude is turned off (CLAUDE_ENABLED in server/.env).");
  const st = claudeState();
  if (st.pausedUntil) return new ClaudeUnavailableError(`Claude is paused until ${hhmm(st.pausedUntil)} (${lastError ?? "after an error"}).`, st.pausedUntil);
  if (st.usedToday >= st.limit) {
    const tomorrow = startOfToday() + 24 * 3_600_000;
    return new ClaudeUnavailableError(`Claude's daily limit of ${st.limit} runs is used up (CLAUDE_DAILY_RUNS); it continues tomorrow.`, tomorrow);
  }
  return null;
}

// One shared slot pool: drafts and resumes wait for each other.
let active = 0;
const waiting: (() => void)[] = [];
async function acquire(): Promise<void> {
  if (active < config.claude.concurrency) {
    active++;
    return;
  }
  await new Promise<void>((r) => waiting.push(r));
}
function release(): void {
  const next = waiting.shift();
  if (next) next();
  else active--;
}

/**
 * One Claude run. Throws ClaudeUnavailableError when Claude can't run (the work should wait), or an Error for a
 * failed run (bad reply, timeout…), which the caller reports like any failure.
 */
export async function askClaude<S extends z.ZodTypeAny>(input: {
  job: ClaudeJob;
  postId: number | null;
  system: string;
  prompt: string;
  schema: S;
  tools?: readonly ClaudeTool[]; // 047: only find-companies passes any
  timeoutMs?: number;
}): Promise<{ data: z.infer<S>; provider: string; model: string }> {
  const blocked = claudeBlocker();
  if (blocked) throw blocked;
  await acquire();
  try {
    const again = claudeBlocker(); // another run may have hit the limit while this one waited
    if (again) throw again;
    const t0 = Date.now();
    const seconds = () => Math.round((Date.now() - t0) / 1000);
    try {
      const r = await runClaude({ system: input.system, prompt: input.prompt, schema: input.schema, tools: input.tools, timeoutMs: input.timeoutMs });
      logEvent(input.postId, "claude_run", { job: input.job, seconds: seconds(), ok: true, model: r.model });
      lastError = null;
      return { data: r.data, provider: "claude", model: r.model };
    } catch (err) {
      const e = err instanceof ClaudeError ? err : new ClaudeError("failed", err instanceof Error ? err.message : String(err));
      lastError = e.message;
      // A missing command isn't a run: it doesn't count toward the daily limit.
      logEvent(input.postId, e.kind === "not_installed" ? "claude_unavailable" : "claude_run", { job: input.job, seconds: seconds(), ok: false, kind: e.kind, error: e.message });
      if (["usage_limit", "not_logged_in", "not_installed"].includes(e.kind)) {
        pausedUntil = Date.now() + PAUSE_MS;
        throw new ClaudeUnavailableError(`Claude is paused until ${hhmm(pausedUntil)}: ${e.message}`, pausedUntil);
      }
      throw new ClaudeRunError(`Claude: ${e.message}`);
    }
  } finally {
    release();
  }
}

/** For tests. */
export const resetClaudeForTest = () => {
  pausedUntil = 0;
  lastError = null;
};
