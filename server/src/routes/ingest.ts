// POST /api/ingest — the extension delivers captured posts (and job-site jobs) here. The logic is in capture/ingest.ts.

import { Router } from "express";
import { type IncomingPost, ingestPosts, ingestSiteJobs, MAX_BATCH } from "../capture/ingest.js";

export const ingestRouter = Router();

ingestRouter.post("/jobs", (req, res) => {
  const jobs = (req.body as { jobs?: unknown })?.jobs;
  if (!Array.isArray(jobs)) return void res.status(400).json({ ok: false, error: "Body must be { jobs: [...] }" });
  if (jobs.length > MAX_BATCH) return void res.status(413).json({ ok: false, error: `At most ${MAX_BATCH} jobs per request` });
  const r = ingestSiteJobs(jobs);
  if (r.inserted || r.updated || r.invalid) {
    console.log(`[ingest:jobs] ${r.received} received · ${r.inserted} new · ${r.updated} fuller text · ${r.duplicates} also seen · ${r.seen} seen · ${r.invalid} invalid`);
  }
  res.json({ ok: true, ...r });
});

ingestRouter.post("/", (req, res) => {
  const posts = (req.body as { posts?: unknown })?.posts;
  if (!Array.isArray(posts)) {
    res.status(400).json({ ok: false, error: "Body must be { posts: [...] }" });
    return;
  }
  if (posts.length > MAX_BATCH) {
    res.status(413).json({ ok: false, error: `At most ${MAX_BATCH} posts per request` });
    return;
  }
  const r = ingestPosts(posts as IncomingPost[]);
  if (r.inserted || r.updated || r.duplicates || r.invalid) {
    console.log(`[ingest] ${r.received} received · ${r.inserted} new · ${r.updated} updated · ${r.duplicates} dup · ${r.seen} seen · ${r.invalid} invalid`);
  }
  res.json({ ok: true, ...r });
});
