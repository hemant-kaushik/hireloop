// Stage 2: one LLM call per post → structured job fields.
// Privacy: only the post text is sent, with emails and phone numbers masked. No author, no profile.
// 030: the answer depends only on the post text, so with more than one profile it's cached in data/shared.db and
// a post captured for both people costs one call. (With one profile nothing is cached: behaviour as before.)

import { sharedDb } from "../db/index.js";
import { sha256 } from "../lib/text.js";
import { generateJSON, type GenerateResult } from "../llm/gateway.js";
import { listProfileIds } from "../profiles/index.js";
import { buildExtractPrompt, ExtractionSchema, sanitizeExtraction, SYSTEM_PROMPT, type Extraction } from "./extract-prompt.js";
import { EXTRACT_VERSION } from "./job-row.js";

export * from "./extract-prompt.js";

type Raw = GenerateResult<Extraction>;
const inFlight = new Map<string, Promise<Raw>>(); // two profiles processing the same post at once share one call

function cached(key: string): Raw | null {
  const row = sharedDb().prepare("SELECT data, provider, model FROM extract_cache WHERE key = ?").get(key) as
    | { data: string; provider: string; model: string }
    | undefined;
  if (!row) return null;
  const parsed = ExtractionSchema.safeParse(JSON.parse(row.data));
  return parsed.success ? { data: parsed.data, provider: row.provider, model: row.model } : null;
}

/** `fresh`: skip the cache (the Re-extract button) and store the new answer. */
export async function extractJob(post: { id: number; text: string }, opts: { fresh?: boolean } = {}) {
  const prompt = buildExtractPrompt(post.text);
  const call = () => generateJSON({ task: "extract", system: SYSTEM_PROMPT, prompt, schema: ExtractionSchema, postId: post.id });
  if (listProfileIds().length < 2) {
    const res = await call();
    return { ...res, cached: false, data: sanitizeExtraction(res.data, post.text) };
  }

  const key = sha256(`v${EXTRACT_VERSION}\n${SYSTEM_PROMPT}\n${prompt}`);
  const hit = opts.fresh ? null : cached(key);
  if (hit) return { ...hit, cached: true, data: sanitizeExtraction(hit.data, post.text) };

  let p = inFlight.get(key);
  const joined = !!p && !opts.fresh;
  if (!p || opts.fresh) {
    p = call().then((res) => {
      sharedDb()
        .prepare(
          `INSERT INTO extract_cache (key, data, provider, model, created_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET data = excluded.data, provider = excluded.provider, model = excluded.model, created_at = excluded.created_at`,
        )
        .run(key, JSON.stringify(res.data), res.provider, res.model, Date.now());
      return res;
    });
    inFlight.set(key, p);
    void p.finally(() => inFlight.get(key) === p && inFlight.delete(key)).catch(() => {});
  }
  const res = await p;
  return { ...res, cached: joined, data: sanitizeExtraction(res.data, post.text) };
}
