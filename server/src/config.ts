import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { currentProfileId, profileDirFor, profileEnv } from "./profiles/index.js";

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
  dbPath: resolveFromRoot(process.env.DB_PATH ?? "data/hireloop.db"), // the `default` profile's DB (030)
  profileRoot: resolveFromRoot(process.env.PROFILE_DIR ?? "profile"), // tests point this at dummy files
  /** The current profile's folder (030): profile/ for `default`, profile/<id>/ otherwise. */
  get profileDir(): string {
    return profileDirFor(currentProfileId());
  },
  envFileLoaded: existsSync(envFile),
  /** The current profile's Gmail (030): GMAIL_USER, or GMAIL_USER__<ID> for profile <id>. Never another profile's. */
  get gmail(): { user: string; appPassword: string } {
    return {
      user: profileEnv("GMAIL_USER").trim(),
      appPassword: profileEnv("GMAIL_APP_PASSWORD").replace(/\s+/g, ""), // Google shows it in groups of 4
    };
  },
  // 032: Google Jobs through SerpApi (optional). Shared by every profile. The free plan has 250 searches a month.
  sources: {
    serpapiKey: (process.env.SERPAPI_KEY ?? "").trim(),
    serpapiMonthlyCap: num("SERPAPI_MONTHLY_CAP", 200),
  },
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
