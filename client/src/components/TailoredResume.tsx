import { useCallback, useEffect, useState } from "react";
import { resumeApi, type ResumeEdit, type ResumeView, type TicksView } from "../lib/api";
import { AttachChoice } from "./AttachChoice";
import { TailoredCv } from "./TailoredCv";
import { TailoredResumeJa } from "./TailoredResumeJa";

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const BUSY = ["queued", "running", "waiting_jd"];
const STATE_TEXT: Record<string, string> = {
  queued: "Waiting its turn…",
  running: "Tailoring the resume…",
  waiting_jd: "Needs the full job description: open the job's page (the extension reads it), or use the base resume.",
};
const WRITER: Record<string, string> = { claude: "Claude", base: "your base resume, unchanged", you: "your edit" };

/**
 * 039: the tailored resume of one post + role: view the PDF, what changed, gaps and warnings; regenerate with a note,
 * use the base resume, edit, or accept flagged text. `refreshKey` reloads it when the caller sees a change.
 */
export function TailoredResume({ postId, role, refreshKey, onChange, download }: { postId: number; role: number; refreshKey?: string; onChange?: () => void; download?: boolean }) {
  const [view, setView] = useState<ResumeView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [edit, setEdit] = useState<ResumeEdit | null>(null);
  const [ticks, setTicks] = useState<TicksView | null>(null); // 050: which documents this job attaches
  const [ticked, setTicked] = useState(0); // bumped when the ticks change, so every box reloads

  const load = useCallback(() => resumeApi.get(postId, role).then(setView, (err) => setError(errText(err))), [postId, role]);
  useEffect(() => {
    load();
    resumeApi.ticks.get(postId, role).then(setTicks, () => null);
  }, [load, refreshKey, postId, role, ticked]);
  const childKey = `${refreshKey ?? ""}|${ticked}`;
  const state = view?.queue?.state;
  useEffect(() => {
    if (!state || !BUSY.includes(state)) return;
    const id = setInterval(load, 3000);
    return () => clearInterval(id);
  }, [state, load]);

  const act = async (name: string, fn: () => Promise<ResumeView>) => {
    setBusy(name);
    setError(null);
    try {
      setView(await fn());
      setNote(null);
      setEdit(null);
      onChange?.();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(null);
    }
  };

  if (!view) return error ? <div className="small state-bad">{error}</div> : null;
  const r = view.resume;
  const q = view.queue;
  if (!view.tailoring && !r) return null;
  const pdf = resumeApi.pdfUrl(postId, role, r?.created_at);
  // 050: the English resume box shows while it's ticked, made or on its way.
  const english = !ticks || ticks.kinds.includes("resume_en") || !!r || !!q;

  return (
    <>
    {ticks && view.tailoring && (
      <AttachChoice
        postId={postId}
        role={role}
        ticks={ticks}
        label={download ? "Prepare:" : "Attach:"}
        onSaved={(t) => {
          setTicks(t);
          setTicked((n) => n + 1);
          onChange?.();
        }}
      />
    )}
    {english && (
    <div className="tailored small">
      <div className="post-foot">
        <strong>Tailored resume</strong>
        {r && (
          <>
            <span className={r.status === "ready" ? "state-ok" : "state-warn"}>{r.status === "ready" ? "● ready" : "● check the warnings"}</span>
            <a href={pdf} target="_blank" rel="noreferrer">
              View PDF
            </a>
            {download && <a href={`${pdf}&download=1`}>Download PDF</a>}
            <span className="muted tiny">
              {r.variant} · by {WRITER[r.provider ?? ""] ?? r.provider} · {new Date(r.created_at).toLocaleString()}
            </span>
          </>
        )}
      </div>
      {q && (
        <div className={q.state === "failed" ? "state-bad" : "state-warn"}>
          {q.state === "failed" ? `Preparing failed: ${q.error}` : STATE_TEXT[q.state]}
          {r && " (the PDF above is the previous one)"}
        </div>
      )}
      {r && r.warnings.length > 0 && (
        <ul className="warnings state-warn">
          {r.warnings.map((w) => (
            <li key={w}>⚠ {w}</li>
          ))}
        </ul>
      )}
      {r && r.changes.length > 0 && (
        <div>
          <span className="muted">What changed:</span>
          <ul>
            {r.changes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </div>
      )}
      {r && r.gaps.length > 0 && (
        <div>
          <span className="muted">Gaps (asked for, not in your resume):</span> {r.gaps.join(" · ")}
        </div>
      )}
      {view.tailoring && (
        <div className="post-foot">
          {r?.status === "needs_review" && !q && (
            <button className="btn" disabled={!!busy} onClick={() => confirm("Use this resume even with the warnings above?") && act("accept", () => resumeApi.accept(postId, role))}>
              Use it anyway
            </button>
          )}
          <button className="linkish" disabled={!!busy} onClick={() => setNote(note === null ? "" : null)}>
            {r || q ? "Regenerate…" : "Tailor resume…"}
          </button>
          <button className="linkish" disabled={!!busy} onClick={() => act("base", () => resumeApi.base(postId, role))} title="Your resume.yaml variant as it is: no AI">
            {busy === "base" ? "Printing…" : "Use base resume"}
          </button>
          {r?.edit && (
            <button className="linkish" disabled={!!busy} onClick={() => setEdit(edit ? null : r.edit)}>
              {edit ? "Close editor" : "Edit"}
            </button>
          )}
        </div>
      )}
      {note !== null && (
        <form
          className="flag-form"
          onSubmit={(e) => {
            e.preventDefault();
            act("tailor", () => resumeApi.tailor(postId, role, note));
          }}
        >
          <input autoFocus value={note} maxLength={300} placeholder="Optional note: e.g. lead with the MCP server" onChange={(e) => setNote(e.target.value)} />
          <button className="btn" disabled={!!busy}>
            {busy === "tailor" ? "Queuing…" : "Tailor (1 Claude run)"}
          </button>
        </form>
      )}
      {edit && <Editor edit={edit} busy={busy === "edit"} onChange={setEdit} onSave={() => act("edit", () => resumeApi.save(postId, role, edit))} />}
      {ticks && !ticks.kinds.includes("resume_en") && <div className="muted">Not attached (unticked).</div>}
      {error && <div className="state-bad">{error}</div>}
    </div>
    )}
    {/* 049: a Japan job's 履歴書 + 職務経歴書 (nothing for other jobs) */}
    <TailoredResumeJa postId={postId} role={role} refreshKey={childKey} onChange={onChange} download={download} />
    {/* 050: another job's English CV (nothing for Japan jobs) */}
    <TailoredCv postId={postId} role={role} refreshKey={childKey} onChange={onChange} download={download} />
    </>
  );
}

function Editor({ edit, busy, onChange, onSave }: { edit: ResumeEdit; busy: boolean; onChange: (e: ResumeEdit) => void; onSave: () => void }) {
  const set = (sid: string, bid: string, patch: Partial<ResumeEdit["sections"][number]["bullets"][number]>) =>
    onChange({ ...edit, sections: edit.sections.map((s) => (s.id !== sid ? s : { ...s, bullets: s.bullets.map((b) => (b.id === bid ? { ...b, ...patch } : b)) })) });
  return (
    <div className="resume-edit">
      <label>
        <span className="muted">Profile summary</span>
        <textarea rows={4} value={edit.summary} onChange={(e) => onChange({ ...edit, summary: e.target.value })} />
      </label>
      {edit.sections.map((s) => (
        <fieldset key={s.id}>
          <legend>{s.title}</legend>
          {s.bullets.map((b) => (
            <div key={b.id} className="resume-bullet">
              <input type="checkbox" checked={b.on} onChange={(e) => set(s.id, b.id, { on: e.target.checked })} aria-label={`Show bullet ${b.id}`} />
              <textarea rows={2} value={b.text} disabled={!b.on} onChange={(e) => set(s.id, b.id, { text: e.target.value })} />
            </div>
          ))}
        </fieldset>
      ))}
      <div className="post-foot">
        <button className="btn primary" disabled={busy} onClick={onSave}>
          {busy ? "Printing…" : "Save + reprint"}
        </button>
        <span className="muted">A job or project with every box off shows its usual bullets.</span>
      </div>
    </div>
  );
}
