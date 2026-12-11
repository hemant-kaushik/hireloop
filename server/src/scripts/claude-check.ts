// npm run claude:check -w server            → is the `claude` command there? (free)
// npm run claude:check -w server -- --call  → one tiny real run (uses your Claude plan)

import { z } from "zod";
import { claudeVersion, runClaude } from "../skills/runner.js";
import { config } from "../config.js";
import { chromePath } from "../prepare/resume/render.js";
import { checkResumeSource } from "../prepare/resume/source.js";

const c = config.claude;
const v = await claudeVersion();
console.log(`claude command : ${c.bin}`);
console.log(`installed      : ${v.found ? `yes (${v.version})` : `NO — ${v.error}`}`);
console.log(`enabled        : ${c.enabled} · model ${c.model} · ${c.concurrency} at a time · ${c.dailyRuns} runs a day`);
console.log(`PDF printer    : ${chromePath() ?? "NO Chrome / Chromium found (set CHROME_PATH)"}`);
const r = checkResumeSource();
console.log(`resume.yaml    : ${r.state}${r.state === "ok" ? (r.checked ? ", checked: attach mode ON" : ", not checked yet: attach mode OFF") : ` — ${r.reason}`}`);

if (process.argv.includes("--call")) {
  if (!v.found) process.exit(1);
  try {
    const out = await runClaude({ system: "Reply with ONE JSON object only.", prompt: 'Reply with exactly {"ok":true}', schema: z.object({ ok: z.boolean() }) });
    console.log(`test run       : OK (${out.model})`);
  } catch (err) {
    console.log(`test run       : FAILED — ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
process.exit(0);
