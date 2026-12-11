import { Router } from "express";
import { checkReplies, checkRunning, lastCheck } from "../send/replies/check.js";

export const repliesRouter = Router();

/** GET /api/replies/status — the last "Check now" result. */
repliesRouter.get("/status", (_req, res) => {
  res.json({ ok: true, running: checkRunning(), last: lastCheck() });
});

/** POST /api/replies/check — read Gmail (read-only) for replies to sent emails. Only when the owner clicks. */
repliesRouter.post("/check", async (_req, res) => {
  try {
    res.json({ ok: true, result: await checkReplies() });
  } catch (err) {
    const status = (err as { status?: number }).status ?? (/isn't set up/.test(String(err)) ? 400 : 502);
    res.status(status).json({ ok: false, error: err instanceof Error ? err.message : String(err), last: lastCheck() });
  }
});
