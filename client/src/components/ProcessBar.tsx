import { useCallback, useEffect, useState, type ReactNode } from "react";
import { processApi, type RunState } from "../lib/api";

/** Process (LLM) and Re-apply rules (no LLM) buttons, with live progress. */
/** 046: `extra` (the Fetch jobs button) sits in the same row, so the Inbox has one bar on top. */
export function ProcessBar({ pending, onChange, extra }: { pending: number; onChange: () => void; extra?: ReactNode }) {
  const [state, setState] = useState<RunState | null>(null);
  const [legacy, setLegacy] = useState(0); // posts extracted before per-role support (010)
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const poll = useCallback(async () => {
    const r = await processApi.status().catch(() => null);
    if (r) {
      setState(r.state);
      setLegacy(r.legacy ?? 0);
    }
    return r?.state ?? null;
  }, []);

  // While a run is going, poll every second; refresh the list when it ends.
  useEffect(() => {
    poll();
  }, [poll]);
  useEffect(() => {
    if (!state?.running) return;
    const id = setInterval(async () => {
      const s = await poll();
      onChange();
      if (s && !s.running) {
        const parts = Object.entries(s.counts).map(([k, v]) => `${v} ${k.replace(/_/g, " ")}`);
        setMessage(`Processed ${s.done}/${s.total}${parts.length ? `: ${parts.join(", ")}` : ""}.`);
        setError(s.stoppedReason ?? (s.counts.error || s.counts.draft_error ? `Some failed: ${s.lastError}` : s.lastError));
      }
    }, 1000);
    return () => clearInterval(id);
  }, [state?.running, poll, onChange]);

  const start = async (reextractLegacy = false) => {
    setError(null);
    setMessage(null);
    try {
      const r = await processApi.start({ reextract_legacy: reextractLegacy });
      setState(r.state);
      if (r.state.total === 0) setMessage("Nothing to process.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const reapply = async () => {
    setError(null);
    try {
      const r = await processApi.reapply();
      const parts = Object.entries(r.counts).map(([k, v]) => `${v} ${k.replace(/_/g, " ")}`);
      setMessage(`Re-applied rules to ${r.total} posts (no LLM calls)${parts.length ? `: ${parts.join(", ")}` : ""}.`);
      onChange();
      poll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const running = !!state?.running;
  return (
    <section className="card process">
      <div className="process-row">
        <button className="btn primary" onClick={() => start()} disabled={running || pending === 0}>
          {running ? `Processing ${state!.done}/${state!.total}…` : `Process ${pending} post${pending === 1 ? "" : "s"}`}
        </button>
        <button className="btn" onClick={reapply} disabled={running} title="After editing preferences.yaml: re-check processed posts without calling the LLM">
          Re-apply rules
        </button>
        {legacy > 0 && !running && (
          <button
            className="btn"
            onClick={() => start(true)}
            title="These were extracted before job lists were split into roles. Runs them through the LLM again (1 call each)."
          >
            Re-extract {legacy} older post{legacy === 1 ? "" : "s"}
          </button>
        )}
        <span className="spacer" />
        {extra}
      </div>
      {running && (
        <div className="progress" aria-label="progress">
          <div style={{ width: `${state!.total ? (100 * state!.done) / state!.total : 0}%` }} />
        </div>
      )}
      {message && <div className="small">{message}</div>}
      {error && <div className="small state-bad">{error}</div>}
    </section>
  );
}
