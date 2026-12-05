// Auto search runner (027). The extension asks here before every run and reports progress; the Settings card
// reads the status and edits the `search:` block of preferences.yaml.
import { Router, type Response } from "express";
import { parseDocument, Scalar, type YAMLSeq } from "yaml";
import { loadPreferences, SEARCH_DEFAULTS, type Preferences } from "../lib/profile.js";
import { recordRunEvent, SearchError, searchStatus, startRun, unlock } from "../lib/search.js";
import { readSettings, saveSettings, SettingsError } from "../lib/settings-files.js";

export const searchRouter = Router();

function fail(res: Response, err: unknown) {
  const status = err instanceof SearchError || err instanceof SettingsError ? err.status : 400;
  res.status(status).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
}

searchRouter.get("/status", (_req, res) => {
  try {
    res.json({ ok: true, ...searchStatus(loadPreferences()) });
  } catch (err) {
    fail(res, err);
  }
});

searchRouter.post("/start", (req, res) => {
  try {
    const trigger = (req.body as { trigger?: string } | undefined)?.trigger === "auto" ? "auto" : "manual";
    res.json({ ok: true, ...startRun(loadPreferences(), trigger) });
  } catch (err) {
    fail(res, err);
  }
});

searchRouter.post("/event", (req, res) => {
  try {
    recordRunEvent((req.body ?? {}) as Record<string, unknown>);
    res.json({ ok: true });
  } catch (err) {
    fail(res, err);
  }
});

searchRouter.post("/unlock", (_req, res) => {
  try {
    unlock();
    res.json({ ok: true });
  } catch (err) {
    fail(res, err);
  }
});

/** Writes the `search:` block (the rest of the file and its comments are kept). Checked like any preferences save. */
searchRouter.put("/settings", (req, res) => {
  try {
    const v = (req.body as { search?: unknown } | undefined)?.search;
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new SettingsError(400, "search must be an object");
    const { content } = readSettings("preferences");
    const doc = parseDocument(content);
    if (doc.errors.length) throw new SettingsError(400, "preferences.yaml has a syntax error: fix it with 'Edit as text' first.");
    const sv = v as Record<string, unknown>;
    for (const k of Object.keys(SEARCH_DEFAULTS)) {
      if (!(k in sv)) continue;
      const val = sv[k];
      if (Array.isArray(val)) {
        const list = k === "queries" ? val.map((x) => String(x).trim()).filter(Boolean) : val;
        const node = doc.createNode(list) as YAMLSeq;
        node.flow = true;
        for (const it of node.items) if (it instanceof Scalar && typeof it.value === "string") it.type = Scalar.QUOTE_DOUBLE;
        doc.setIn(["search", k], node);
      } else doc.setIn(["search", k], val);
    }
    res.json({ ok: true, check: saveSettings("preferences", doc.toString()) });
  } catch (err) {
    fail(res, err);
  }
});
