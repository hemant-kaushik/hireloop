// Test sandbox: a throwaway DB and a DUMMY profile folder, set up before any app module is imported.
// Import this first, then import app modules dynamically (await import(...)).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export const sandbox = mkdtempSync(path.join(tmpdir(), "hireloop-test-"));
export const profileDir = path.join(sandbox, "profile");
mkdirSync(profileDir);

process.env.DB_PATH = path.join(sandbox, "test.db");
process.env.PROFILE_DIR = profileDir;
process.env.LLM_DAILY_BUDGET = "1000";

export const DUMMY_PROFILE = `# Test Candidate

## Summary
Full stack developer with two years of experience building Node.js and React applications with PostgreSQL and MongoDB, plus some LLM integration work. Looking for full stack or backend roles in Noida or remote.

## Skills
- Languages: JavaScript, TypeScript, Python
- Backend: Node.js, Express.js, REST APIs, Redis
- Frontend: React.js, Next.js, Tailwind CSS
- Databases: PostgreSQL, MongoDB

## Experience
- Software Engineer at Example Co (2024 – Present)
`;

export const DUMMY_PREFS = {
  roles: ["full stack", "backend", "node", "mern", "software engineer"],
  my_experience_years: 2,
  accept_exp_range: [1, 4] as [number, number],
  min_score: 0,
  locations: ["noida", "gurgaon", "bangalore", "remote"],
  must_have_any: ["node", "react", "python"],
  avoid: ["unpaid", "sales"],
  block_authors: ["Ocean IT"],
  disable_rules: [] as string[],
  max_post_age_days: null as number | null,
};

export function writeProfile(prefs: Record<string, unknown> = DUMMY_PREFS): void {
  writeFileSync(path.join(profileDir, "profile.md"), DUMMY_PROFILE);
  writeFileSync(path.join(profileDir, "preferences.yaml"), JSON.stringify(prefs)); // JSON is valid YAML
  writeFileSync(path.join(profileDir, "resume.pdf"), "%PDF-1.4\n%%EOF\n");
}

export function cleanup(): void {
  rmSync(sandbox, { recursive: true, force: true });
}

type Runner = { startProcessing: (limit?: number, opts?: { draftsOnly?: boolean }) => unknown; runState: () => { running: boolean } };
const waitRun = async (m: Runner) => {
  for (let i = 0; i < 300 && m.runState().running; i++) await new Promise((r) => setTimeout(r, 10));
};

/** 025: drafting needs your Accept. Process, accept every undecided matched / phone / contract post, then draft them. */
export async function processAcceptDraft(m: Runner, db: { exec: (sql: string) => void }, limit = 500): Promise<void> {
  m.startProcessing(limit);
  await waitRun(m);
  db.exec("UPDATE posts SET decision = 'accepted' WHERE status IN ('matched', 'phone', 'contract') AND decision IS NULL");
  m.startProcessing(limit, { draftsOnly: true });
  await waitRun(m);
}

// ---------- 045: fake models ----------

type FakeCall = (input: { system: string; prompt: string }) => Promise<string>;
type FakeProvider = { call: FakeCall };

/**
 * A screening call holds up to SCREEN_BATCH_SIZE posts. Each test's fake answers one post at a time, so the batch
 * is split back into single-post prompts (`POST:\n"""…"""`, like before 045) and the answers are put together.
 * A post whose fake throws is left out (the app then asks for it alone); if every post throws, the call fails.
 */
export async function answerScreenBatch(call: FakeCall, input: { system: string; prompt: string }): Promise<string> {
  const parts = input.prompt.replace(/\n\nReturn \{"posts"[\s\S]*$/, "").split(/^=== POST (P\d+) ===\n/m);
  const posts: { id: string; body: string }[] = [];
  for (let i = 1; i < parts.length; i += 2) posts.push({ id: parts[i], body: parts[i + 1].trimEnd() });
  const answers: unknown[] = [];
  const errors: unknown[] = [];
  for (const p of posts) {
    try {
      const text = await call({ system: input.system, prompt: `POST:\n${p.body}` });
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        if (posts.length === 1) return text; // an invalid reply stays invalid
        throw new Error("fake: not JSON");
      }
      answers.push(parsed && typeof parsed === "object" && !Array.isArray(parsed) ? { id: p.id, ...parsed } : parsed);
    } catch (err) {
      errors.push(err);
    }
  }
  if (!answers.length && errors.length) throw errors[0];
  return JSON.stringify({ posts: answers });
}

/**
 * Uses one fake for everything: screening batches through the LLM gateway, and drafts / notes through the Claude
 * hook (unless `claude: false`, e.g. when a test runs the stand-in `claude` program instead).
 */
export async function useFakeModel(p: FakeProvider, opts: { claude?: boolean } = {}): Promise<void> {
  const { setProvidersForTest } = await import("../src/llm/gateway.ts");
  const { setClaudeForTest } = await import("../src/skills/runner.ts");
  const { SYSTEM_PROMPT } = await import("../src/process/extract-prompt.ts");
  const call: FakeCall = (input) => p.call(input);
  const wrapped = { ...p, call: (input: { system: string; prompt: string }) => (input.system === SYSTEM_PROMPT ? answerScreenBatch(call, input) : call(input)) };
  setProvidersForTest([wrapped as unknown as import("../src/llm/providers.ts").Provider]);
  setClaudeForTest(opts.claude === false ? null : call);
}
