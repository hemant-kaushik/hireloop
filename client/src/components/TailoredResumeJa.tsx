import { useCallback, useEffect, useState } from "react";
import { resumeApi, type JaKind, type JaTexts, type ResumeJaView } from "../lib/api";

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const KINDS: { kind: JaKind; title: string }[] = [
  { kind: "rirekisho", title: "履歴書" },
  { kind: "shokumu", title: "職務経歴書" },
];
const WRITER: Record<string, string> = { claude: "Claude", base: "your resume_ja.yaml, unchanged" };
const STATE_TEXT: Record<string, string> = { queued: "Waiting its turn…", running: "Tailoring the 履歴書 and 職務経歴書…" };

/**
 * 049: the Japanese 履歴書 + 職務経歴書 of one Japan job, under the English tailored resume. Shows nothing for other
 * jobs. The texts can be read in English (Claude's translation, for you only; never printed).
 */
export function TailoredResumeJa({ postId, role, refreshKey, onChange, download }: { postId: number; role: number; refreshKey?: string; onChange?: () => void; download?: boolean }) {
  const [view, setView] = useState<ResumeJaView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [english, setEnglish] = useState(false);

  const load = useCallback(() => resumeApi.ja.get(postId, role).then(setView, (err) => setError(errText(err))), [postId, role]);
  useEffect(() => {
    load();
  }, [load, refreshKey]);
  const state = view?.queue?.state;
  useEffect(() => {
    if (state !== "queued" && state !== "running") return;
    const id = setInterval(load, 3000);
    return () => clearInterval(id);
  }, [state, load]);

  const act = async (name: string, fn: () => Promise<ResumeJaView>) => {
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

  if (!view?.japan) return error ? <div className="small state-bad">{error}</div> : null;
  const d = view.docs;
  const q = view.queue;
  const canMake = view.tailoring && view.ready;

  return (
    <div className="tailored small">
      <div className="post-foot">
        <strong>Japanese documents</strong>
        <span className="badge">🇯🇵 Japan</span>
        {d && (
          <>
            <span className={d.status === "ready" ? "state-ok" : "state-warn"}>{d.status === "ready" ? "● ready" : "● check the warnings"}</span>
            {KINDS.map(({ kind, title }) => {
              const url = resumeApi.ja.pdfUrl(postId, role, kind, d.created_at);
              return (
                <span key={kind}>
                  <a href={url} target="_blank" rel="noreferrer">
                    {title} PDF
                  </a>
                  <span className="muted tiny"> ({d.pages[kind]} p.)</span>
                  {download && (
                    <>
                      {" "}
                      <a href={`${url}&download=1`}>Download</a>
                    </>
                  )}
                </span>
              );
            })}
            <span className="muted tiny">
              by {WRITER[d.provider ?? ""] ?? d.provider} · {new Date(d.created_at).toLocaleString()}
            </span>
          </>
        )}
      </div>

      {!d && !q && !view.wanted && (
        <div className="state-warn">
          {view.ready
            ? "No Japanese documents for this job yet: only the English resume goes with it."
            : "Japanese resume not ready (Settings → Profile → Japanese resume): only the English resume goes with this job."}
        </div>
      )}
      {q && (
        <div className={q.state === "failed" ? "state-bad" : "state-warn"}>
          {q.state === "failed" ? `Preparing failed: ${q.error}` : STATE_TEXT[q.state]}
          {d && " (the PDFs above are the previous ones)"}
        </div>
      )}

      {d && d.warnings.length > 0 && (
        <ul className="warnings state-warn">
          {d.warnings.map((w) => (
            <li key={w}>⚠ {w}</li>
          ))}
        </ul>
      )}
      {d && (
        <details>
          <summary className="muted">
            The tailored texts{" "}
            {d.en && (
              <button
                type="button"
                className="linkish"
                onClick={(e) => {
                  e.preventDefault();
                  setEnglish(!english);
                }}
              >
                {english ? "日本語" : "English"}
              </button>
            )}
          </summary>
          <Texts t={english && d.en ? d.en : d.texts} english={english} />
        </details>
      )}
      {d && d.changes.length > 0 && (
        <div>
          <span className="muted">What changed:</span>
          <ul>
            {d.changes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </div>
      )}
      {d && d.gaps.length > 0 && (
        <div>
          <span className="muted">Gaps (asked for, not in resume_ja.yaml):</span> {d.gaps.join(" · ")}
        </div>
      )}

      {canMake && (
        <div className="post-foot">
          {d?.status === "needs_review" && !q && (
            <button className="btn" disabled={!!busy} onClick={() => confirm("Use the Japanese documents even with the warnings above?") && act("accept", () => resumeApi.ja.accept(postId, role))}>
              Use it anyway
            </button>
          )}
          <button className="linkish" disabled={!!busy} onClick={() => setNote(note === null ? "" : null)}>
            {d || q ? "Regenerate…" : "Make Japanese documents…"}
          </button>
          <button className="linkish" disabled={!!busy} onClick={() => act("base", () => resumeApi.ja.base(postId, role))} title="resume_ja.yaml as it is: no AI">
            {busy === "base" ? "Printing…" : "Use base"}
          </button>
        </div>
      )}
      {note !== null && (
        <form
          className="flag-form"
          onSubmit={(e) => {
            e.preventDefault();
            act("tailor", () => resumeApi.ja.tailor(postId, role, note));
          }}
        >
          <input autoFocus value={note} maxLength={300} placeholder="Optional note: e.g. バックエンドの経験を強調" onChange={(e) => setNote(e.target.value)} />
          <button className="btn" disabled={!!busy}>
            {busy === "tailor" ? "Queuing…" : "Tailor (1 Claude run)"}
          </button>
        </form>
      )}
      {error && <div className="state-bad">{error}</div>}
    </div>
  );
}

function Texts({ t, english }: { t: Partial<JaTexts>; english: boolean }) {
  const label = (ja: string, en: string) => <div className="muted">{english ? en : ja}</div>;
  const list = (xs?: string[]) => (xs?.length ? <ul>{xs.map((x) => <li key={x}>{x}</li>)}</ul> : null);
  return (
    <div lang={english ? "en" : "ja"} className="ja-texts">
      {t.motivation && (
        <>
          {label("志望動機", "Motivation")}
          <p>{t.motivation}</p>
        </>
      )}
      {t.pr && (
        <>
          {label("自己PR（履歴書）", "Self-PR (rirekisho)")}
          <p>{t.pr}</p>
        </>
      )}
      {!!t.pr_highlights?.length && (
        <>
          {label("主な実績（履歴書）", "Highlights (rirekisho)")}
          {list(t.pr_highlights)}
        </>
      )}
      {t.summary && (
        <>
          {label("職務要約", "Career summary")}
          <p>{t.summary}</p>
        </>
      )}
      {!!t.highlights?.length && (
        <>
          {label("主な実績（職務経歴書）", "Highlights (shokumu keirekisho)")}
          {list(t.highlights)}
        </>
      )}
      {t.self_pr?.map((x) => (
        <div key={x.title}>
          {label("自己PR", "Self-PR")}
          <strong>{x.title}</strong>
          <p>{x.text}</p>
        </div>
      ))}
    </div>
  );
}
