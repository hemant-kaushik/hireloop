# 011 — Remove the OpenAI provider

## Goal
The owner doesn't want the paid OpenAI fallback (added in 009; the account never had credits). Gemini → Groq (both free tiers) stay, with Ollama as the optional local fallback.

## Scope
**In**
- `server/src/llm/providers.ts`: delete the `openai` provider and its entry in `ALL_PROVIDERS`.
- `server/src/config.ts`: drop the `openai` config block; default `LLM_ORDER` = `gemini,groq,ollama`.
- `server/src/scripts/llm-check.ts`: drop the OpenAI model filter and the "OpenAI is paid" note.
- `server/.env.example`, `README.md`, `PLAN.md` (tech stack row, Phase 2 text): remove OpenAI.
- Owner's `server/.env` (gitignored): remove `OPENAI_API_KEY`, `OPENAI_MODEL`, `OPENAI_RPM`, and `openai` from `LLM_ORDER`. The other keys stay untouched.

**Kept**
- The `no_credits` error kind (from 009): any provider can report an exhausted quota, so the 1-hour pause stays.
- Old `llm_calls` rows with `provider = 'openai'` (history; replay still shows them under "last 7 days" until they age out).
- `docs/009-…` stays as the historical record.
- An `openai` name left in someone's `LLM_ORDER` is ignored (unknown provider names are already skipped).

## How to test
`npm test`, `npm run typecheck`; `npm run llm:check -w server` lists only Gemini and Groq; the Setup page's LLM section shows only those two.

## Status
**Done.** Built as scoped.
- `npm test` 75/75, `npm run typecheck` pass. `npm run llm:check -w server` (free, no prompts): Gemini ✓ `gemini-3.5-flash-lite`, Groq ✓ `openai/gpt-oss-120b`, nothing else listed.
- Owner's `server/.env`: 4 OpenAI lines removed, `LLM_ORDER=gemini,groq`, Gemini/Groq keys untouched, file still `chmod 600`. The only "openai" text left is the Groq model name `openai/gpt-oss-120b` (an open-weights model hosted by Groq, not the OpenAI API).
- **Owner action:** revoke the old OpenAI key at platform.openai.com → API keys. It was printed in a local tool output during this change (a redaction filter didn't match); it wasn't sent anywhere else, but it's no longer needed.
