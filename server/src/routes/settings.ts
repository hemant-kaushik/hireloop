import { Router, type Response } from "express";
import { config } from "../config.js";
import {
  checkSettings, isSettingsName, preferencesForm, readSettings, savePreferencesForm, saveSettings, SettingsError,
} from "../lib/settings-files.js";
import { activeProviders, llmStatus } from "../llm/gateway.js";
import { openInbox } from "../send/replies/inbox.js";
import { sendStatus } from "../send/sender.js";

export const settingsRouter = Router();

function fail(res: Response, err: unknown) {
  const status = err instanceof SettingsError ? err.status : 400;
  res.status(status).json({ ok: false, error: err instanceof Error ? err.message : String(err), ...(err instanceof SettingsError && err.check ? { check: err.check } : {}) });
}
const nameOr404 = (name: string, res: Response) => {
  if (isSettingsName(name)) return name;
  res.status(404).json({ ok: false, error: "Unknown settings file (profile, preferences, email, resume, resume_ja or cv)" });
  return null;
};

// ---- the three profile files (018) ----

settingsRouter.get("/files/:name", (req, res) => {
  const name = nameOr404(req.params.name, res);
  if (!name) return;
  const r = readSettings(name);
  res.json({ ok: true, ...r, check: checkSettings(name, r.content) });
});

/** Check text without saving (the editors' live check). */
settingsRouter.post("/files/:name/check", (req, res) => {
  const name = nameOr404(req.params.name, res);
  if (!name) return;
  const content = (req.body as { content?: unknown } | undefined)?.content;
  if (typeof content !== "string") return void res.status(400).json({ ok: false, error: "content must be text" });
  res.json({ ok: true, check: checkSettings(name, content) });
});

settingsRouter.put("/files/:name", (req, res) => {
  const name = nameOr404(req.params.name, res);
  if (!name) return;
  try {
    res.json({ ok: true, check: saveSettings(name, (req.body as { content?: unknown } | undefined)?.content) });
  } catch (err) {
    fail(res, err);
  }
});

// ---- preferences as a form ----

settingsRouter.get("/preferences", (_req, res) => {
  res.json({ ok: true, ...preferencesForm() });
});

settingsRouter.put("/preferences", (req, res) => {
  try {
    res.json({ ok: true, check: savePreferencesForm((req.body as { values?: unknown } | undefined)?.values) });
  } catch (err) {
    fail(res, err);
  }
});

// ---- secrets: status only, never a value (CLAUDE.md: the client never sees a key) ----

settingsRouter.get("/secrets", (_req, res) => {
  const send = sendStatus();
  res.json({
    ok: true,
    envFile: config.envFileLoaded,
    llm: llmStatus().providers.map((p) => ({ name: p.name, configured: p.configured, model: p.model })),
    gmail: { user: config.gmail.user || null, passwordSet: !!config.gmail.appPassword, profileEmail: send.profileEmail, fromOk: send.fromOk },
  });
});

/** Free check of each configured LLM key: lists models (no prompt is sent). */
settingsRouter.post("/test/llm", async (_req, res) => {
  const providers = activeProviders();
  const results = await Promise.all(
    providers.map(async (p) => {
      try {
        const models = await p.listModels();
        return { name: p.name, ok: true, model: p.model, modelAvailable: models.includes(p.model), models: models.length };
      } catch (err) {
        return { name: p.name, ok: false, model: p.model, error: (err instanceof Error ? err.message : String(err)).slice(0, 300) };
      }
    }),
  );
  res.json({ ok: true, results, none: providers.length === 0 });
});

/** Gmail login check: IMAP connect + logout. Nothing is read or sent. */
settingsRouter.post("/test/gmail", async (_req, res) => {
  try {
    const inbox = await openInbox();
    await inbox.close();
    res.json({ ok: true, user: config.gmail.user });
  } catch (err) {
    res.status(400).json({ ok: false, error: (err instanceof Error ? err.message : String(err)).slice(0, 300) });
  }
});
