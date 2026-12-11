// 032: job boards + Google Jobs. Status, Fetch now, and the `sources:` block of preferences.yaml.
import { Router } from "express";
import { parseDocument, Scalar, type YAMLSeq } from "yaml";
import { loadPreferences, SOURCES_DEFAULTS } from "../lib/profile.js";
import { readSettings, saveSettings, SettingsError } from "../lib/settings-files.js";
import { sourcesStatus, startFetch } from "../sources/index.js";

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
  if (!st.targets.length) return void res.status(400).json({ ok: false, error: "No job sources yet: add a board or a Google Jobs search, or tick Japan Dev, on Setup → Job sources." });
  startFetch("manual");
  res.json({ ok: true, started: true, targets: st.targets.length });
});

/** Writes the `sources:` block (the rest of preferences.yaml and its comments are kept). */
sourcesRouter.put("/settings", (req, res) => {
  try {
    const v = (req.body as { sources?: unknown } | undefined)?.sources;
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new SettingsError(400, "sources must be an object");
    const { content } = readSettings("preferences");
    const doc = parseDocument(content);
    if (doc.errors.length) throw new SettingsError(400, "preferences.yaml has a syntax error: fix it with 'Edit as text' first.");
    const sv = v as Record<string, unknown>;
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
    res.json({ ok: true, check: saveSettings("preferences", doc.toString()) });
  } catch (err) {
    res.status(err instanceof SettingsError ? err.status : 400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});
