// 032: one job from a job board or Google Jobs, normalized. Pure types (no DB), shared by fetchers and ingest.

/** Fetched by the server (032). */
export type BoardSource = "greenhouse" | "lever" | "ashby";
/** Read by the extension from pages you open (033). */
export type SiteSource = "naukri" | "indeed" | "wellfound" | "instahyre" | "tokyodev"; // 040: TokyoDev
/** 040: Japan Dev, read by the server from its sitemap and job pages. */
export type JobSource = BoardSource | "serpapi" | "japandev" | SiteSource;

export const SOURCE_NAMES: Record<JobSource, string> = {
  greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", serpapi: "Google Jobs",
  naukri: "Naukri", indeed: "Indeed", wellfound: "Wellfound", instahyre: "Instahyre",
  japandev: "Japan Dev", tokyodev: "TokyoDev",
};

export type SourceJob = {
  key: string; // stable per job: gh:<slug>:<id> · lv:<slug>:<id> · ab:<slug>:<hash> · sa:<hash> · jd:<slug>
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
  partial?: boolean; // 033: read from a search list (snippet only); the job's own page has the full description
};
