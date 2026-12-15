// 038 + 039: the Claude / resume.yaml status, and the tailored resume of one post + role.

import { Router, type Response } from "express";
import { claudeVersion } from "../skills/runner.js";
import { config } from "../config.js";
import { db } from "../db/index.js";
import { acceptResume, acceptResumeJa, claudeState, editResume, PrepareError, previewVariant, resumeJaView, resumeView, useBaseResume, useBaseResumeJa } from "../prepare/prepare.js";
import { attachInstead, DraftError, getDraft } from "../prepare/drafts.js";
import { chromePath } from "../prepare/resume/render.js";
import { checkResumeSource, tailoringOn } from "../prepare/resume/source.js";
import { enqueue, enqueueJa, isJapan, resumeFile, tailoredJaRows, tailoredRow } from "../prepare/resume/store.js";
import { contentDisposition } from "../lib/content-disposition.js";
import { checkResumeJa, resumeJaReady } from "../prepare/resume/ja-source.js";
import { JA_KINDS, JA_TITLES, renderJa, type JaKind } from "../prepare/resume/ja-render.js";

export const resumesRouter = Router();

function fail(res: Response, err: unknown) {
  const status = err instanceof PrepareError || err instanceof DraftError ? err.status : 400;
  res.status(status).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
}

resumesRouter.get("/status", async (_req, res) => {
  const { source, ...file } = checkResumeSource();
  const queue = Object.fromEntries(
    (db.prepare("SELECT state, COUNT(*) AS n FROM prepare_queue WHERE state != 'done' GROUP BY state").all() as { state: string; n: number }[]).map((r) => [r.state, r.n]),
  );
  const c = config.claude;
  res.json({
    ok: true,
    file,
    variants: source?.variants.map((v) => ({ id: v.id, name: v.name })) ?? [],
    claude: { enabled: c.enabled, model: c.model, ...(c.enabled ? await claudeVersion() : { found: false, version: null, error: null }), ...claudeState() },
    chrome: !!chromePath(),
    queue,
  });
});

/** The base resume of a variant, to check resume.yaml by eye. */
resumesRouter.get("/preview/:variant", async (req, res) => {
  try {
    const r = await previewVariant(req.params.variant);
    res.type("application/pdf").setHeader("Content-Disposition", `inline; filename="preview-${req.params.variant.replace(/[^\w-]/g, "")}.pdf"`);
    res.send(r.pdf);
  } catch (err) {
    fail(res, err);
  }
});

/** 048: the Japanese 履歴書 / 職務経歴書 source file. (Before /:post/:role, which would match these paths too.) */
resumesRouter.get("/ja/status", (_req, res) => {
  const { source, ...file } = checkResumeJa();
  res.json({ ok: true, file, ready: resumeJaReady({ source, ...file }), chrome: !!chromePath() });
});

/** The base 履歴書 or 職務経歴書 as it prints today, to check resume_ja.yaml by eye. */
resumesRouter.get("/ja/preview/:kind", async (req, res) => {
  try {
    const kind = req.params.kind as JaKind;
    if (!JA_KINDS.includes(kind)) throw new PrepareError(404, "Use rirekisho or shokumu");
    const { source, reason } = checkResumeJa();
    if (!source) throw new PrepareError(409, `profile/resume_ja.yaml isn't usable: ${reason ?? "missing"}`);
    const r = await renderJa(kind, source);
    res.type("application/pdf").setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(`${JA_TITLES[kind]}.pdf`)}`);
    res.setHeader("X-Pages", String(r.pages));
    res.send(r.pdf);
  } catch (err) {
    fail(res, err);
  }
});

const target = (req: { params: Record<string, string | string[]> }) => {
  const post = Number(req.params.post);
  const role = Number(req.params.role);
  if (!Number.isInteger(post) || !Number.isInteger(role) || role < 0 || !db.prepare("SELECT 1 FROM posts WHERE id = ?").get(post)) {
    throw new PrepareError(404, "Post not found");
  }
  return { post, role };
};
const view = (res: Response, post: number, role: number) => res.json({ ok: true, tailoring: tailoringOn(), ...resumeView(post, role) });
const needsTailoring = () => {
  if (!tailoringOn()) throw new PrepareError(409, "Check profile/resume.yaml first and set `checked: true` (Setup page).");
};
/** An email in To review for this role that still links the resume switches to attaching it. */
const switchDraft = (post: number, role: number) => {
  const d = db.prepare("SELECT id FROM drafts WHERE post_id = ? AND role_index = ? AND kind = 'email' AND status = 'drafted'").get(post, role) as { id: number } | undefined;
  if (d && getDraft(d.id)!.resume_mode === "link") attachInstead(d.id);
};

// ---------- 049: the Japanese 履歴書 + 職務経歴書 of one Japan job (registered before /:post/:role) ----------

const jaView = (res: Response, post: number, role: number) => res.json({ ok: true, tailoring: tailoringOn(), ...resumeJaView(post, role) });
const needsJa = (post: number) => {
  needsTailoring();
  if (!isJapan(post)) throw new PrepareError(400, "The Japanese documents are for Japan jobs only.");
  if (!resumeJaReady()) throw new PrepareError(409, "Finish profile/resume_ja.yaml and set `checked: true` first (Settings → Profile → Japanese resume).");
};

resumesRouter.get("/:post/:role/ja", (req, res) => {
  try {
    const { post, role } = target(req);
    jaView(res, post, role);
  } catch (err) {
    fail(res, err);
  }
});

resumesRouter.get("/:post/:role/ja/:kind/pdf", (req, res) => {
  try {
    const { post, role } = target(req);
    const kind = req.params.kind as JaKind;
    if (!JA_KINDS.includes(kind)) throw new PrepareError(404, "Use rirekisho or shokumu");
    const r = tailoredJaRows(post, role)?.[kind];
    if (!r) throw new PrepareError(404, "No Japanese documents yet");
    res.type("application/pdf").setHeader("Content-Disposition", contentDisposition(req.query.download ? "attachment" : "inline", r.pdf_path.split(/[\\/]/).pop()!));
    res.sendFile(resumeFile(r.pdf_path), (err) => {
      if (err && !res.headersSent) res.status(404).json({ ok: false, error: "The file is missing" });
    });
  } catch (err) {
    fail(res, err);
  }
});

/** POST …/ja/tailor { note? } — (re)make both Japanese documents: 1 Claude run. */
resumesRouter.post("/:post/:role/ja/tailor", (req, res) => {
  try {
    const { post, role } = target(req);
    needsJa(post);
    const note = (req.body as { note?: unknown } | undefined)?.note;
    enqueueJa(post, role, typeof note === "string" && note.trim() ? note.trim().slice(0, 300) : null);
    jaView(res, post, role);
  } catch (err) {
    fail(res, err);
  }
});

resumesRouter.post("/:post/:role/ja/base", async (req, res) => {
  try {
    const { post, role } = target(req);
    needsJa(post);
    await useBaseResumeJa(post, role);
    jaView(res, post, role);
  } catch (err) {
    fail(res, err);
  }
});

resumesRouter.post("/:post/:role/ja/accept", (req, res) => {
  try {
    const { post, role } = target(req);
    acceptResumeJa(post, role);
    jaView(res, post, role);
  } catch (err) {
    fail(res, err);
  }
});

resumesRouter.get("/:post/:role", (req, res) => {
  try {
    const { post, role } = target(req);
    view(res, post, role);
  } catch (err) {
    fail(res, err);
  }
});

resumesRouter.get("/:post/:role/pdf", (req, res) => {
  try {
    const { post, role } = target(req);
    const r = tailoredRow(post, role);
    if (!r) throw new PrepareError(404, "No resume yet");
    const name = r.pdf_path.split(/[\\/]/).pop();
    res.type("application/pdf").setHeader("Content-Disposition", contentDisposition(req.query.download ? "attachment" : "inline", name!));
    res.sendFile(resumeFile(r.pdf_path), (err) => {
      if (err && !res.headersSent) res.status(404).json({ ok: false, error: "The file is missing" });
    });
  } catch (err) {
    fail(res, err);
  }
});

/** POST …/tailor { note? } — queue (or redo) the tailored resume: 1 Claude run, or 1 LLM call. */
resumesRouter.post("/:post/:role/tailor", (req, res) => {
  try {
    needsTailoring();
    const { post, role } = target(req);
    const note = (req.body as { note?: unknown } | undefined)?.note;
    switchDraft(post, role);
    enqueue(post, role, typeof note === "string" && note.trim() ? note.trim().slice(0, 300) : null);
    view(res, post, role);
  } catch (err) {
    fail(res, err);
  }
});

resumesRouter.post("/:post/:role/base", async (req, res) => {
  try {
    needsTailoring();
    const { post, role } = target(req);
    switchDraft(post, role);
    await useBaseResume(post, role);
    view(res, post, role);
  } catch (err) {
    fail(res, err);
  }
});

resumesRouter.post("/:post/:role/accept", (req, res) => {
  try {
    const { post, role } = target(req);
    acceptResume(post, role);
    view(res, post, role);
  } catch (err) {
    fail(res, err);
  }
});

/** PUT … { summary, sections } — your own edit; re-printed without any model call. */
resumesRouter.put("/:post/:role", async (req, res) => {
  try {
    needsTailoring();
    const { post, role } = target(req);
    const b = (req.body ?? {}) as { summary?: unknown; sections?: unknown };
    await editResume(post, role, { summary: b.summary, sections: b.sections, changes: ["Edited by you."] });
    view(res, post, role);
  } catch (err) {
    fail(res, err);
  }
});
