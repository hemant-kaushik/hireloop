// Stage 2 (045): the screen-jobs skill on Gemini → Groq, up to SCREEN_BATCH_SIZE posts per call.
// Privacy as before: only the post texts are sent, emails and phone numbers masked. No author, no profile.
// Each post's answer is checked on its own; a post missing from the reply, or with an invalid answer, is asked
// again alone once.

import { generateJSON, LlmBudgetError, LlmUnavailableError } from "../llm/gateway.js";
import { buildScreenPrompt, ExtractionSchema, sanitizeExtraction, ScreenBatchSchema, SYSTEM_PROMPT, type Extraction } from "./extract-prompt.js";

export type ScreenInput = { id: number; text: string };
export type ScreenResult =
  | { ok: true; data: Extraction; provider: string; model: string }
  | { ok: false; error: string; unavailable: boolean; cause?: Error };

const idOf = (v: unknown): string | null => {
  const id = v && typeof v === "object" ? (v as { id?: unknown }).id : null;
  return typeof id === "string" || typeof id === "number" ? `P${String(id).replace(/^P/i, "")}` : null;
};

/** One call for all `posts`. Throws LlmBudgetError (the run stops; the posts stay as they were). */
export async function screenPosts(posts: ScreenInput[]): Promise<Map<number, ScreenResult>> {
  const out = new Map<number, ScreenResult>();
  if (!posts.length) return out;
  let res;
  try {
    res = await generateJSON({ task: "extract", system: SYSTEM_PROMPT, prompt: buildScreenPrompt(posts.map((p) => p.text)), schema: ScreenBatchSchema, postId: posts[0].id });
  } catch (err) {
    if (err instanceof LlmBudgetError) throw err;
    const error = err instanceof Error ? err.message : String(err);
    for (const p of posts) out.set(p.id, { ok: false, error, unavailable: err instanceof LlmUnavailableError, cause: err instanceof Error ? err : undefined });
    return out;
  }

  const byRef = new Map<string, unknown>();
  res.data.posts.forEach((item, i) => {
    const ref = idOf(item) ?? `P${i + 1}`; // an entry without an id counts by its place
    if (!byRef.has(ref)) byRef.set(ref, item);
  });
  const retry: ScreenInput[] = [];
  posts.forEach((p, i) => {
    const item = byRef.get(`P${i + 1}`);
    const parsed = item === undefined ? null : ExtractionSchema.safeParse(item);
    if (parsed?.success) {
      out.set(p.id, { ok: true, data: sanitizeExtraction(parsed.data, p.text), provider: res.provider, model: res.model });
    } else if (posts.length > 1) {
      retry.push(p);
    } else {
      const why = parsed ? parsed.error.issues.slice(0, 3).map((x) => `${x.path.join(".") || "(root)"}: ${x.message}`).join("; ") : "no answer for the post";
      out.set(p.id, { ok: false, error: `${res.provider}: invalid output (${why})`, unavailable: false });
    }
  });
  for (const p of retry) {
    const one = await screenPosts([p]);
    out.set(p.id, one.get(p.id)!);
  }
  return out;
}

/** Splits `items` into batches of `size`. */
export const batches = <T>(items: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / Math.max(1, size)) }, (_, i) => items.slice(i * size, (i + 1) * size));
