import { Router } from "express";
import { legacyCount, reapplyRules, runState, startProcessing } from "../pipeline/process.js";

export const processRouter = Router();

/**
 * POST /api/process { limit?, reextract_legacy? } — starts processing `new` + `error` posts in the background.
 * reextract_legacy: also re-runs posts extracted before per-role support (010).
 * Every run ends by drafting emails for matched posts without one (012); drafts_only: just that step.
 */
processRouter.post("/", (req, res) => {
  if (runState().running) {
    res.status(409).json({ ok: false, error: "A run is already in progress", state: runState() });
    return;
  }
  const body = (req.body ?? {}) as { limit?: unknown; reextract_legacy?: unknown; drafts_only?: unknown };
  const limit = Math.min(Math.max(Number(body.limit) || 500, 1), 2000);
  try {
    res.status(202).json({ ok: true, state: startProcessing(limit, { reextractLegacy: body.reextract_legacy === true, draftsOnly: body.drafts_only === true }) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

/** POST /api/process/reapply — re-runs pre-filter + rules on processed posts, no LLM calls. */
processRouter.post("/reapply", (_req, res) => {
  if (runState().running) {
    res.status(409).json({ ok: false, error: "Wait for the current run to finish" });
    return;
  }
  try {
    res.json({ ok: true, ...reapplyRules() });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

processRouter.get("/status", (_req, res) => {
  res.json({ ok: true, state: runState(), legacy: legacyCount() });
});
