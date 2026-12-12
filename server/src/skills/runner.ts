// Runs Claude Code in headless mode (038): `claude -p`, with the login you already have (never an API key).
// The prompt goes in on stdin, and Claude gets NO tools: it can't read files, run commands or open pages, so a
// hostile job post can at worst produce a bad answer, which is checked like any other.
// 047: one exception, find-companies, gets WebSearch and WebFetch only (named per run, never a default).

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { z } from "zod";
import { config } from "../config.js";
import { parseJsonLoose } from "../llm/gateway.js";

export type ClaudeErrorKind = "not_installed" | "not_logged_in" | "usage_limit" | "timeout" | "bad_reply" | "failed";
export class ClaudeError extends Error {
  constructor(readonly kind: ClaudeErrorKind, message: string) {
    super(message);
  }
}

/** Your login is used: no API key, and nothing from a Claude Code session the server may have been started in. */
export function claudeEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const keep = new Set(["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN"]);
  return Object.fromEntries(
    Object.entries(env).filter(([k]) => keep.has(k) || !(k.startsWith("CLAUDE") || k === "ANTHROPIC_API_KEY" || k === "ANTHROPIC_AUTH_TOKEN")),
  );
}

/** 047: the only tools a run may be given. */
export const WEB_TOOLS = ["WebSearch", "WebFetch"] as const;
export type ClaudeTool = (typeof WEB_TOOLS)[number];

export const claudeArgs = (system: string, model: string, tools: readonly ClaudeTool[] = []) => [
  "-p", "--output-format", "json", "--tools", tools.join(","), ...(tools.length ? ["--allowedTools", tools.join(",")] : []),
  "--strict-mcp-config", "--setting-sources", "", "--disable-slash-commands",
  "--no-session-persistence", "--system-prompt", system, ...(model ? ["--model", model] : []),
];

type Out = { code: number | null; stdout: string; stderr: string };
function exec(args: string[], input: string, timeoutMs: number): Promise<Out> {
  const { bin } = config.claude;
  const cwd = mkdtempSync(path.join(tmpdir(), "hireloop-claude-")); // an empty folder: nothing of the project is in reach
  return new Promise<Out>((resolve, reject) => {
    const child = spawn(bin, args, { cwd, env: claudeEnv(), stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(new ClaudeError(err.code === "ENOENT" ? "not_installed" : "failed", err.code === "ENOENT" ? `The "${bin}" command wasn't found.` : err.message));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (late) reject(new ClaudeError("timeout", `Claude took longer than ${Math.round(timeoutMs / 1000)}s.`));
      else resolve({ code, stdout, stderr });
    });
    child.stdin.on("error", () => {}); // the process may exit before reading
    child.stdin.end(input);
  }).finally(() => rmSync(cwd, { recursive: true, force: true }));
}

function kindOf(message: string): ClaudeErrorKind {
  if (/usage limit|rate limit|limit reached|hit your .*limit|quota|overloaded|credit/i.test(message)) return "usage_limit";
  if (/log ?in|authenticat|api key|oauth|credential/i.test(message)) return "not_logged_in";
  return "failed";
}

type FakeClaude = (input: { system: string; prompt: string; tools: readonly ClaudeTool[] }) => Promise<string>;
let fake: FakeClaude | null = null;
/** For tests (045): answer with a function instead of the `claude` program. A throw is a failed run. */
export function setClaudeForTest(fn: FakeClaude | null): void {
  fake = fn;
}

export async function runClaude<S extends z.ZodTypeAny>(input: {
  system: string;
  prompt: string;
  schema: S;
  tools?: readonly ClaudeTool[];
  timeoutMs?: number;
}): Promise<{ data: z.infer<S>; model: string }> {
  const { model } = config.claude;
  const timeoutMs = input.timeoutMs ?? config.claude.timeoutMs;
  const tools = (input.tools ?? []).filter((t) => (WEB_TOOLS as readonly string[]).includes(t));
  const r = fake
    ? await fake({ system: input.system, prompt: input.prompt, tools }).then(
        (result) => ({ code: 0, stdout: JSON.stringify({ is_error: false, result, modelUsage: { "fake-claude": {} } }), stderr: "" }),
        (err: unknown) => {
          throw err instanceof ClaudeError ? err : new ClaudeError("failed", err instanceof Error ? err.message : String(err));
        },
      )
    : await exec(claudeArgs(input.system, model, tools), input.prompt, timeoutMs);
  let envelope: { result?: unknown; is_error?: boolean; modelUsage?: Record<string, unknown> } | null = null;
  try {
    envelope = JSON.parse(r.stdout);
  } catch {
    /* not the JSON envelope: an error printed as text */
  }
  const said = typeof envelope?.result === "string" ? envelope.result : "";
  if (r.code !== 0 || !envelope || envelope.is_error) {
    const msg = (said || r.stderr || r.stdout || `exit code ${r.code}`).trim().slice(0, 300);
    throw new ClaudeError(kindOf(msg), msg);
  }
  let parsed;
  try {
    parsed = input.schema.safeParse(parseJsonLoose(said));
  } catch {
    throw new ClaudeError("bad_reply", "Claude's reply wasn't JSON.");
  }
  if (!parsed.success) throw new ClaudeError("bad_reply", `Claude's reply didn't fit the format: ${parsed.error.issues[0]?.path.join(".")} ${parsed.error.issues[0]?.message}`);
  return { data: parsed.data, model: Object.keys(envelope.modelUsage ?? {})[0] ?? model };
}

/** The installed version, or why it can't run. Free: no model call. */
export async function claudeVersion(): Promise<{ found: boolean; version: string | null; error: string | null }> {
  try {
    const r = await exec(["--version"], "", 20_000);
    if (r.code !== 0) return { found: false, version: null, error: (r.stderr || r.stdout).trim().slice(0, 200) };
    return { found: true, version: r.stdout.trim().slice(0, 80), error: null };
  } catch (err) {
    return { found: false, version: null, error: err instanceof Error ? err.message : String(err) };
  }
}
