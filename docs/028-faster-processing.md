# 028 — Faster processing: real rate limits + both providers at once

## Goal
A Process run of ~300 posts took 30+ minutes. Make it as fast as the free tiers allow.

## Owner request (2026-11-26)
"The processing of posts is very slow, 30 mins or more for 250 posts. Is there any way to speed it up?" Then: set the limits from the real free-tier numbers (1) and use both providers at once (2), on branch `HL-12`.

## Why it was slow (measured from `llm_calls`, last 24 h)
- Calls take ~2.6 s, but the median gap between calls was **5.0 s** = `GEMINI_RPM=12` pacing. Posts ran strictly one by one.
- Gemini answered "503 high demand" 25 times. Each time Gemini cooled down 30 s and the post went to Groq, which was paced at `GROQ_RPM=1` → **60 s per call** (45 Groq calls ≈ 45 min).
- Groq was only a fallback, so the two quotas never added up.

## Real limits (owner's dashboards, free tier)
| Provider / model | RPM | TPM | RPD / TPD |
|---|---|---|---|
| Gemini `gemini-3.5-flash-lite` | 15 | 250K | 500 requests/day |
| Groq `openai/gpt-oss-120b` | 30 | **8K** | 1K requests, **200K tokens/day** |

One extract call ≈ 4.6K chars of prompt (median, measured) ≈ 1.2K tokens, plus the reply and gpt-oss reasoning ≈ 2–2.5K tokens. Groq's 8K TPM therefore allows ~3 calls/min and its 200K TPD ~80 calls/day; its 30 RPM doesn't matter.

**Ceiling:** ~14 (Gemini) + ~3 (Groq) ≈ **17 LLM calls/min**, and ~580 LLM calls/day. Pre-filtered posts cost nothing, so a 300-post run (about 2/3 reach the LLM) takes **~12 min** instead of 30–60. Going beyond needs fewer calls per post (several posts per call) or more models/quotas; out of scope here.

## Scope
**In**
1. **Limits** (owner's `server/.env`, gitignored): `GEMINI_RPM=14`, `GROQ_RPM=3`, new per-provider daily caps `GEMINI_RPD=500`, `GROQ_RPD=80`, `LLM_DAILY_BUDGET=580`, new `LLM_CONCURRENCY=4`. `.env.example` documents the new keys.
2. **Both providers at once**
   - The gateway picks, per call, the usable provider (not cooling down, under its daily cap) whose next rate-limit slot comes **soonest**; config order breaks ties. Gemini still takes most calls (its slot comes every ~4.3 s), Groq takes a call whenever its slot is free. On failure the next provider is tried, as before.
   - Per-provider daily cap (`*_RPD`, optional): counted from today's `llm_calls` rows for that provider (failed calls too, to be safe). A provider at its cap is skipped; if every provider is at its cap the run stops with `LlmBudgetError`.
   - A Process run works on `LLM_CONCURRENCY` posts at once (default 4), and the drafting step too. The rate limiter still spaces calls per provider, so concurrency only fills both providers' slots and hides call latency; it never exceeds a limit.
   - The daily budget is checked after waiting for the rate-limit slot, so concurrent posts don't all pass the check at once.

**Out**
- Token-per-minute limiter (Groq's 8K TPM is covered by `GROQ_RPM=3` and its Retry-After on a 429).
- Batching several posts into one LLM call; extra models as extra providers.
- The daily caps count from local midnight; Google resets at midnight Pacific. A 429 from the provider is still handled as before.

## Design
- `config.ts`: `llm.concurrency`, `gemini.rpd`, `groq.rpd`, `ollama.rpd` (0 = no cap).
- `providers.ts`: `Provider.rpd?: number`.
- `gateway.ts`: `pickOrder(providers)` → usable providers sorted by `max(now, nextSlot)`; per-provider count today; `LlmBudgetError` takes an optional message.
- `process.ts`: `runPool(ids, n, fn)` — n workers pull ids from a shared queue; a budget stop stops them all.

## Files touched
- `server/src/config.ts`, `server/src/llm/providers.ts`, `server/src/llm/gateway.ts`, `server/src/pipeline/process.ts`
- `server/test/gateway.test.ts`, `server/test/pipeline.test.ts`
- `server/.env.example`, owner's `server/.env`, `README.md`, `PLAN.md`, this doc.

## How to test
- `npm test -w server`: gateway spreads calls over two providers by next slot, skips a provider at its daily cap, stops when all are capped; a run processes posts concurrently and still counts them right.
- By hand: Process ~300 posts; `llm_calls` should show both providers interleaved, gaps ≈ 4.3 s for Gemini and ≈ 20 s for Groq.

## Status
✅ Built (2026-11-26), on branch `HL-12` (with 027, uncommitted).
- `config.ts`: `LLM_CONCURRENCY` (default 4, max 16), `GEMINI_RPD` / `GROQ_RPD` (default 0 = no cap).
- `gateway.ts`: `pickOrder()` sorts usable providers by next free slot (config order on ties) and drops those at their daily cap; it is re-run after waiting out a cooldown. All capped → `LlmBudgetError` naming each cap. The overall budget is re-checked after the rate-limit wait; a provider that hit its cap during the wait is skipped.
- `process.ts`: `runPool()`; both the post loop and the drafting step use it. A budget stop stops every worker; in-flight posts finish.
- Owner's `server/.env`: `GEMINI_RPM=14`, `GROQ_RPM=3`, `GEMINI_RPD=500`, `GROQ_RPD=80`, `LLM_CONCURRENCY=4`, `LLM_DAILY_BUDGET=580` (keys untouched). Dev server restarted; `/api/health` shows budget 580.
- Tests: `npm test -w server` → 162/162 pass (new: both providers used under concurrency, daily cap skip + all-capped stop, `runPool` concurrency and stop). `npm run typecheck` clean.
- Not yet measured on a live run. Expected ~17 LLM calls/min (was ~12 at best, ~1 during Gemini 503s).

**Open questions**
- If Groq returns 429s at `GROQ_RPM=3` (long posts use more tokens), drop it to 2.
- Beyond ~17/min needs either a paid Gemini tier or batching several posts per call (fewer calls, but one bad reply fails the batch).
