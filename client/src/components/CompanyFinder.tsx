import { useCallback, useEffect, useState } from "react";
import { companiesApi, type CompaniesState, type CompanySuggestion } from "../lib/api";

// 047 Settings → Sources: Claude searches the web for companies with a Greenhouse / Lever / Ashby board for your
// roles; the server checks each board before it shows here. You Add it to the watchlist or Dismiss it.

const BOARD: Record<CompanySuggestion["board"], string> = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby" };
const BOARD_URL: Record<CompanySuggestion["board"], (slug: string) => string> = {
  greenhouse: (s) => `https://job-boards.greenhouse.io/${s}`,
  lever: (s) => `https://jobs.lever.co/${s}`,
  ashby: (s) => `https://jobs.ashbyhq.com/${s}`,
};
const minutesAgo = (at: number) => {
  const m = Math.round((Date.now() - at) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : new Date(at).toLocaleString();
};

export function CompanyFinder({ onAdded }: { onAdded?: () => void }) {
  const [st, setSt] = useState<CompaniesState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | "find" | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(() => companiesApi.get().then(setSt, (err) => setError(err instanceof Error ? err.message : String(err))), []);
  useEffect(() => {
    load();
  }, [load]);
  // While Claude searches, check every 3 s.
  useEffect(() => {
    if (!st?.running) return;
    const id = setInterval(load, 3000);
    return () => clearInterval(id);
  }, [st?.running, load]);

  const find = async () => {
    setBusy("find");
    setError(null);
    setMsg(null);
    try {
      await companiesApi.find();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };
  const decide = async (s: CompanySuggestion, action: "add" | "dismiss") => {
    setBusy(s.id);
    setError(null);
    try {
      const r = await companiesApi.decide(s.id, action);
      setMsg(action === "add" ? `Added ${r.entry} to your watchlist. Fetch jobs reads it from now on.` : `Dismissed ${s.company}: it won't be suggested again.`);
      if (action === "add") onAdded?.();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  if (!st) return error ? <div className="small state-bad">Could not load company suggestions: {error}</div> : null;
  const last = st.last;
  const added = st.counts.added ?? 0;
  const dismissed = st.counts.dismissed ?? 0;

  return (
    <section className="card finder" aria-label="Find companies">
      <div className="card-head">
        <div>
          <h2>Find companies</h2>
          <p className="small muted" style={{ margin: "4px 0 0" }}>
            Claude searches the web for companies that hire your roles in your countries and have a Greenhouse, Lever or Ashby board. HireLoop checks each board
            before showing it. Nothing is added until you press Add.
          </p>
        </div>
        <button className="btn primary" onClick={find} disabled={!!st.running || busy === "find" || !!st.blocker}>
          {st.running ? "Searching…" : "Find companies"}
        </button>
      </div>
      <div className="small muted">
        1 Claude run (web search only), usually a few minutes. Other Claude work (drafts, resumes) waits while it runs.
        {(added || dismissed) > 0 && ` So far: ${added} added, ${dismissed} dismissed.`}
      </div>
      {st.blocker && <div className="small state-warn">{st.blocker}</div>}
      {st.running && (
        <div className="small">
          <span className="dot warn inline" aria-hidden="true" /> Claude is searching (started {minutesAgo(st.running.at)}). You can leave this page; the
          results wait here.
        </div>
      )}
      {!st.running && last && (
        <div className={`small ${last.error ? "state-bad" : "muted"}`}>
          {last.error
            ? `Last search failed: ${last.error}`
            : `Last search ${minutesAgo(last.at)}: ${last.candidates} found, ${last.kept} new board${last.kept === 1 ? "" : "s"} checked and kept${
                last.dropped.length ? `, ${last.dropped.length} dropped` : ""
              }.`}
          {!last.error && last.dropped.length > 0 && (
            <details className="dropped">
              <summary>Why dropped</summary>
              <ul>
                {last.dropped.map((d) => (
                  <li key={`${d.board}:${d.slug}`}>
                    <span className="mono">
                      {d.board}:{d.slug}
                    </span>{" "}
                    {d.why}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      {msg && <div className="small state-ok">{msg}</div>}
      {error && <div className="small state-bad">{error}</div>}

      {st.suggestions.length > 0 && (
        <ul className="suggestions">
          {st.suggestions.map((s) => (
            <li key={s.id} className="suggestion">
              <div className="suggestion-main">
                <div>
                  <strong>{s.company}</strong>{" "}
                  <span className="badge">{BOARD[s.board]}</span>
                  {s.country && <span className="badge">{s.country === "japan" ? "🇯🇵 Japan" : "🇮🇳 India"}</span>}
                </div>
                {s.why && <div className="small">{s.why}</div>}
                <div className="small">
                  <strong className={s.jobs_fit ? "state-ok" : "muted"}>{s.jobs_fit} fit your roles</strong>
                  <span className="muted"> · {s.jobs_total} open</span>
                  {s.sample_titles.length > 0 && <span className="muted"> · {s.sample_titles.join(" · ")}</span>}
                </div>
                <a className="small" href={s.url ?? BOARD_URL[s.board](s.slug)} target="_blank" rel="noreferrer">
                  Open board ↗
                </a>
              </div>
              <div className="suggestion-actions">
                <button className="btn primary" disabled={busy !== null} onClick={() => decide(s, "add")}>
                  {busy === s.id ? "…" : "Add to watchlist"}
                </button>
                <button className="btn" disabled={busy !== null} onClick={() => decide(s, "dismiss")}>
                  Dismiss
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {!st.running && st.suggestions.length === 0 && last && !last.error && <div className="small muted">No new suggestions waiting. Press Find companies to search again.</div>}
    </section>
  );
}
