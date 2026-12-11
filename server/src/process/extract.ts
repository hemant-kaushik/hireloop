// Stage 2 for a single post (Re-extract, re-read for a draft, tests): a screening batch of one (045).
// Privacy: only the post text is sent, with emails and phone numbers masked. No author, no profile.

import { LlmUnavailableError } from "../llm/gateway.js";
import { screenPosts } from "./screen.js";

export * from "./extract-prompt.js";

export async function extractJob(post: { id: number; text: string }) {
  const r = (await screenPosts([post])).get(post.id)!;
  if (!r.ok) throw r.cause ?? (r.unavailable ? new LlmUnavailableError([r.error]) : new Error(r.error));
  return { data: r.data, provider: r.provider, model: r.model };
}
