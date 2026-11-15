// A stored `jobs` row → Extraction. Pure (no DB import), so `npm run replay` can use it on a read-only connection.

import { ExtractionSchema, type Extraction, type Role } from "./extract-prompt.js";

/** jobs.extract_version written by this code. Rows below it were extracted before per-role support (010). */
export const EXTRACT_VERSION = 2;

export type JobRow = Record<string, unknown> & {
  other_titles: string;
  tech_stack: string;
  is_job_post: number;
  is_job_seeker: number;
  roles: string;
  extract_version: number;
};

/** Pre-010 rows (one flat role) go through the schema's flat-shape conversion. */
export function rowToExtraction(j: JobRow): Extraction {
  if (j.extract_version >= EXTRACT_VERSION) {
    return {
      is_job_post: !!j.is_job_post,
      is_job_seeker: !!j.is_job_seeker,
      company: (j.company as string) ?? null,
      apply_url: (j.apply_url as string) ?? null,
      summary: (j.summary as string) ?? null,
      roles: JSON.parse(j.roles) as Role[],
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
