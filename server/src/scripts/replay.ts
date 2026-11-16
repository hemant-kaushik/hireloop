// npm run replay — a read-only report on your local DB: funnel, reasons, LLM usage, your "Wrong?" flags, and a
// what-if: the pre-filter + rules re-run IN MEMORY with the current preferences.yaml, listing every post whose
// status would change (a preview of "Re-apply rules").
//
// Safety: opens the DB read-only with its own connection (never imports db/index.ts, which migrates),
// never calls an LLM, sends nothing anywhere, prints only to this terminal.
//
//   npm run replay                 report
//   npm run replay -- --all        also list every post's decision
//   npm run replay -- --json       machine-readable output
//   npm run replay -- --db <path>  another DB file

import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { config } from "../config.js";
import { loadProfile, skillsFromProfile, type Preferences } from "../lib/profile.js";
import { EXTRACT_VERSION, rowToExtraction, type JobRow } from "../pipeline/job-row.js";
import { prefilter } from "../pipeline/prefilter.js";
import { applyRules } from "../pipeline/rules.js";

const FUNNEL = ["duplicate", "blocked", "rejected_prefilter", "new", "error", "not_job", "filtered_out", "no_email", "matched"] as const;
const LABEL: Record<string, string> = {
  duplicate: "Duplicates",
  blocked: "Blocked author",
  rejected_prefilter: "Pre-filtered (free)",
  new: "Waiting (new)",
  error: "LLM errors",
  not_job: "Not a job (LLM)",
  filtered_out: "Filtered out (your rules)",
  no_email: "Apply manually",
  matched: "Matched (has email)",
};
const DAY = 86_400_000;

type PostRow = {
  id: number; status: string; reject_reason: string | null; author: string | null; text: string; raw_text: string; emails: string;
  posted_label: string | null;
};
type Change = { id: number; author: string | null; snippet: string; from: string; to: string; reason: string | null; legacy: boolean };

export type Report = {
  db: string;
  generatedAt: number;
  posts: number;
  funnel: { status: string; label: string; count: number }[];
  reasons: Record<string, { reason: string; count: number }[]>;
  llm: { provider: string; ok: number; failed: number }[];
  legacy: number;
  whatIf: { changes: Change[]; error?: string };
  flags: { id: number; author: string | null; snippet: string; note: string; flaggedAs: string; reason: string | null; statusNow: string }[];
  decisions?: { id: number; status: string; reason: string | null; author: string | null; snippet: string }[];
};

const snippet = (t: string, n = 70) => {
  const one = t.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};

/** "Needs 6+ yrs; you accept 2–4 yrs" → "Experience out of range" (so reasons group into a short list). */
export function reasonCategory(reason: string): string {
  const r = reason.trim();
  const rules: [RegExp, string][] = [
    [/^None of \d+ roles fit/, "Job list: no role fits"],
    [/^Needs .* you accept/, "Experience out of range"],
    [/^Location .* not in your locations/, "Location not in your list"],
    [/\(avoid list\)$/, "Avoid list"],
    [/doesn't match your roles$/, "Role doesn't match"],
    [/^None of your must-have skills/, "No must-have skill"],
    [/^Internship role$/, "Internship role"],
    [/^Author matches block list/, "Blocked author"],
    [/^Posted .* ago \(older than \d+ days\)$/, "Posted too long ago"],
  ];
  for (const [re, label] of rules) if (re.test(r)) return label;
  return r.replace(/\s*\(.*\)\s*$/, ""); // pre-filter reasons: "Internship/stipend (Interns)" → "Internship/stipend"
}

function group(reasons: string[]): { reason: string; count: number }[] {
  const m = new Map<string, number>();
  for (const r of reasons) m.set(r, (m.get(r) ?? 0) + 1);
  return [...m].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count);
}

export function buildReport(dbPath: string, opts: { all?: boolean; prefs?: Omit<Preferences, "send">; skills?: string[] } = {}): Report {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const posts = db.prepare("SELECT id, status, reject_reason, author, text, raw_text, emails, posted_label FROM posts ORDER BY id").all() as PostRow[];
    const counts = new Map<string, number>();
    for (const p of posts) counts.set(p.status, (counts.get(p.status) ?? 0) + 1);
    const funnel = [...FUNNEL, ...[...counts.keys()].filter((s) => !FUNNEL.includes(s as never))].map((s) => ({
      status: s,
      label: LABEL[s] ?? s,
      count: counts.get(s) ?? 0,
    }));

    const jobs = new Map((db.prepare("SELECT * FROM jobs").all() as JobRow[]).map((j) => [j.post_id as number, j]));
    const legacy = [...jobs.values()].filter((j) => (j.extract_version ?? 1) < EXTRACT_VERSION).length;

    // Filtered-out posts: group the separate reasons from jobs.filter_reasons (a job list counts once, as "no role fits").
    const ruleReasons = (p: PostRow): string[] => {
      const j = jobs.get(p.id);
      const list = j ? (JSON.parse(j.filter_reasons as string) as string[]) : [p.reject_reason!];
      return /^None of \d+ roles fit/.test(list[0] ?? "") ? [list[0]] : list;
    };
    const reasons: Report["reasons"] = {};
    for (const status of ["blocked", "rejected_prefilter", "not_job", "filtered_out", "error"]) {
      const list = posts
        .filter((p) => p.status === status && p.reject_reason)
        .flatMap((p) => (status === "filtered_out" ? ruleReasons(p) : [p.reject_reason!]))
        .map(status === "error" ? (r) => snippet(r, 60) : reasonCategory);
      if (list.length) reasons[status] = group(list);
    }

    const llm = (
      db.prepare("SELECT provider, SUM(ok) AS ok, SUM(1 - ok) AS failed FROM llm_calls WHERE at > ? GROUP BY provider ORDER BY provider").all(Date.now() - 7 * DAY) as {
        provider: string; ok: number; failed: number;
      }[]
    ).map((r) => ({ provider: r.provider, ok: Number(r.ok), failed: Number(r.failed) }));

    // ---- what-if: current preferences, in memory ----
    const whatIf: Report["whatIf"] = { changes: [] };
    try {
      let prefs = opts.prefs;
      let skills = opts.skills;
      if (!prefs) {
        const profile = loadProfile();
        prefs = profile.preferences;
        skills = skillsFromProfile(profile.profileMd);
      }
      for (const p of posts) {
        if (p.status === "duplicate" || p.status === "new" || p.status === "error") continue;
        const body = p.text || p.raw_text;
        const pre = prefilter({ author: p.author, text: body, posted_label: p.posted_label }, prefs);
        let to: string;
        let reason: string | null = null;
        if (!pre.pass) {
          to = pre.status;
          reason = pre.reason;
        } else {
          const j = jobs.get(p.id);
          if (!j) {
            to = "new";
            reason = "passes the pre-filter now; needs Process (LLM)";
          } else {
            const out = applyRules({ text: body, extraction: rowToExtraction(j), prefs, skills: skills ?? [], emails: JSON.parse(p.emails) });
            to = out.status;
            reason = out.filterReasons.join("; ") || null;
          }
        }
        if (to !== p.status) {
          const j = jobs.get(p.id);
          whatIf.changes.push({
            id: p.id, author: p.author, snippet: snippet(body), from: p.status, to, reason,
            legacy: !!j && (j.extract_version ?? 1) < EXTRACT_VERSION,
          });
        }
      }
    } catch (err) {
      whatIf.error = err instanceof Error ? err.message : String(err);
    }

    const flags = (
      db.prepare("SELECT f.*, p.status AS status_now, p.author, p.text FROM flags f JOIN posts p ON p.id = f.post_id ORDER BY f.created_at").all() as {
        post_id: number; note: string; status: string; reason: string | null; status_now: string; author: string | null; text: string;
      }[]
    ).map((f) => ({ id: f.post_id, author: f.author, snippet: snippet(f.text), note: f.note, flaggedAs: f.status, reason: f.reason, statusNow: f.status_now }));

    const report: Report = { db: dbPath, generatedAt: Date.now(), posts: posts.length, funnel, reasons, llm, legacy, whatIf, flags };
    if (opts.all) {
      report.decisions = posts
        .filter((p) => p.status !== "duplicate")
        .map((p) => ({ id: p.id, status: p.status, reason: p.reject_reason, author: p.author, snippet: snippet(p.text || p.raw_text) }));
    }
    return report;
  } finally {
    db.close();
  }
}

export function formatReport(r: Report): string {
  const out: string[] = [];
  const h = (t: string) => out.push("", t, "─".repeat(t.length));
  out.push(`HireLoop replay — ${r.db} (read-only)`, `${r.posts} posts stored`);

  h("Funnel");
  const w = Math.max(...r.funnel.map((f) => f.label.length));
  for (const f of r.funnel) out.push(`  ${f.label.padEnd(w)}  ${String(f.count).padStart(4)}`);

  h("Why posts were dropped");
  if (!Object.keys(r.reasons).length) out.push("  (none)");
  for (const [status, list] of Object.entries(r.reasons)) {
    out.push(`  ${LABEL[status] ?? status}:`);
    for (const x of list) out.push(`    ${String(x.count).padStart(3)} × ${x.reason}`);
  }

  h("LLM calls, last 7 days");
  if (!r.llm.length) out.push("  (none)");
  for (const l of r.llm) out.push(`  ${l.provider.padEnd(8)} ${l.ok} ok, ${l.failed} failed`);

  h("What-if: current preferences.yaml (not saved; Re-apply rules would do this)");
  if (r.whatIf.error) out.push(`  Skipped: ${r.whatIf.error}`);
  else if (!r.whatIf.changes.length) out.push("  No post would change.");
  for (const c of r.whatIf.changes) {
    out.push(`  #${c.id} ${c.from} → ${c.to}${c.legacy ? "  (extracted before 010: re-extract for per-role results)" : ""}`);
    out.push(`      ${c.author ?? "?"}: ${c.snippet}`);
    if (c.reason) out.push(`      ${c.reason}`);
  }
  if (r.legacy) out.push("", `  ${r.legacy} post(s) were extracted before per-role support. In the UI: "Re-extract older posts" (1 LLM call each).`);

  h(`Your "Wrong?" flags (${r.flags.length})`);
  if (!r.flags.length) out.push("  (none) — flag a card in the UI when a decision looks wrong.");
  for (const f of r.flags) {
    out.push(`  #${f.id} flagged as ${f.flaggedAs}${f.statusNow !== f.flaggedAs ? `, now ${f.statusNow}` : ""}: "${f.note || "(no note)"}"`);
    out.push(`      ${f.author ?? "?"}: ${f.snippet}`);
    if (f.reason) out.push(`      reason then: ${f.reason}`);
  }

  if (r.decisions) {
    h("Every decision");
    for (const d of r.decisions) out.push(`  #${d.id} ${d.status.padEnd(18)} ${d.author ?? "?"}: ${d.snippet}${d.reason ? `\n      ${d.reason}` : ""}`);
  }
  out.push("");
  return out.join("\n");
}

function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf("--db");
  const dbPath = at >= 0 && args[at + 1] ? path.resolve(args[at + 1]) : config.dbPath;
  const report = buildReport(dbPath, { all: args.includes("--all") });
  console.log(args.includes("--json") ? JSON.stringify(report, null, 2) : formatReport(report));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (err) {
    console.error(`replay failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
