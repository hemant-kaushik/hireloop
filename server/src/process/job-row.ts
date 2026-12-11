// A stored `jobs` row → Extraction. Pure (no DB import), so `npm run replay` can use it on a read-only connection.

import { ExtractionSchema, NO_APPLY_INFO, type ApplyInfo, type Extraction, type Role } from "./extract-prompt.js";

/** jobs.extract_version written by this code: 2 = per-role (010), 3 = + nice_to_have and apply info (023). */
export const EXTRACT_VERSION = 3;
/** Rows below this were extracted before per-role support (010); "Re-extract older posts" re-runs them. */
export const PER_ROLE_VERSION = 2;

export type JobRow = Record<string, unknown> & {
  other_titles: string;
  tech_stack: string;
  is_job_post: number;
  is_job_seeker: number;
  roles: string;
  extract_version: number;
  apply_info?: string | null; // 023
};

function applyInfo(j: JobRow): ApplyInfo {
  if (!j.apply_info) return NO_APPLY_INFO;
  try {
    return { ...NO_APPLY_INFO, ...(JSON.parse(j.apply_info) as Partial<ApplyInfo>) };
  } catch {
    return NO_APPLY_INFO;
  }
}

/** Pre-010 rows (one flat role) go through the schema's flat-shape conversion. */
export function rowToExtraction(j: JobRow): Extraction {
  if (j.extract_version >= PER_ROLE_VERSION) {
    return {
      is_job_post: !!j.is_job_post,
      is_job_seeker: !!j.is_job_seeker,
      company: (j.company as string) ?? null,
      apply_url: (j.apply_url as string) ?? null,
      summary: (j.summary as string) ?? null,
      apply: applyInfo(j),
      roles: (JSON.parse(j.roles) as Role[]).map((r) => ({ ...r, nice_to_have: r.nice_to_have ?? [] })), // v2 rows have none
    };
  }
  return ExtractionSchema.parse({
    ...j,
    is_job_post: !!j.is_job_post,
    is_job_seeker: !!j.is_job_seeker,
    other_titles: JSON.parse(j.other_titles),
    tech_stack: JSON.parse(j.tech_stack),
    roles: [],
  });
}
