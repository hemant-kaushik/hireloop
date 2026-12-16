import { useState } from "react";
import { resumeApi, type DocKind, type TicksView } from "../lib/api";

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * 050: which documents this job attaches. Japan jobs: 履歴書, 職務経歴書, English resume; other jobs: English resume,
 * English CV. Ticking one that isn't made yet queues it (1 Claude run); unticking keeps its PDF. At least one stays.
 */
export function AttachChoice({ postId, role, ticks, onSaved, label = "Attach:" }: { postId: number; role: number; ticks: TicksView; onSaved: (t: TicksView) => void; label?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = async (kind: DocKind, on: boolean) => {
    const kinds = on ? [...ticks.kinds, kind] : ticks.kinds.filter((k) => k !== kind);
    setBusy(true);
    setError(null);
    try {
      onSaved(await resumeApi.ticks.set(postId, role, kinds));
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="attach-choice small">
      <span className="muted">{label}</span>
      {ticks.allowed.map(({ kind, title, ready }) => {
        const on = ticks.kinds.includes(kind);
        const last = on && ticks.kinds.length === 1;
        const why = !ready && !on ? "The source file isn't ready (Settings → Profile)" : last ? "At least one document goes with the email" : undefined;
        return (
          <label key={kind} title={why} className={!ready && !on ? "muted" : undefined}>
            <input type="checkbox" checked={on} disabled={busy || last || (!ready && !on)} onChange={(e) => toggle(kind, e.target.checked)} /> {title}
            {!ready && !on && <span className="tiny"> (not ready)</span>}
          </label>
        );
      })}
      {error && <span className="state-bad">{error}</span>}
    </div>
  );
}
