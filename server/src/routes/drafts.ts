import { Router, type Response } from "express";
import { db } from "../db/index.js";
import { checkEmailSettings } from "../lib/email-settings.js";
import { contactFromProfile, loadProfile } from "../lib/profile.js";
import { LlmBudgetError, LlmUnavailableError } from "../llm/gateway.js";
import {
  approveDraft, createDraft, DraftError, editDraft, getDraft, pendingDraftIds, regenerateDraft, rejectDraft, reopenDraft, retryDraft, sendRealDraft,
  type DraftRow,
} from "../pipeline/drafts.js";
import { rowToExtraction, type JobRow } from "../pipeline/job-row.js";
import { runState, startProcessing } from "../pipeline/process.js";
import type { RoleResult } from "../pipeline/rules.js";

export const draftsRouter = Router();

const STATUSES = ["drafted", "approved", "sending", "skipped", "rejected", "sent", "test_sent", "failed"];

type PostRow = { id: number; author: string | null; author_headline: string | null; author_url: string | null; url: string | null; job_url: string | null; text: string; posted_label: string | null; status: string };

/** A draft with what the review card needs: the post, the job and the other roles that fit. */
function withContext(rows: DraftRow[]) {
  if (!rows.length) return [];
  const ids = [...new Set(rows.map((d) => d.post_id))];
  const list = ids.map(() => "?").join(",");
  const posts = new Map(
    (db.prepare(`SELECT id, author, author_headline, author_url, url, job_url, text, posted_label, status FROM posts WHERE id IN (${list})`).all(...ids) as PostRow[]).map((p) => [p.id, p]),
  );
  const jobs = new Map((db.prepare(`SELECT * FROM jobs WHERE post_id IN (${list})`).all(...ids) as JobRow[]).map((j) => [j.post_id as number, j]));
  const siblings = db.prepare(`SELECT post_id, role_index, id, status FROM drafts WHERE post_id IN (${list})`).all(...ids) as {
    post_id: number; role_index: number; id: number; status: string;
  }[];

  return rows.map((d) => {
    const p = posts.get(d.post_id);
    const j = jobs.get(d.post_id);
    const ex = j ? rowToExtraction(j) : null;
    const results = j ? (JSON.parse(j.role_results as string) as RoleResult[]) : [];
    const role = ex?.roles[d.role_index];
    const otherRoles = (ex?.roles ?? [])
      .map((r, i) => ({ r, i, res: results[i] }))
      .filter(({ i, res }) => i !== d.role_index && res?.fit)
      .map(({ r, i, res }) => {
        const other = siblings.find((s) => s.post_id === d.post_id && s.role_index === i);
        return {
          index: i, title: r.title, score: res?.score ?? null, emails: res?.emails ?? [],
          same_email: (res?.emails ?? []).map((e) => e.toLowerCase()).includes(d.to_email.toLowerCase()),
          draft: other ? { id: other.id, status: other.status } : null,
        };
      });
    const { parts: _parts, ...rest } = d;
    return {
      ...rest,
      warnings: JSON.parse(d.warnings) as string[],
      edited: d.edited === 1,
      post: p ? { ...p, text: p.text.length > 1500 ? `${p.text.slice(0, 1500)}…` : p.text } : null,
      job: j
        ? {
            title: role?.title ?? (j.title as string | null), company: role?.company ?? ex?.company ?? null,
            exp_min: role?.exp_min ?? null, exp_max: role?.exp_max ?? null, location: role?.location ?? null, work_mode: role?.work_mode ?? null,
            tech_stack: role?.tech_stack ?? [], score: results[d.role_index]?.score ?? (j.score as number | null),
            summary: ex?.summary ?? null, apply_url: role?.apply_url ?? ex?.apply_url ?? null, roles: ex?.roles.length ?? 1,
          }
        : null,
      other_roles: otherRoles,
    };
  });
}

/** GET /api/drafts?status=drafted|approved|skipped|rejected|all */
draftsRouter.get("/", (req, res) => {
  const status = typeof req.query.status === "string" ? req.query.status : "drafted";
  const where = STATUSES.includes(status) ? "WHERE status = ?" : "";
  const order = status === "drafted" ? "ORDER BY created_at ASC, id ASC" : status === "approved" ? "ORDER BY approved_at ASC, id ASC" : "ORDER BY updated_at DESC, id DESC";
  const rows = db.prepare(`SELECT * FROM drafts ${where} ${order} LIMIT 200`).all(...(where ? [status] : [])) as DraftRow[];
  const counts = Object.fromEntries(
    (db.prepare("SELECT status, COUNT(*) AS n FROM drafts GROUP BY status").all() as { status: string; n: number }[]).map((c) => [c.status, c.n]),
  );
  const email = checkEmailSettings();
  let from: string | null = null;
  try {
    from = contactFromProfile(loadProfile().profileMd).email;
  } catch {
    /* the Setup page explains */
  }
  res.json({
    ok: true,
    drafts: withContext(rows),
    counts,
    pending: pendingDraftIds().length,
    from,
    resumes: email.settings?.resumes.map((r) => ({ name: r.name, link: r.link })) ?? [],
    settings: { state: email.state, reason: email.reason ?? null, warnings: email.warnings ?? [] },
  });
});

function fail(res: Response, err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  const status = err instanceof DraftError ? err.status : err instanceof LlmBudgetError ? 429 : err instanceof LlmUnavailableError ? 502 : 400;
  res.status(status).json({ ok: false, error: msg });
}

const one = (d: DraftRow) => withContext([d])[0];
const busy = (res: Response) => {
  if (!runState().running) return false;
  res.status(409).json({ ok: false, error: "Wait for the current run to finish" });
  return true;
};

/** POST /api/drafts { post_id, role_index? } — draft one post (its best role) or another fitting role. 1 LLM call. */
draftsRouter.post("/", async (req, res) => {
  if (busy(res)) return;
  const body = (req.body ?? {}) as { post_id?: unknown; role_index?: unknown };
  const postId = Number(body.post_id);
  const roleIndex = body.role_index === undefined || body.role_index === null ? undefined : Number(body.role_index);
  if (!Number.isInteger(postId) || (roleIndex !== undefined && !Number.isInteger(roleIndex))) {
    res.status(400).json({ ok: false, error: "post_id (and role_index) must be integers" });
    return;
  }
  try {
    res.json({ ok: true, draft: one(await createDraft(postId, roleIndex)) });
  } catch (err) {
    fail(res, err);
  }
});

/** POST /api/drafts/run — drafts every matched post without a draft, in the background (Process run state). */
draftsRouter.post("/run", (_req, res) => {
  if (busy(res)) return;
  try {
    res.status(202).json({ ok: true, state: startProcessing(500, { draftsOnly: true }) });
  } catch (err) {
    fail(res, err);
  }
});

const idOf = (raw: string) => {
  const id = Number(raw);
  if (!Number.isInteger(id)) throw new DraftError(404, "Draft not found");
  return id;
};

draftsRouter.get("/:id", (req, res) => {
  const d = getDraft(Number(req.params.id));
  if (!d) {
    res.status(404).json({ ok: false, error: "Draft not found" });
    return;
  }
  res.json({ ok: true, draft: one(d) });
});

/** PUT /api/drafts/:id { to_email?, subject?, body?, resume?, hr_name? } */
draftsRouter.put("/:id", (req, res) => {
  try {
    res.json({ ok: true, draft: one(editDraft(idOf(req.params.id), req.body ?? {})) });
  } catch (err) {
    fail(res, err);
  }
});

/** POST /api/drafts/:id/regenerate { hint? } — 1 LLM call; replaces manual edits. */
draftsRouter.post("/:id/regenerate", async (req, res) => {
  if (busy(res)) return;
  const hint = (req.body as { hint?: unknown } | undefined)?.hint;
  try {
    res.json({ ok: true, draft: one(await regenerateDraft(idOf(req.params.id), typeof hint === "string" ? hint : null)) });
  } catch (err) {
    fail(res, err);
  }
});

for (const [action, fn] of [
  ["approve", approveDraft], ["reject", rejectDraft], ["reopen", reopenDraft], ["retry", retryDraft], ["send-real", sendRealDraft],
] as const) {
  draftsRouter.post(`/:id/${action}`, (req, res) => {
    try {
      res.json({ ok: true, draft: one(fn(idOf(req.params.id))) });
    } catch (err) {
      fail(res, err);
    }
  });
}
