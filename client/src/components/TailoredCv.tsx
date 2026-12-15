import { useCallback, useEffect, useState } from "react";
import { resumeApi, type CvView } from "../lib/api";

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const WRITER: Record<string, string> = { claude: "Claude", base: "your cv.yaml, unchanged" };
const STATE_TEXT: Record<string, string> = { queued: "Waiting its turn…", running: "Tailoring the English CV…" };

/**
 * 050: the English CV of one non-Japan job, under the English resume. Shows nothing for Japan jobs, nor when the CV
 * isn't ticked and was never made.
 */
export function TailoredCv({ postId, role, refreshKey, onChange, download }: { postId: number; role: number; refreshKey?: string; onChange?: () => void; download?: boolean }) {
  const [view, setView] = useState<CvView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(() => resumeApi.cv.get(postId, role).then(setView, (err) => setError(errText(err))), [postId, role]);
  useEffect(() => {
    load();
  }, [load, refreshKey]);
  const state = view?.queue?.state;
  useEffect(() => {
    if (state !== "queued" && state !== "running") return;
    const id = setInterval(load, 3000);
    return () => clearInterval(id);
  }, [state, load]);

  const act = async (name: string, fn: () => Promise<CvView>) => {
    setBusy(name);
    setError(null);
    try {
      setView(await fn());
      setNote(null);
      onChange?.();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(null);
    }
  };

  if (!view || view.japan) return error ? <div className="small state-bad">{error}</div> : null;
  const c = view.cv;
  const q = view.queue;
  if (!view.wanted && !c && !q) return null;
  const canMake = view.tailoring && view.ready;
  const url = c ? resumeApi.cv.pdfUrl(postId, role, c.created_at) : "";

  return (
    <div className="tailored small">
      <div className="post-foot">
        <strong>English CV</strong>
        {!view.wanted && <span className="muted">not attached (unticked)</span>}
        {c && (
          <>
            <span className={c.status === "ready" ? "state-ok" : "state-warn"}>{c.status === "ready" ? "● ready" : "● check the warnings"}</span>
            <a href={url} target="_blank" rel="noreferrer">
              CV PDF
            </a>
            <span className="muted tiny">({c.pages} p.)</span>
            {download && <a href={`${url}&download=1`}>Download</a>}
            <span className="muted tiny">
              by {WRITER[c.provider ?? ""] ?? c.provider} · {new Date(c.created_at).toLocaleString()}
            </span>
          </>
        )}
      </div>

      {!c && !q && <div className="state-warn">{view.ready ? "No English CV for this job yet." : "English CV not ready (Settings → Profile → English CV)."}</div>}
      {q && (
        <div className={q.state === "failed" ? "state-bad" : "state-warn"}>
          {q.state === "failed" ? `Preparing failed: ${q.error}` : STATE_TEXT[q.state]}
          {c && " (the PDF above is the previous one)"}
        </div>
      )}

      {c && c.warnings.length > 0 && (
        <ul className="warnings state-warn">
          {c.warnings.map((w) => (
            <li key={w}>⚠ {w}</li>
          ))}
        </ul>
      )}
      {c && (
        <details>
          <summary className="muted">The tailored texts</summary>
          <div className="ja-texts">
            <div className="muted">Summary</div>
            <p>{c.texts.summary}</p>
            {c.texts.highlights.length > 0 && (
              <>
                <div className="muted">Key achievements</div>
                <ul>
                  {c.texts.highlights.map((h) => (
                    <li key={h}>{h}</li>
                  ))}
                </ul>
              </>
            )}
            {c.texts.project_order.length > 0 && (
              <>
                <div className="muted">Project order</div>
                <p>{c.texts.project_order.join(" → ")}</p>
              </>
            )}
            {c.texts.self_pr.map((x) => (
              <div key={x.title}>
                <div className="muted">About me</div>
                <strong>{x.title}</strong>
                <p>{x.text}</p>
              </div>
            ))}
          </div>
        </details>
      )}
      {c && c.changes.length > 0 && (
        <div>
          <span className="muted">What changed:</span>
          <ul>
            {c.changes.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </div>
      )}
      {c && c.gaps.length > 0 && (
        <div>
          <span className="muted">Gaps (asked for, not in cv.yaml):</span> {c.gaps.join(" · ")}
        </div>
      )}

      {canMake && (
        <div className="post-foot">
          {c?.status === "needs_review" && !q && (
            <button className="btn" disabled={!!busy} onClick={() => confirm("Use the CV even with the warnings above?") && act("accept", () => resumeApi.cv.accept(postId, role))}>
              Use it anyway
            </button>
          )}
          <button className="linkish" disabled={!!busy} onClick={() => setNote(note === null ? "" : null)}>
            {c || q ? "Regenerate…" : "Make the CV…"}
          </button>
          <button className="linkish" disabled={!!busy} onClick={() => act("base", () => resumeApi.cv.base(postId, role))} title="cv.yaml as it is: no AI">
            {busy === "base" ? "Printing…" : "Use base"}
          </button>
        </div>
      )}
      {note !== null && (
        <form
          className="flag-form"
          onSubmit={(e) => {
            e.preventDefault();
            act("tailor", () => resumeApi.cv.tailor(postId, role, note));
          }}
        >
          <input autoFocus value={note} maxLength={300} placeholder="Optional note: e.g. lead with the AI projects" onChange={(e) => setNote(e.target.value)} />
          <button className="btn" disabled={!!busy}>
            {busy === "tailor" ? "Queuing…" : "Tailor (1 Claude run)"}
          </button>
        </form>
      )}
      {error && <div className="state-bad">{error}</div>}
    </div>
  );
}
