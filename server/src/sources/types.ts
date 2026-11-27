// 032: one job from a job board or Google Jobs, normalized. Pure types (no DB), shared by fetchers and ingest.

export type JobSource = "greenhouse" | "lever" | "ashby" | "serpapi";

export const SOURCE_NAMES: Record<JobSource, string> = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", serpapi: "Google Jobs" };

export type SourceJob = {
  key: string; // stable per job: gh:<slug>:<id> · lv:<slug>:<id> · ab:<slug>:<hash> · sa:<hash>
  source: JobSource;
  board: string; // board slug, or the search query for Google Jobs
  company: string;
  title: string;
  location: string | null;
  url: string | null; // the posting
  applyUrl: string | null;
  publishedAt: number | null; // epoch ms
  postedLabel: string | null; // "3d" (Google Jobs gives "3 days ago" instead of a date)
  text: string; // header lines, a blank line, then the description as plain text
};
