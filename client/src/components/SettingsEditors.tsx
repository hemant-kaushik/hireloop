import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { profileFolder, settingsApi, type FileStatus, type SettingsName } from "../lib/api";

const STATE_TEXT: Record<string, string> = { ok: "ready", missing: "missing", template: "not filled in yet", invalid: "needs fixing" };
const stateClass = (s: string) => (s === "ok" ? "state-ok" : s === "template" ? "state-warn" : "state-bad");

export function CheckLine({ check }: { check: FileStatus | null }) {
  if (!check) return null;
  return (
    <div className="small">
      <span className={stateClass(check.state)}>● {STATE_TEXT[check.state] ?? check.state}</span>
      {check.reason && <span className="muted"> · {check.reason}</span>}
      {check.warnings?.map((w) => (
        <div key={w} className="state-warn">
          ⚠ {w}
        </div>
      ))}
    </div>
  );
}

/**
 * Text editor for profile.md / email.yaml / preferences.yaml (018): live check as you type (nothing saved),
 * Save, Revert. Broken YAML can't be saved (the server refuses it too); profile.md can be saved as a work in progress.
 */
export function TextFileEditor({ name, title, help, rows = 22, onSaved }: { name: SettingsName; title: string; help?: ReactNode; rows?: number; onSaved?: () => void }) {
  const [saved, setSaved] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [fromExample, setFromExample] = useState(false);
  const [check, setCheck] = useState<FileStatus | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  const load = useCallback(async () => {
    const r = await settingsApi.getFile(name).catch(() => null);
    if (!r) return setMsg("Could not load the file. Is the API running?");
    setSaved(r.exists ? r.content : null);
    setText(r.content);
    setFromExample(r.fromExample);
    setCheck(r.check);
  }, [name]);
  useEffect(() => {
    load();
  }, [load]);

  const onEdit = (t: string) => {
    setText(t);
    setMsg(null);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      settingsApi.check(name, t).then((r) => setCheck(r.check), () => null);
    }, 450);
  };

  const dirty = text !== (saved ?? "") || saved === null;
  const yamlBroken = name !== "profile" && check?.state === "invalid";
  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await settingsApi.save(name, text);
      setCheck(r.check);
      setSaved(text);
      setFromExample(false);
      setMsg("Saved. HireLoop uses it right away (no restart).");
      onSaved?.();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card editor">
      <div className="card-head">
        <h3>{title}</h3>
        <span className="mono small muted">{profileFolder()}/{name === "profile" ? "profile.md" : `${name}.yaml`}</span>
      </div>
      {help && <div className="small muted">{help}</div>}
      {fromExample && <div className="small state-warn">This file doesn't exist yet: you're editing the example. Save to create it.</div>}
      <textarea className="mono" value={text} rows={rows} spellCheck={name === "profile"} onChange={(e) => onEdit(e.target.value)} aria-label={title} />
      <CheckLine check={check} />
      <div className="post-foot small">
        <button className="btn primary" onClick={save} disabled={busy || !dirty || yamlBroken} title={yamlBroken ? "Fix the errors first" : undefined}>
          {busy ? "Saving…" : "Save"}
        </button>
        {dirty && saved !== null && (
          <button className="btn" onClick={() => onEdit(saved)} disabled={busy}>
            Revert
          </button>
        )}
        <span className="muted">The previous version is kept in {profileFolder()}/.backups/.</span>
      </div>
      {msg && <div className={`small ${msg.startsWith("Saved") ? "state-ok" : "state-bad"}`}>{msg}</div>}
    </section>
  );
}
