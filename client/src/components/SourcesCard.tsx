import { useCallback, useEffect, useState } from "react";
import { sourcesApi, type SourcesSettings, type SourcesStatus } from "../lib/api";

// Job sources (032): company job boards (Greenhouse, Lever, Ashby) and Google Jobs (SerpApi), fetched by the server.
// The lists live in the `sources:` block of preferences.yaml.

const SOURCE_NAME: Record<string, string> = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", serpapi: "Google Jobs" };
const when = (at: number) => new Date(at).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });
const lines = (t: string) => t.split("\n").map((x) => x.trim()).filter(Boolean);

/** Polls the status while a fetch runs. */
function useSourcesStatus() {
  const [st, setSt] = useState<SourcesStatus | null>(null);
  const load = useCallback(async () => {
    const r = await sourcesApi.status().catch(() => null);
    setSt(r);
    return r;
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    if (!st?.running) return;
    const id = setInterval(load, 2000);
    return () => clearInterval(id);
  }, [st?.running, load]);
  return { st, load };
}

/** Inbox (046): one button, and what the last fetch found. */
export function FetchJobsButton({ onDone }: { onDone?: () => void }) {
  const { st, load } = useSourcesStatus();
  const [error, setError] = useState<string | null>(null);
  const [wasRunning, setWasRunning] = useState(false);
  useEffect(() => {
    if (wasRunning && st && !st.running) onDone?.();
    setWasRunning(!!st?.running);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st?.running]);
  if (!st?.ok || !st.targets.length) return null;
  const last = st.lastRun;
  const newJobs = last ? last.results.reduce((n, r) => n + r.new_jobs, 0) : 0;
  const errors = last ? last.results.filter((r) => r.error).length : 0;
  const go = async () => {
    setError(null);
    try {
      await sourcesApi.fetch();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  return (
    <div className="fetch-jobs">
      <button className="btn" onClick={go} disabled={st.running} title={`${st.targets.length} job board(s) / Google Jobs search(es). No LLM calls: press Process afterwards.`}>
        {st.running ? "Fetching jobs…" : "Fetch jobs now"}
      </button>
      <span className="small muted">
        {st.running
          ? "Reading job boards…"
          : last
            ? `Last fetch ${when(last.at)}: ${newJobs} new${errors ? `, ${errors} source(s) failed (see Settings → Sources)` : ""}`
            : "Not fetched yet"}
      </span>
      {error && <span className="small state-bad">{error}</span>}
    </div>
  );
}

/** Settings → Sources: your lists, the last fetch per source, SerpApi usage. */
export function SourcesCard() {
  const { st, load } = useSourcesStatus();
  const [v, setV] = useState<SourcesSettings | null>(null);
  const [text, setText] = useState({ watchlist: "", serpapi_queries: "", title_keywords: "" });
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (st?.mine && !v) {
      setV(st.mine);
      setText({ watchlist: st.mine.watchlist.join("\n"), serpapi_queries: st.mine.serpapi_queries.join("\n"), title_keywords: st.mine.title_keywords.join("\n") });
    }
  }, [st, v]);

  if (!st) return <section className="card muted small">Loading job sources…</section>;
  if (!st.ok || !st.mine || !v) return <section className="card small state-bad">Job sources: {st.error ?? `profile/preferences.yaml isn't ready.`}</section>;

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await sourcesApi.save({ ...v, watchlist: lines(text.watchlist), serpapi_queries: lines(text.serpapi_queries), title_keywords: lines(text.title_keywords) });
      const warn = r.check.warnings?.filter((w) => w.includes("sources")) ?? [];
      setMsg({ text: warn.length ? `Saved, with notes: ${warn.join(" ")}` : "Saved.", bad: warn.length > 0 });
      setV(null); // reload from the file
      await load();
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : String(err), bad: true });
    } finally {
      setBusy(false);
    }
  };
  const fetchNow = async () => {
    setMsg(null);
    try {
      await sourcesApi.fetch();
      await load();
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : String(err), bad: true });
    }
  };

  return (
    <section className="card">
      <div className="card-head">
        <h2>Job sources</h2>
        <button className="btn" onClick={fetchNow} disabled={st.running || !st.targets.length}>
          {st.running ? "Fetching…" : "Fetch jobs now"}
        </button>
      </div>
      <p className="small muted">
        Company job boards, Google Jobs and Japan Dev, read by the server (no browser, no LinkedIn). Jobs go through the same filters as posts; press Process after a
        fetch.
      </p>

      <label className="field">
        <span>Company job boards, one per line: board:slug</span>
        <textarea className="search-queries" rows={4} value={text.watchlist} onChange={(e) => setText({ ...text, watchlist: e.target.value })} placeholder={"greenhouse:acme\nlever:globex\nashby:initech"} />
        <span className="tiny muted">
          The slug is in the company's careers page URL: boards.greenhouse.io/<b>acme</b> → greenhouse:acme · jobs.lever.co/<b>globex</b> → lever:globex ·
          jobs.ashbyhq.com/<b>initech</b> → ashby:initech
        </span>
      </label>

      <label className="field">
        <span>Google Jobs searches, one per line (optional location after |)</span>
        <textarea className="search-queries" rows={3} value={text.serpapi_queries} onChange={(e) => setText({ ...text, serpapi_queries: e.target.value })} placeholder={"node developer | Bengaluru, India\nbackend engineer remote india"} />
        <span className={`tiny ${st.serpapi.configured ? "muted" : "state-warn"}`}>
          {st.serpapi.configured
            ? `SerpApi: ${st.serpapi.usedThisMonth} of ${st.serpapi.cap} searches used this month (one per search per fetch).`
            : `Needs a free SerpApi key: add SERPAPI_KEY to server/.env, then restart.`}
        </span>
      </label>

      <label className="small">
        <input type="checkbox" checked={!!v.japandev} onChange={(e) => setV({ ...v, japandev: e.target.checked })} /> <strong>Japan Dev</strong> (japan-dev.com, jobs in
        Japan)
        <span className="tiny muted">
          {" "}
          · only new jobs whose title fits the keywords below are downloaded, one every few seconds. TokyoDev is read by the extension from pages you
          open.
        </span>
      </label>

      <label className="field">
        <span>Title keywords (optional), one per line</span>
        <textarea className="search-queries" rows={2} value={text.title_keywords} onChange={(e) => setText({ ...text, title_keywords: e.target.value })} placeholder="empty = your roles" />
        <span className="tiny muted">
          A job is kept only if its title has one of these words (in use: {st.keywords.length ? st.keywords.slice(0, 12).join(", ") : "keep everything"}
          {st.keywords.length > 12 ? "…" : ""}). Big boards list sales and finance jobs too; this keeps LLM calls down.
        </span>
      </label>

      <label className="field">
        <span>Daily fetch time</span>
        <input type="time" value={v.fetch_at} onChange={(e) => setV({ ...v, fetch_at: e.target.value })} />
        <span className="tiny muted">
          Empty = only when you press Fetch. Saved: {st.fetchAt || "not set"} ({st.timezone}); runs while npm run dev is running.
        </span>
      </label>

      <div className="post-foot small">
        <button className="btn primary" onClick={save} disabled={busy}>
          {busy ? "Saving…" : "Save job sources"}
        </button>
        {msg && <span className={`small ${msg.bad ? "state-warn" : "state-ok"}`}>{msg.text}</span>}
      </div>

      {st.lastRun && (
        <div className="small">
          <strong>
            Last fetch: {when(st.lastRun.at)} ({st.lastRun.trigger})
          </strong>
          <table className="mini-table">
            <thead>
              <tr>
                <th>Source</th>
                <th>Found</th>
                <th>Kept</th>
                <th>New</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {st.lastRun.results.map((r) => (
                <tr key={`${r.source}:${r.target}`}>
                  <td>
                    {SOURCE_NAME[r.source] ?? r.source} · <span className="mono">{r.target}</span>
                  </td>
                  <td>{r.found}</td>
                  <td>{r.kept}</td>
                  <td>{r.new_jobs}</td>
                  <td className={r.error ? "state-bad" : "muted"}>{r.error ?? "ok"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="tiny muted">
        Secrets: only SERPAPI_KEY (optional) in server/.env. Job boards need no key.
      </p>
    </section>
  );
}
