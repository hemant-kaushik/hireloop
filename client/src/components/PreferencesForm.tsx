import { useCallback, useEffect, useState } from "react";
import { settingsApi, type Country, type FileStatus, type JapanPrefs, type PrefsValues } from "../lib/api";
import { CheckLine, TextFileEditor } from "./SettingsEditors";

// preferences.yaml as a form (018). Saved back into the YAML: only the changed lines are rewritten, so your
// comments and layout stay. "Edit as text" opens the raw file for anything the form doesn't cover.

const RULES: { id: string; label: string }[] = [
  { id: "f2f", label: "Face-to-face / walk-in only" },
  { id: "non_india", label: "Outside your countries" }, // 041: was "Outside India"
  { id: "local_only", label: "Local candidates only" },
  { id: "internship", label: "Internships" },
  { id: "job_seeker", label: "Job-seeker posts" },
  { id: "low_salary", label: "Low salary" },
  { id: "staffing", label: "Staffing / recruitment agencies" },
  { id: "contract", label: "Contract jobs → Contract tab" },
];
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

const toList = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

function ListField({ label, hint, value, onChange }: { label: string; hint?: string; value: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState(value.join(", "));
  useEffect(() => setText(value.join(", ")), [value]);
  return (
    <label className="field">
      <span>{label}</span>
      <input value={text} onChange={(e) => setText(e.target.value)} onBlur={() => onChange(toList(text))} />
      {hint && <span className="tiny muted">{hint}</span>}
    </label>
  );
}

function Num({ label, value, onChange, min, max, step, hint }: { label: string; value: number | null; onChange: (v: number | null) => void; min?: number; max?: number; step?: number; hint?: string }) {
  return (
    <label className="field">
      <span>{label}</span>
      <input type="number" value={value ?? ""} min={min} max={max} step={step ?? 1} onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))} />
      {hint && <span className="tiny muted">{hint}</span>}
    </label>
  );
}

/** 041: the job filters one country has (India = the top-level fields, Japan = the japan: block). */
type CountryFilterValues = Pick<JapanPrefs, "roles" | "locations" | "must_have_any" | "avoid" | "accept_exp_range" | "min_score">;
function CountryFilters<T extends CountryFilterValues>({ v, set, rolesHint, locationsHint }: { v: T; set: <K extends keyof T>(k: K, val: T[K]) => void; rolesHint: string; locationsHint: string }) {
  return (
    <>
      <ListField label="Roles (any of)" hint={rolesHint} value={v.roles} onChange={(x) => set("roles", x as T["roles"])} />
      <ListField label="Locations" hint={locationsHint} value={v.locations} onChange={(x) => set("locations", x as T["locations"])} />
      <ListField label="Must mention one of" hint="skills; leave empty to skip this check" value={v.must_have_any} onChange={(x) => set("must_have_any", x as T["must_have_any"])} />
      <ListField label="Drop posts mentioning" value={v.avoid} onChange={(x) => set("avoid", x as T["avoid"])} />
      <div className="field">
        <span>Accept roles whose minimum is (years)</span>
        <div className="pair">
          <input type="number" min={0} value={v.accept_exp_range[0]} onChange={(e) => set("accept_exp_range", [Number(e.target.value), v.accept_exp_range[1]] as T["accept_exp_range"])} aria-label="from" />
          <span className="muted">to</span>
          <input type="number" min={0} value={v.accept_exp_range[1]} onChange={(e) => set("accept_exp_range", [v.accept_exp_range[0], Number(e.target.value)] as T["accept_exp_range"])} aria-label="to" />
        </div>
      </div>
      <Num label="Minimum score (0–100)" hint="fitting posts below it go to Filtered out; 0 = off" value={v.min_score} min={0} max={100} onChange={(x) => set("min_score", (x ?? 0) as T["min_score"])} />
    </>
  );
}

export function PreferencesForm({ onSaved }: { onSaved?: () => void }) {
  const [v, setV] = useState<PrefsValues | null>(null);
  const [check, setCheck] = useState<FileStatus | null>(null);
  const [fromExample, setFromExample] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [asText, setAsText] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await settingsApi.prefs().catch(() => null);
    if (!r) return setLoadError("Could not load preferences. Is the API running?");
    setV(r.values);
    setCheck(r.check);
    setFromExample(r.fromExample);
    setLoadError(r.values ? null : (r.error ?? "The file can't be read as a form."));
    if (!r.values) setAsText(true);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  if (asText) {
    return (
      <>
        <TextFileEditor
          name="preferences"
          title="Preferences (text)"
          help={loadError ? <span className="state-bad">{loadError} Fix it here, then switch back to the form.</span> : undefined}
          onSaved={() => {
            load();
            onSaved?.();
          }}
        />
        {v && (
          <button className="linkish small" onClick={() => setAsText(false)}>
            ← Back to the form
          </button>
        )}
        {!v && (
          <button className="linkish small" onClick={() => load().then(() => setAsText(true))}>
            Reload
          </button>
        )}
      </>
    );
  }
  if (!v) return <section className="card muted small">{loadError ?? "Loading preferences…"}</section>;

  const set = <K extends keyof PrefsValues>(k: K, val: PrefsValues[K]) => setV({ ...v, [k]: val });
  const setJapan = <K extends keyof JapanPrefs>(k: K, val: JapanPrefs[K]) => setV({ ...v, japan: { ...v.japan, [k]: val } });
  const setSend = <K extends keyof PrefsValues["send"]>(k: K, val: PrefsValues["send"][K]) => setV({ ...v, send: { ...v.send, [k]: val } });
  const toggle = (list: string[], x: string) => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await settingsApi.savePrefs(v);
      setCheck(r.check);
      setFromExample(false);
      setMsg("Saved. Click Re-apply rules on the Posts page to use the new filters on posts you already have.");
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
        <h3>Preferences</h3>
        <button className="linkish small" onClick={() => setAsText(true)}>
          Edit as text
        </button>
      </div>
      {fromExample && <div className="small state-warn">preferences.yaml doesn't exist yet: these are the example values. Save to create it.</div>}

      <fieldset>
        <legend>Countries</legend>
        <div className="checks-row">
          {(["india", "japan"] as Country[]).map((c) => (
            <label key={c} className="small">
              <input
                type="checkbox"
                checked={v.countries.includes(c)}
                disabled={v.countries.length === 1 && v.countries.includes(c)}
                onChange={() => set("countries", (["india", "japan"] as Country[]).filter((x) => (x === c ? !v.countries.includes(c) : v.countries.includes(x))))}
              />{" "}
              {c === "india" ? "🇮🇳 India" : "🇯🇵 Japan"}
            </label>
          ))}
        </div>
        <span className="tiny muted">Jobs in other countries are dropped as “Outside your countries”. Each country has its own filters below; there is no ranking between them.</span>
      </fieldset>

      {v.countries.includes("india") && (
        <fieldset>
          <legend>🇮🇳 India jobs</legend>
          <div className="form-grid">
            <CountryFilters v={v} set={set} rolesHint="comma-separated, e.g. full stack, backend, node" locationsHint='include "remote" if you take remote roles' />
            <Num label="Minimum salary (LPA)" hint="only checked when the job states a yearly salary; 0 = off" value={v.min_salary_lpa} min={0} step={0.5} onChange={(x) => set("min_salary_lpa", x ?? 0)} />
          </div>
        </fieldset>
      )}

      {v.countries.includes("japan") && (
        <fieldset>
          <legend>🇯🇵 Japan jobs</legend>
          <div className="form-grid">
            <CountryFilters v={v.japan} set={setJapan} rolesHint="empty = your India roles" locationsHint='e.g. tokyo, osaka; include "remote" for remote roles' />
            <Num
              label="Minimum salary (¥ a year)"
              hint={v.japan.min_salary_jpy > 0 ? `¥${v.japan.min_salary_jpy.toLocaleString("en-US")}; only checked when the job states a salary` : "e.g. 6000000; only checked when the job states a salary; 0 = off"}
              value={v.japan.min_salary_jpy}
              min={0}
              step={100000}
              onChange={(x) => setJapan("min_salary_jpy", x ?? 0)}
            />
          </div>
          <label className="small">
            <input type="checkbox" checked={v.japan.drop_residents_only} onChange={(e) => setJapan("drop_residents_only", e.target.checked)} /> Drop jobs that need you to
            already live in Japan
          </label>
          <div className="tiny muted">The Japanese level and visa sponsorship are shown on each job. They never drop a job.</div>
        </fieldset>
      )}

      <fieldset>
        <legend>All jobs</legend>
        <div className="form-grid">
          <Num label="Your experience (years)" value={v.my_experience_years} step={0.1} min={0} onChange={(x) => set("my_experience_years", x ?? 0)} />
          <Num label="Only posts newer than (days)" hint='"6d" passes 7, "1w" doesn’t; empty = off' value={v.max_post_age_days} min={1} max={365} onChange={(x) => set("max_post_age_days", x)} />
          <ListField label="Block authors" hint="e.g. agency pages that repost the same jobs" value={v.block_authors} onChange={(x) => set("block_authors", x)} />
        </div>
        <div className="field">
          <span>Built-in free filters (uncheck to switch one off)</span>
          <div className="checks-row">
            {RULES.map((r) => (
              <label key={r.id} className="small">
                <input type="checkbox" checked={!v.disable_rules.includes(r.id)} onChange={() => set("disable_rules", toggle(v.disable_rules, r.id))} /> {r.label}
              </label>
            ))}
          </div>
        </div>
      </fieldset>

      <fieldset>
        <legend>Sending</legend>
        <label className="small dry">
          <input type="checkbox" checked={v.send.dry_run} onChange={(e) => setSend("dry_run", e.target.checked)} /> <strong>Dry run</strong>: every email goes to you, not HR
          {!v.send.dry_run && <span className="state-warn"> · off: approved emails go to real HR addresses</span>}
        </label>
        <div className="form-grid">
          <Num label="Max emails per day" min={1} max={100} value={v.send.daily_cap} onChange={(x) => setSend("daily_cap", x ?? 1)} />
          <div className="field">
            <span>Wait between emails (seconds)</span>
            <div className="pair">
              <input type="number" min={10} value={v.send.gap_seconds[0]} onChange={(e) => setSend("gap_seconds", [Number(e.target.value), v.send.gap_seconds[1]])} aria-label="min" />
              <span className="muted">to</span>
              <input type="number" min={10} value={v.send.gap_seconds[1]} onChange={(e) => setSend("gap_seconds", [v.send.gap_seconds[0], Number(e.target.value)])} aria-label="max" />
            </div>
          </div>
          <Num label="Don't email the same address again for (days)" min={0} value={v.send.recontact_after_days} onChange={(x) => setSend("recontact_after_days", x ?? 0)} />
          <div className="field">
            <span>Send hours</span>
            <div className="pair">
              <input type="time" value={v.send.hours[0]} onChange={(e) => setSend("hours", [e.target.value, v.send.hours[1]])} aria-label="from" />
              <span className="muted">to</span>
              <input type="time" value={v.send.hours[1]} onChange={(e) => setSend("hours", [v.send.hours[0], e.target.value])} aria-label="to" />
            </div>
          </div>
          <label className="field">
            <span>Time zone</span>
            <input value={v.send.timezone} onChange={(e) => setSend("timezone", e.target.value)} />
          </label>
        </div>
        <div className="field">
          <span>Send on</span>
          <div className="checks-row">
            {DAYS.map((d) => (
              <label key={d} className="small">
                <input type="checkbox" checked={v.send.days.includes(d)} onChange={() => setSend("days", DAYS.filter((x) => (x === d ? !v.send.days.includes(d) : v.send.days.includes(x))))} /> {d}
              </label>
            ))}
          </div>
        </div>
      </fieldset>

      <CheckLine check={check} />
      <div className="post-foot small">
        <button className="btn primary" onClick={save} disabled={busy}>
          {busy ? "Saving…" : "Save preferences"}
        </button>
        <span className="muted">Only the lines you changed are rewritten; comments stay. A backup is kept in profile/.backups/.</span>
      </div>
      {msg && <div className={`small ${msg.startsWith("Saved") ? "state-ok" : "state-bad"}`}>{msg}</div>}
    </section>
  );
}
