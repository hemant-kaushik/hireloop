import { Router } from "express";
import { buildStats } from "../stats.js";

export const statsRouter = Router();

/** GET /api/stats?days=7|30|90|0 (0 = all time; default 30). Read-only, computed from the local DB. */
statsRouter.get("/", (req, res) => {
  const raw = Number(req.query.days ?? 30);
  const days = [0, 7, 30, 90].includes(raw) ? raw : 30;
  res.json({ ok: true, ...buildStats(days) });
});
