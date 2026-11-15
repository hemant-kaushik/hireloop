import { Router } from "express";
import { pauseSending, resumeSending, sendStatus, sendTestEmail, tick } from "../send/sender.js";

export const sendRouter = Router();

/** GET /api/send/status — Gmail setup, pause, dry run, window, today's count vs cap, queue, and why nothing is sending. */
sendRouter.get("/status", (_req, res) => {
  res.json({ ok: true, ...sendStatus() });
});

sendRouter.post("/pause", (_req, res) => {
  pauseSending(null, "owner");
  res.json({ ok: true, ...sendStatus() });
});

/** Resume, then try the queue right away (still respects window, cap and gap). */
sendRouter.post("/resume", async (_req, res) => {
  resumeSending();
  await tick().catch(() => null);
  res.json({ ok: true, ...sendStatus() });
});

/** POST /api/send/test — one email to yourself to check GMAIL_USER / GMAIL_APP_PASSWORD. */
sendRouter.post("/test", async (_req, res) => {
  try {
    res.json({ ok: true, ...(await sendTestEmail()) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});
