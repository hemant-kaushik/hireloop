import { Router, type Response } from "express";
import { db } from "../db/index.js";
import { checkEmailSettings } from "../lib/email-settings.js";
import { contactFromProfile, loadProfile } from "../lib/profile.js";
import { ClaudeRunError, ClaudeUnavailableError } from "../skills/claude.js";
import { LlmBudgetError, LlmUnavailableError } from "../llm/gateway.js";
import {
  approveDraft, attachInstead, createDraft, DraftError, editDraft, getDraft, pendingDraftIds, regenerateDraft, rejectDraft, reopenDraft, retryDraft, sendRealDraft,
  type DraftRow,
} from "../prepare/drafts.js";
import { EXTRACT_VERSION, rowToExtraction, type JobRow } from "../process/job-row.js";
import { refreshForDraft, runState, startProcessing } from "../process/process.js";
import { setOutcome } from "../send/replies/check.js";
import { createDueFollowups } from "../send/followups.js";
import type { RoleResult } from "../process/rules.js";
import { PrepareError, resumeView } from "../prepare/prepare.js";
import { tailoringOn } from "../prepare/resume/source.js";
import { enqueueDocs, parseAttachments, resumeFile } from "../prepare/resume/store.js";
import { contentDisposition } from "../lib/content-disposition.js";

export const draftsRouter = Router();

const STATUSES = ["drafted", "approved", "sending", "skipped", "rejected", "sent", "test_sent", "failed"];
/** 046: the Ready page's three segments. */
const GROUPS: Record<string, string[]> = {
  review: ["drafted"],
  queue: ["approved", "sending", "failed"],
  done: ["sent", "test_sent", "skipped"],
};
const inStatuses = (list: string[]) => `status IN (${list.map((x) => `'${x}'`).join(", ")})`;

/**
 * Drafts in To review that can't be approved yet (listed under "Needs details"): a [FILL IN] (023), or an email that
 * attaches the resume and has no ready PDF (039), or a Japan job whose 履歴書 / 職務経歴書 aren't ready (049).
 */
const NEEDS = `(status = 'drafted' AND (body LIKE '%[FILL IN]%' OR subject LIKE '%[FILL IN]%'
  OR (resume_mode = 'attach' AND kind = 'email' AND (
    NOT EXISTS (SELECT 1 FROM tailored_resumes t WHERE t.post_id = drafts.post_id AND t.role_index = drafts.role_index AND t.status = 'ready')
    OR EXISTS (SELECT 1 FROM prepare_queue w WHERE w.post_id = drafts.post_id AND w.role_index = drafts.role_index
               AND (w.state != 'done' OR w.ja_state IN ('queued', 'running', 'failed')))
    OR EXISTS (SELECT 1 FROM tailored_resumes t WHERE t.post_id = drafts.post_id AND t.role_index = drafts.role_index
               AND t.kind IN ('rirekisho', 'shokumu') AND t.status != 'ready')))))`;

/** [EMAIL2] → the post's 2nd email (the LLM only saw placeholders; you see the real address). */
const unmask = (s: string | null, emails: string[]) => s?.replace(/\[EMAIL(\d+)\]/g, (m, n: string) => emails[Number(n) - 1] ?? m) ?? null;

type PostRow = { id: number; author: string | null; author_headline: string | null; author_url: string | null; url: string | null; job_url: string | null; text: string; posted_label: string | null; status: string; phones: string | null; emails: string };
const withoutEmails = ({ emails: _e, ...p }: PostRow) => p;

/** A draft with what the review card needs: the post, the job and the other roles that fit. */
function withContext(rows: DraftRow[]) {
  if (!rows.length) return [];
  const ids = [...new Set(rows.map((d) => d.post_id))];
  const list = ids.map(() => "?").join(",");
  const posts = new Map(
    (db.prepare(`SELECT id, author, author_headline, author_url, url, job_url, text, posted_label, status, phones, emails FROM posts WHERE id IN (${list})`).all(...ids) as PostRow[]).map((p) => [p.id, p]),
  );
  const jobs = new Map((db.prepare(`SELECT * FROM jobs WHERE post_id IN (${list})`).all(...ids) as JobRow[]).map((j) => [j.post_id as number, j]));
  const replies = db.prepare(
    `SELECT id, draft_id, from_email, from_name, subject, snippet, kind, received_at, matched_by FROM replies
     WHERE draft_id IN (${rows.map(() => "?").join(",")}) ORDER BY received_at ASC`,
  ).all(...rows.map((d) => d.id)) as (Record<string, unknown> & { draft_id: number })[];
  const siblings = db.prepare(`SELECT post_id, role_index, id, status FROM drafts WHERE post_id IN (${list})`).all(...ids) as {
    post_id: number; role_index: number; id: number; status: string;
  }[];

  return rows.map((d) => {
    const p = posts.get(d.post_id);
    const j = jobs.get(d.post_id);
    const ex = j ? rowToExtraction(j) : null;
    const results = j ? (JSON.parse(j.role_results as string) as RoleResult[]) : [];
    const role = ex?.roles[d.role_index];
    const parent = d.parent_id ? (db.prepare("SELECT id, subject, sent_at, replied_at, outcome FROM drafts WHERE id = ?").get(d.parent_id) ?? null) : null;
    const otherRoles = (d.kind === "followup" ? [] : (ex?.roles ?? []))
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
    const { parts: _parts, attachments, ...rest } = d;
    return {
      ...rest,
      attached: parseAttachments(attachments).map((a) => a.filename), // 039: frozen at approval
      tailored: d.kind === "email" ? resumeView(d.post_id, d.role_index) : null,
      warnings: JSON.parse(d.warnings) as string[],
      replies: replies.filter((r) => r.draft_id === d.id).map(({ draft_id: _d, ...r }) => r),
      parent,
      edited: d.edited === 1,
      post: p ? { ...withoutEmails(p), phones: JSON.parse(p.phones ?? "[]") as string[] } : null,
      job: j
        ? {
            title: role?.title ?? (j.title as string | null), company: role?.company ?? ex?.company ?? null,
            exp_min: role?.exp_min ?? null, exp_max: role?.exp_max ?? null, location: role?.location ?? null, work_mode: role?.work_mode ?? null,
            tech_stack: role?.tech_stack ?? [], score: results[d.role_index]?.score ?? (j.score as number | null),
            summary: ex?.summary ?? null, apply_url: role?.apply_url ?? ex?.apply_url ?? null, roles: ex?.roles.length ?? 1,
            nice_to_have: role?.nice_to_have ?? [],
            stale: (j.extract_version as number) < EXTRACT_VERSION, // 023: Regenerate re-reads the post first
          }
        : null,
      // 023: how the post asks to apply (null when it says nothing beyond an address / link)
      apply:
        ex && (ex.apply.instructions || ex.apply.subject_format || ex.apply.details_requested.length)
          ? {
              instructions: unmask(ex.apply.instructions, JSON.parse(p?.emails ?? "[]") as string[]),
              subject_format: ex.apply.subject_format,
              details_requested: ex.apply.details_requested,
            }
          : null,
      other_roles: otherRoles,
    };
  });
}

/** GET /api/drafts?status=drafted|approved|skipped|rejected|all, or (046) review|queue|done: the Ready segments. */
draftsRouter.get("/", (req, res) => {
  createDueFollowups(); // 016: follow-ups that came due since the last look (free, no LLM)
  const status = typeof req.query.status === "string" ? req.query.status : "drafted";
  // "replied" is not a status: sent emails with a real reply (014). "needs_details" (023): drafted with a [FILL IN];
  // "drafted" (To review) then lists only the ones without.
  const where =
    status === "replied" ? "WHERE status = 'sent' AND replied_at IS NOT NULL"
    : status === "needs_details" ? `WHERE ${NEEDS}`
    : status === "drafted" ? `WHERE status = 'drafted' AND NOT ${NEEDS}`
    : GROUPS[status] ? `WHERE ${inStatuses(GROUPS[status])}`
    : STATUSES.includes(status) ? "WHERE status = ?" : "";
  const order =
    status === "drafted" || status === "needs_details" || status === "review" ? "ORDER BY created_at ASC, id ASC"
    : status === "approved" || status === "queue" ? "ORDER BY approved_at ASC, id ASC"
    : status === "done" ? "ORDER BY COALESCE(sent_at, updated_at) DESC, id DESC"
    : status === "replied" ? "ORDER BY replied_at DESC, id DESC"
    : status === "sent" ? "ORDER BY sent_at DESC, id DESC"
    : "ORDER BY updated_at DESC, id DESC";
  const params = where.includes("?") ? [status] : [];
  const rows = db.prepare(`SELECT * FROM drafts ${where} ${order} LIMIT 200`).all(...params) as DraftRow[];
  const counts: Record<string, number> = Object.fromEntries(
    (db.prepare("SELECT status, COUNT(*) AS n FROM drafts GROUP BY status").all() as { status: string; n: number }[]).map((c) => [c.status, c.n]),
  );
  counts.replied = (db.prepare("SELECT COUNT(*) AS n FROM drafts WHERE status = 'sent' AND replied_at IS NOT NULL").get() as { n: number }).n;
  counts.needs_details = (db.prepare(`SELECT COUNT(*) AS n FROM drafts WHERE ${NEEDS}`).get() as { n: number }).n;
  counts.drafted = (counts.drafted ?? 0) - counts.needs_details;
  for (const [g, list] of Object.entries(GROUPS)) counts[g] = (db.prepare(`SELECT COUNT(*) AS n FROM drafts WHERE ${inStatuses(list)}`).get() as { n: number }).n;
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
    linking: tailoringOn() ? Number((db.prepare("SELECT COUNT(*) AS n FROM drafts WHERE status = 'drafted' AND kind = 'email' AND resume_mode = 'link'").get() as { n: number }).n) : 0,
    from,
    tailoring: tailoringOn(),
    resumes: email.settings?.resumes.map((r) => ({ name: r.name, link: r.link })) ?? [],
    settings: { state: email.state, reason: email.reason ?? null, warnings: email.warnings ?? [] },
  });
});

function fail(res: Response, err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  const status = err instanceof DraftError || err instanceof PrepareError ? err.status : err instanceof LlmBudgetError ? 429 : err instanceof LlmUnavailableError || err instanceof ClaudeRunError ? 502 : err instanceof ClaudeUnavailableError ? 503 : 400;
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
    await refreshForDraft(postId); // 023: re-read an older post first, so the draft follows its instructions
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

/** GET /api/drafts/:id/attachment?i=N — 039: a PDF frozen with an approved or sent email (049: a Japan email has three). */
draftsRouter.get("/:id/attachment", (req, res) => {
  const i = Number(req.query.i ?? 0);
  const file = Number.isInteger(i) && i >= 0 ? parseAttachments(getDraft(Number(req.params.id))?.attachments)[i] : undefined;
  if (!file) return void res.status(404).json({ ok: false, error: "No attachment" });
  res.type("application/pdf").setHeader("Content-Disposition", contentDisposition("inline", file.filename));
  res.sendFile(resumeFile(file.path), (err) => {
    if (err && !res.headersSent) res.status(404).json({ ok: false, error: "The file is missing" });
  });
});

/** POST /api/drafts/attach-all — 039: every email in To review that still links the resume gets a tailored PDF instead. */
draftsRouter.post("/attach-all", (_req, res) => {
  try {
    const rows = db.prepare("SELECT id FROM drafts WHERE status = 'drafted' AND kind = 'email' AND resume_mode = 'link'").all() as { id: number }[];
    for (const r of rows) {
      const d = attachInstead(r.id);
      enqueueDocs(d.post_id, d.role_index);
    }
    res.json({ ok: true, switched: rows.length });
  } catch (err) {
    fail(res, err);
  }
});

/** PUT /api/drafts/:id/outcome { outcome: interview|rejected|other|bounced|null } — your tag for a sent email (014). */
draftsRouter.put("/:id/outcome", (req, res) => {
  try {
    const raw = (req.body as { outcome?: unknown } | undefined)?.outcome;
    res.json({ ok: true, ...setOutcome(Number(req.params.id), raw === undefined || raw === "" ? null : raw) });
  } catch (err) {
    const status = (err as { status?: number }).status ?? 400;
    res.status(status).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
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
    const id = idOf(req.params.id);
    const d = getDraft(id);
    if (d?.kind === "email" && d.status === "drafted") await refreshForDraft(d.post_id); // 023: older post → re-read it first
    res.json({ ok: true, draft: one(await regenerateDraft(id, typeof hint === "string" ? hint : null)) });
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
