// 032: job boards + Google Jobs. Status, Fetch now, and the `sources:` block of preferences.yaml.
import { Router } from "express";
import { parseDocument, Scalar, type YAMLSeq } from "yaml";
import { loadPreferences, SOURCES_DEFAULTS } from "../lib/profile.js";
import { readSettings, saveSettings, SettingsError } from "../lib/settings-files.js";
import { sourcesStatus, startFetch } from "../fetch/index.js";
import { ClaudeUnavailableError, findState, getSuggestion, setSuggestionStatus, startFindCompanies, suggestions } from "../fetch/companies.js";

export const sourcesRouter = Router();

/** What will be fetched, the last fetch per board / query, SerpApi usage; plus the `sources:` block itself. */
sourcesRouter.get("/status", (_req, res) => {
  let mine = null;
  try {
    mine = loadPreferences().sources;
  } catch {
    /* preferences not ready: the card says so */
  }
  res.json({ ok: true, ...sourcesStatus(), mine });
});

sourcesRouter.post("/fetch", (_req, res) => {
  const st = sourcesStatus();
  if (st.running) return void res.status(409).json({ ok: false, error: "A fetch is already running" });
  if (!st.targets.length) return void res.status(400).json({ ok: false, error: "No job sources yet: add a board or a Google Jobs search, or tick Japan Dev, in Settings → Sources." });
  startFetch("manual");
  res.json({ ok: true, started: true, targets: st.targets.length });
});

/** Writes keys of the `sources:` block (the rest of preferences.yaml and its comments are kept). */
function writeSources(sv: Record<string, unknown>) {
  const { content } = readSettings("preferences");
  const doc = parseDocument(content);
  if (doc.errors.length) throw new SettingsError(400, "preferences.yaml has a syntax error: fix it with 'Edit as text' first.");
  for (const k of Object.keys(SOURCES_DEFAULTS)) {
    if (!(k in sv)) continue;
    const val = sv[k];
    if (Array.isArray(val)) {
      const node = doc.createNode(val.map((x) => String(x).trim()).filter(Boolean)) as YAMLSeq;
      node.flow = val.length <= 4;
      for (const it of node.items) if (it instanceof Scalar && typeof it.value === "string") it.type = Scalar.QUOTE_DOUBLE;
      doc.setIn(["sources", k], node);
    } else if (typeof val === "boolean") {
      doc.setIn(["sources", k], val); // 040: japandev
    } else {
      const node = doc.createNode(String(val ?? "").trim()) as Scalar;
      node.type = Scalar.QUOTE_DOUBLE;
      doc.setIn(["sources", k], node);
    }
  }
  return saveSettings("preferences", doc.toString());
}

/** The watchlist exactly as written in the file (entries the checker ignores are kept too). */
function rawWatchlist(): string[] {
  const doc = parseDocument(readSettings("preferences").content);
  const v = doc.getIn(["sources", "watchlist"]);
  const list = v && typeof v === "object" && "toJSON" in v ? (v as { toJSON: () => unknown }).toJSON() : v;
  return Array.isArray(list) ? list.map(String) : [];
}

sourcesRouter.put("/settings", (req, res) => {
  try {
    const v = (req.body as { sources?: unknown } | undefined)?.sources;
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new SettingsError(400, "sources must be an object");
    res.json({ ok: true, check: writeSources(v as Record<string, unknown>) });
  } catch (err) {
    res.status(err instanceof SettingsError ? err.status : 400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

// ---------- 047: find-companies ----------

/** Suggestions waiting for you, the run state, and how many you added / dismissed so far. */
sourcesRouter.get("/companies", (_req, res) => {
  res.json({ ok: true, ...findState(), suggestions: suggestions("suggested") });
});

/** Starts one Claude run with WebSearch + WebFetch. 409 while one runs, 503 when Claude can't run. */
sourcesRouter.post("/companies/find", (_req, res) => {
  try {
    const r = startFindCompanies();
    res.json({ ok: true, started: true, at: r.at });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(err instanceof ClaudeUnavailableError ? 503 : /Already/.test(msg) ? 409 : 400).json({ ok: false, error: msg });
  }
});

/** { action: "add" } puts board:slug in sources.watchlist; { action: "dismiss" } hides it for good. */
sourcesRouter.post("/companies/:id", (req, res) => {
  const s = getSuggestion(Number(req.params.id));
  if (!s) return void res.status(404).json({ ok: false, error: "Suggestion not found" });
  const action = (req.body as { action?: unknown } | undefined)?.action;
  try {
    if (action === "add") {
      const entry = `${s.board}:${s.slug}`;
      const list = rawWatchlist();
      const check = list.some((w) => w.replace(/\s*:\s*/, ":").toLowerCase() === entry) ? null : writeSources({ watchlist: [...list, entry] });
      setSuggestionStatus(s.id, "added");
      res.json({ ok: true, status: "added", entry, check });
    } else if (action === "dismiss") {
      setSuggestionStatus(s.id, "dismissed");
      res.json({ ok: true, status: "dismissed" });
    } else res.status(400).json({ ok: false, error: 'action must be "add" or "dismiss"' });
  } catch (err) {
    res.status(err instanceof SettingsError ? err.status : 400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});
