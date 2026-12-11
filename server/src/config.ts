import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// server/src/config.ts → project root is two levels up (works from dist/ too).
const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(here, "..", "..");
export const SERVER_DIR = path.join(ROOT_DIR, "server");

// Load server/.env if present, using Node's built-in loader (no dotenv).
const envFile = path.join(SERVER_DIR, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

function num(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

function resolveFromRoot(p: string): string {
  return path.isAbsolute(p) ? p : path.join(ROOT_DIR, p);
}

export const config = {
  port: Number(process.env.PORT ?? 3001),
  dbPath: resolveFromRoot(process.env.DB_PATH ?? "data/hireloop.db"),
  profileDir: resolveFromRoot(process.env.PROFILE_DIR ?? "profile"), // tests point this at dummy files
  envFileLoaded: existsSync(envFile),
  /** Read on each use, so a test can change the env. */
  get gmail(): { user: string; appPassword: string } {
    return {
      user: (process.env.GMAIL_USER ?? "").trim(),
      appPassword: (process.env.GMAIL_APP_PASSWORD ?? "").replace(/\s+/g, ""), // Google shows it in groups of 4
    };
  },
  // 032: Google Jobs through SerpApi (optional). The free plan has 250 searches a month.
  sources: {
    serpapiKey: (process.env.SERPAPI_KEY ?? "").trim(),
    serpapiMonthlyCap: num("SERPAPI_MONTHLY_CAP", 200),
  },
  /** 040: Japan Dev job pages downloaded per fetch (only new jobs), and the average wait before each one in ms
   *  (±1 s at random; tests set 0). Read on each use (tests change it). */
  get japandev() {
    const delay = Number(process.env.JAPANDEV_DELAY_MS ?? "");
    return { maxJobs: num("JAPANDEV_MAX_JOBS", 40), delayMs: process.env.JAPANDEV_DELAY_MS?.trim() && Number.isFinite(delay) && delay >= 0 ? delay : 3000 };
  },
  /** 038: Claude Code in headless mode, using its own login (never an API key). Read on each use (tests change it). */
  get claude() {
    return {
      enabled: !/^(0|false|off|no)$/i.test(process.env.CLAUDE_ENABLED ?? ""),
      bin: process.env.CLAUDE_BIN || "claude",
      model: process.env.CLAUDE_MODEL || "sonnet",
      concurrency: Math.min(num("CLAUDE_CONCURRENCY", 1), 4),
      dailyJobs: num("CLAUDE_DAILY_JOBS", 15),
      timeoutMs: num("CLAUDE_TIMEOUT_MS", 180_000),
    };
  },
  /** 039: tailored resume PDFs, next to the database. */
  resumesDir: path.join(path.dirname(resolveFromRoot(process.env.DB_PATH ?? "data/hireloop.db")), "resumes"),
  llm: {
    // Providers are tried in this order; one without a key/model is skipped.
    order: (process.env.LLM_ORDER ?? "gemini,groq,ollama").split(",").map((s) => s.trim()).filter(Boolean),
    dailyBudget: num("LLM_DAILY_BUDGET", 300), // max LLM calls per day, all providers together
    timeoutMs: num("LLM_TIMEOUT_MS", 30_000),
    concurrency: Math.min(num("LLM_CONCURRENCY", 4), 16), // posts processed at once (028); the rate limiter still paces calls
    gemini: {
      apiKey: process.env.GEMINI_API_KEY ?? "",
      model: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite", // 2.5-flash-lite is listed but refused for new keys (009)
      rpm: num("GEMINI_RPM", 10),
      rpd: num("GEMINI_RPD", 0), // per-provider calls per day (028); 0 = no cap
    },
    groq: {
      apiKey: process.env.GROQ_API_KEY ?? "",
      model: process.env.GROQ_MODEL || "openai/gpt-oss-120b",
      rpm: num("GROQ_RPM", 20),
      rpd: num("GROQ_RPD", 0),
    },
    ollama: {
      url: process.env.OLLAMA_URL || "http://127.0.0.1:11434",
      model: process.env.OLLAMA_MODEL ?? "", // empty = Ollama off
      rpm: num("OLLAMA_RPM", 60),
      rpd: 0,
    },
  },
} as const;
