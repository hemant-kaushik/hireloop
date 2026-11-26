import { useCallback, useEffect, useState } from "react";
import { searchApi, type SearchSettings, type SearchStatus } from "../lib/api";

// Auto search runner (027): your LinkedIn search strings, the limits, today's runs and the last few runs.
// Runs are started from the extension popup (or auto_start); this card only edits and shows.

const STOP_LABEL: Record<string, string> = {
  target: "got enough posts",
  time: "time limit",
  end_of_results: "end of results",
  no_results: "no results",
  no_new_posts: "no new posts",
};
const time = (at: number) => new Date(at).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });

export function SearchCard() {
  const [st, setSt] = useState<SearchStatus | null>(null);
  const [v, setV] = useState<SearchSettings | null>(null);
  const [queriesText, setQueriesText] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await searchApi.status().catch(() => null);
    setSt(r);
    if (r?.ok) {
      setV(r.settings);
      setQueriesText(r.settings.queries.join("\n"));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  if (!st) return <section className="card muted small">Loading auto search…</section>;
  if (!st.ok || !v) return <section className="card small state-bad">Auto search: {st.error ?? "preferences.yaml isn't ready."}</section>;

  const set = <K extends keyof SearchSettings>(k: K, val: SearchSettings[K]) => setV({ ...v, [k]: val });
  const num = (k: "posts_per_query" | "max_minutes_per_query" | "max_queries_per_run" | "max_runs_per_day" | "min_hours_between_runs", label: string, min: number, max?: number, hint?: string) => (
    <label className="field">
      <span>{label}</span>
      <input type="number" min={min} max={max} value={v[k]} onChange={(e) => set(k, Number(e.target.value))} />
      {hint && <span className="tiny muted">{hint}</span>}
    </label>
  );

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const queries = queriesText.split("\n").map((q) => q.trim()).filter(Boolean);
      const r = await searchApi.save({ ...v, queries });
      const warn = r.check.warnings?.filter((w) => w.includes("search")) ?? [];
      setMsg(warn.length ? `Saved, with notes: ${warn.join(" ")}` : "Saved.");
      await load();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const unlock = async () => {
    if (!confirm("Unlock auto search? Check your LinkedIn account by hand first: no warnings, no restrictions.")) return;
    try {
      await searchApi.unlock();
      await load();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <section className="card editor">
      <div className="card-head">
        <h3>Auto search (LinkedIn)</h3>
        <span className="small muted">
          {st.runsToday}/{v.max_runs_per_day} runs today
        </span>
      </div>
      <p className="small muted">
        Start a run from the extension popup on your LinkedIn tab. It opens each search as a Posts search, scrolls it like a person and captures the posts. It never
        clicks. Touching the page pauses it. A LinkedIn security check stops it and locks it for 24 h. This breaks LinkedIn's no-bots rule: keep the limits low.
      </p>
      {st.locked ? (
        <div className="small state-bad">
          Locked: {st.locked.reason} ({time(st.locked.at)}).{" "}
          {Date.now() >= st.locked.unlockableAt ? (
            <button className="btn" onClick={unlock}>
              Unlock
            </button>
          ) : (
            <>Can be unlocked from {time(st.locked.unlockableAt)}.</>
          )}
        </div>
      ) : (
        <div className={`small ${st.canStart ? "state-ok" : "muted"}`}>
          {st.canStart ? "Ready to run." : `${st.reason}${st.nextAllowedLabel ? ` Next run: ${st.nextAllowedLabel}.` : ""}`}
        </div>
      )}

      <fieldset>
        <legend>Searches</legend>
        <label className="field">
          <span>One search per line</span>
          <textarea className="search-queries" rows={Math.min(10, Math.max(3, queriesText.split("\n").length + 1))} value={queriesText} onChange={(e) => setQueriesText(e.target.value)} />
          <span className="tiny muted">Each run takes the next {v.max_queries_per_run} in this list, in shuffled order; the list rotates across runs.</span>
        </label>
        <div className="form-grid">
          <label className="field">
            <span>Posted within</span>
            <select value={v.date_posted} onChange={(e) => set("date_posted", e.target.value as SearchSettings["date_posted"])}>
              <option value="past-24h">Past 24 hours</option>
              <option value="past-week">Past week</option>
              <option value="past-month">Past month</option>
            </select>
          </label>
          {num("posts_per_query", "Posts per search", 10, 200, "a search stops here (max 200)")}
          {num("max_minutes_per_query", "Minutes per search", 1, 10, "…or after this long (max 10)")}
          {num("max_queries_per_run", "Searches per run", 1, 10)}
          {num("max_runs_per_day", "Runs per day", 1, 3)}
          {num("min_hours_between_runs", "Hours between runs", 1)}
          <div className="field">
            <span>Active hours ({st.timezone})</span>
            <div className="pair">
              <input type="time" value={v.active_hours[0]} onChange={(e) => set("active_hours", [e.target.value, v.active_hours[1]])} aria-label="from" />
              <span className="muted">to</span>
              <input type="time" value={v.active_hours[1]} onChange={(e) => set("active_hours", [v.active_hours[0], e.target.value])} aria-label="to" />
            </div>
          </div>
        </div>
        <div className="checks-row">
          <label className="small">
            <input type="checkbox" checked={v.auto_scroll} onChange={(e) => set("auto_scroll", e.target.checked)} /> Scroll for me (off = it opens the searches, you scroll)
          </label>
          <label className="small">
            <input type="checkbox" checked={v.auto_start} onChange={(e) => set("auto_start", e.target.checked)} /> Start by itself when I'm on LinkedIn
          </label>
        </div>
      </fieldset>

      <div className="post-foot small">
        <button className="btn primary" onClick={save} disabled={busy}>
          {busy ? "Saving…" : "Save auto search"}
        </button>
        <span className="muted">Saved into the search: block of preferences.yaml.</span>
      </div>
      {msg && <div className={`small ${msg.startsWith("Saved") ? "state-ok" : "state-bad"}`}>{msg}</div>}

      {st.lastRuns.length > 0 && (
        <fieldset>
          <legend>Last runs</legend>
          <ul className="search-runs small">
            {st.lastRuns.map((r) => (
              <li key={r.run}>
                <strong>{time(r.at)}</strong> <span className="muted">({r.trigger})</span> · {r.end ?? "running or cut off"}
                <ul>
                  {r.done.map((d, i) => (
                    <li key={i}>
                      “{d.query}”: {d.captured} posts in {d.minutes} min, {STOP_LABEL[d.stop] ?? d.stop}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
    </section>
  );
}
