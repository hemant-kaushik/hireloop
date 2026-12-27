import { EmailPreview, PhoneLinks } from "../lib/format";
import { useCallback, useEffect, useRef, useState } from "react";
import { TailoredResume } from "./TailoredResume";
import { draftsApi, postsApi, resumeApi, processApi, repliesApi, sendApi, type Draft, type DraftList, type Outcome, type PostList, type ReplyCheck, type RunState, type SendStatus } from "../lib/api";
import { PostRow } from "./PostParts";

const POLL_MS = 5000;
const PAGE = 50;

// Ready (046): what Claude prepared for the jobs you approved, in three segments.
type Seg = "review" | "queue" | "done";
const SEGS: { id: Seg; label: string; empty: string }[] = [
  { id: "review", label: "To review", empty: "Nothing to review. Approve jobs in the Inbox: Claude drafts their emails here." },
  { id: "queue", label: "Queued", empty: "Nothing queued. Approved emails wait here for your send hours." },
  { id: "done", label: "Sent", empty: "Nothing sent yet." },
];
const DRAFT_BADGE: Record<string, string> = { failed: "Failed", sending: "Sending", test_sent: "Test sent", skipped: "Skipped" };

const FILL_IN = /\[FILL IN\]/i;

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

function expLabel(min: number | null, max: number | null): string | null {
  if (min === null && max === null) return null;
  if (min !== null && max !== null) return min === max ? `${min} yrs` : `${min}–${max} yrs`;
  return min !== null ? `${min}+ yrs` : `≤${max} yrs`;
}
const scoreClass = (n: number) => `score ${n >= 70 ? "hi" : n >= 45 ? "mid" : "lo"}`;

/** The job this email is for, and a link back to the post. */
function JobLine({ d }: { d: Draft }) {
  const [showPost, setShowPost] = useState(false); // 025: the whole post, as captured
  const j = d.job;
  const facts = j ? [j.company, expLabel(j.exp_min, j.exp_max), [j.location, j.work_mode].filter(Boolean).join(" · ") || null].filter(Boolean) : [];
  return (
    <div className="job">
      <div className="job-title">
        {j?.score != null && <span className={scoreClass(j.score)}>{j.score}</span>}
        <strong style={{ fontSize: 17 }}>{d.role_title ?? "Untitled role"}</strong>
      </div>
      {(facts.length > 0 || (j && j.roles > 1)) && (
        <div className="muted small">{[...facts, ...(j && j.roles > 1 ? [`1 of ${j.roles} roles in a list`] : [])].join(" · ")}</div>
      )}
      {j?.summary && <div className="small">{j.summary}</div>}
      {j && (j.tech_stack.length > 0 || j.nice_to_have.length > 0) && (
        <div className="chips">
          {j.tech_stack.map((t) => (
            <span key={t} className="chip small">
              {t}
            </span>
          ))}
          {j.nice_to_have.map((t) => (
            <span key={`n-${t}`} className="chip small nice" title="Good to have">
              + {t}
            </span>
          ))}
        </div>
      )}
      {d.apply && (
        <div className="apply-info small">
          <strong>How the post asks you to apply</strong>
          {d.apply.instructions && <div>{d.apply.instructions}</div>}
          {d.apply.subject_format && (
            <div>
              <span className="muted">Subject format:</span> <span className="mono">{d.apply.subject_format}</span>
            </div>
          )}
          {d.apply.details_requested.length > 0 && (
            <div>
              <span className="muted">Details to include:</span> {d.apply.details_requested.join(" · ")}
            </div>
          )}
        </div>
      )}
      <div className="small post-foot">
        {d.post && <span className="muted">Posted by {d.post.author ?? "unknown"}</span>}
        {d.post && <PhoneLinks phones={d.post.phones} />}
        <span className="spacer" />
        {d.post?.text && (
          <button type="button" className="linkish" onClick={() => setShowPost(!showPost)} aria-expanded={showPost}>
            {showPost ? "Hide post" : "Show full post"}
          </button>
        )}
        {d.post?.url && (
          <a href={d.post.url} target="_blank" rel="noreferrer">
            Open post
          </a>
        )}
        {j?.apply_url && (
          <a href={j.apply_url} target="_blank" rel="noreferrer">
            Apply link
          </a>
        )}
      </div>
      {showPost && d.post && <div className="post-text full-post small">{d.post.text}</div>}
    </div>
  );
}

/** One editable draft: To, resume, subject, body; Save / Approve / Reject / Regenerate. */
function DraftEditor({ d, resumes, tailoring, onChange }: { d: Draft; resumes: DraftList["resumes"]; tailoring: boolean; onChange: () => void }) {
  const [to, setTo] = useState(d.to_email);
  const [subject, setSubject] = useState(d.subject);
  const [body, setBody] = useState(d.body);
  const [hintOpen, setHintOpen] = useState(false);
  const [hint, setHint] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dirty = to !== d.to_email || subject !== d.subject || body !== d.body;
  // 050: the server's text as last shown, so a change made by the server (e.g. the attachment sentence after a tick)
  // isn't mistaken for your edit.
  const shown = useRef({ to: d.to_email, subject: d.subject, body: d.body });
  const edited = to !== shown.current.to || subject !== shown.current.subject || body !== shown.current.body;
  const needsDetails = FILL_IN.test(`${subject}\n${body}`); // 023: approve stays off until every [FILL IN] is replaced
  const attaches = d.resume_mode === "attach" && d.kind === "email"; // 039: …and until the PDF is ready
  const noPdf = attaches && (!!d.tailored?.queue || d.tailored?.resume?.status !== "ready");

  // Take the server's version when it changes, unless you're in the middle of an edit.
  useEffect(() => {
    if (edited) return;
    shown.current = { to: d.to_email, subject: d.subject, body: d.body };
    setTo(d.to_email);
    setSubject(d.subject);
    setBody(d.body);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.id, d.updated_at, d.resume_mode]);

  /** Runs an action; if it returns the updated draft, show the server's text (drops local edits it already saved). */
  const act = async (name: string, fn: () => Promise<{ draft: Draft } | void>) => {
    setBusy(name);
    setError(null);
    try {
      const r = await fn();
      if (r) {
        shown.current = { to: r.draft.to_email, subject: r.draft.subject, body: r.draft.body };
        setTo(r.draft.to_email);
        setSubject(r.draft.subject);
        setBody(r.draft.body);
      }
      onChange();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(null);
    }
  };
  const fields = { to_email: to, subject, body };
  const save = () => act("save", () => draftsApi.save(d.id, fields));
  const approve = () =>
    act("approve", async () => {
      if (dirty) await draftsApi.save(d.id, fields);
      return draftsApi.approve(d.id);
    });
  const setResume = (resume: string) => act("resume", () => draftsApi.save(d.id, dirty ? { ...fields, resume } : { resume }));
  const regenerate = () => {
    if ((dirty || d.edited) && !confirm("Regenerating replaces your edits to this email. Continue?")) return;
    act("regenerate", async () => {
      const r = await draftsApi.regenerate(d.id, hint);
      setHintOpen(false);
      setHint("");
      return r;
    });
  };

  return (
    <div className="draft-form">
      <div className="draft-fields">
        <label className="small">
          <span className="muted">To</span>
          <input className="mono" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        <label className="small">
          <span className="muted">Resume</span>
          <select value={d.resume ?? ""} onChange={(e) => setResume(e.target.value)} disabled={!!busy}>
            {!resumes.some((r) => r.name === d.resume) && <option value={d.resume ?? ""}>{d.resume ?? "—"}</option>}
            {resumes.map((r) => (
              <option key={r.name} value={r.name}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="small">
        <span className="muted">Subject</span>
        <input value={subject} onChange={(e) => setSubject(e.target.value)} />
      </label>
      <label className="small">
        <span className="muted">
          Email {d.edited || dirty ? "(edited)" : ""}
        </span>
        <textarea value={body} rows={Math.min(30, Math.max(12, body.split("\n").length + 1))} onChange={(e) => setBody(e.target.value)} />
      </label>
      <details className="small preview">
        <summary className="muted">Preview as sent (**text** shows bold)</summary>
        <EmailPreview body={body} />
      </details>

      {attaches && <TailoredResume key={`${d.post_id}-${d.role_index}`} postId={d.post_id} role={d.role_index} refreshKey={JSON.stringify(d.tailored)} onChange={() => {
            setError(null); // 050: an old "check the warnings" message goes once you act on the documents
            onChange();
          }} />}
      {d.kind === "followup" && d.attached.length > 0 && (
        <div className="small">
          📎 Attaches the same {d.attached.length > 1 ? "files" : "resume"} as the first email:{" "}
          {d.attached.map((name, i) => (
            <span key={name}>
              {i > 0 && " · "}
              <a href={`/api/drafts/${d.id}/attachment?i=${i}`} target="_blank" rel="noreferrer">
                {name}
              </a>
            </span>
          ))}
        </div>
      )}
      {tailoring && d.kind === "email" && d.resume_mode === "link" && (
        <div className="small">
          <span className="state-warn">This email links your resume.</span>{" "}
          <button type="button" className="linkish" disabled={!!busy || dirty} title={dirty ? "Save your edits first" : undefined} onClick={() => act("attach", async () => void (await resumeApi.tailor(d.post_id, d.role_index, "")))}>
            Attach a tailored PDF instead
          </button>
        </div>
      )}

      {d.warnings.length > 0 && !d.edited && (
        <ul className="warnings small state-warn">
          {d.warnings.map((w) => (
            <li key={w}>⚠ {w}</li>
          ))}
        </ul>
      )}

      {needsDetails && (
        <div className="reason small state-warn">
          <strong>Needs details:</strong> replace each <span className="mono">[FILL IN]</span> with your answer, then Save. To fill them
          automatically next time, add them under <span className="mono">details:</span> in <a href="#/settings">email.yaml</a>.
        </div>
      )}

      <div className="post-foot small">
        <button className="btn primary" onClick={approve} disabled={!!busy || needsDetails || noPdf} data-hotkey="approve" title={needsDetails ? "Replace every [FILL IN] first" : noPdf ? "The tailored resume isn't ready" : undefined}>
          {busy === "approve" ? "Approving…" : dirty ? "Save + approve" : "Approve"}
        </button>
        {dirty && (
          <button className="btn" onClick={save} disabled={!!busy}>
            {busy === "save" ? "Saving…" : "Save"}
          </button>
        )}
        <button className="btn" onClick={() => act("reject", () => draftsApi.reject(d.id))} disabled={!!busy} data-hotkey="reject">
          Reject
        </button>
        {d.kind !== "followup" && (
          <button className="linkish" onClick={() => setHintOpen(!hintOpen)} disabled={!!busy}>
          Regenerate…
        </button>
        )}
        <span className="spacer" />
        <span className="tiny muted">
          {d.provider ? `written by ${d.provider}` : ""}
          {d.hint ? ` · hint: “${d.hint}”` : ""}
        </span>
      </div>
      {hintOpen && (
        <form
          className="flag-form small"
          onSubmit={(e) => {
            e.preventDefault();
            regenerate();
          }}
        >
          <input autoFocus value={hint} maxLength={300} placeholder="Optional: e.g. shorter, mention my RAG chatbot" onChange={(e) => setHint(e.target.value)} />
          <button className="btn" disabled={!!busy}>
            {busy === "regenerate" ? (d.job?.stale ? "Re-reading the post + writing…" : "Writing…") : d.job?.stale ? "Re-read the post + regenerate (2 LLM calls)" : "Regenerate (1 LLM call)"}
          </button>
        </form>
      )}
      {error && <div className="small state-bad">{error}</div>}
    </div>
  );
}

/** Other roles in the same job list that fit you: draft one if it goes to a different address. */
function OtherRoles({ d, onChange }: { d: Draft; onChange: () => void }) {
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!d.other_roles.length) return null;
  const draft = async (index: number) => {
    setBusy(index);
    setError(null);
    try {
      await draftsApi.create(d.post_id, index);
      onChange();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="small">
      <div className="muted">Other roles in this post that fit you:</div>
      <ul className="other-roles">
        {d.other_roles.map((r) => (
          <li key={r.index}>
            {r.score != null && <span className={scoreClass(r.score)}>{r.score}</span>} <strong>{r.title ?? "Untitled role"}</strong>{" "}
            <span className="mono muted">{r.emails.join(", ") || "no email"}</span>{" "}
            {r.draft ? (
              <span className="badge">draft {r.draft.status}</span>
            ) : r.same_email ? (
              <span className="muted">same address: mention it in this email instead</span>
            ) : r.emails.length ? (
              <button className="linkish" onClick={() => draft(r.index)} disabled={busy !== null}>
                {busy === r.index ? "Drafting…" : "Draft this role (1 LLM call)"}
              </button>
            ) : (
              <span className="muted">apply manually</span>
            )}
          </li>
        ))}
      </ul>
      {error && <div className="state-bad">{error}</div>}
    </div>
  );
}

const fmt = (ms: number | null) => (ms ? new Date(ms).toLocaleString() : "");

const KIND_LABEL = { reply: "reply", auto: "auto-reply", bounce: "bounced" } as const;
const OUTCOMES: { id: Outcome; label: string }[] = [
  { id: "interview", label: "Interview" },
  { id: "rejected", label: "Rejected" },
  { id: "other", label: "Other" },
  { id: "bounced", label: "Bounced" },
];

/** Replies found by "Check now" (014), and your outcome tag. Sent emails only. */
function RepliesBlock({ d, onChange }: { d: Draft; onChange: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const set = (v: string) =>
    draftsApi
      .setOutcome(d.id, (v || null) as Outcome | null)
      .then(onChange)
      .catch((err) => setError(errText(err)));
  return (
    <div className="replies small">
      {d.replies.length === 0 ? (
        <div className="muted">No reply found yet. Use “Check now” above.</div>
      ) : (
        d.replies.map((r) => (
          <div key={r.id} className={`reply kind-${r.kind}`}>
            <div>
              <span className={`badge reply-${r.kind}`}>{KIND_LABEL[r.kind]}</span> <strong>{r.from_name ?? r.from_email}</strong>{" "}
              <span className="muted mono">{r.from_name ? r.from_email : ""}</span> <span className="muted">· {fmt(r.received_at)}</span>
            </div>
            {r.snippet && <div className="post-text">{r.snippet}</div>}
          </div>
        ))
      )}
      <label className="outcome">
        <span className="muted">Outcome</span>
        <select value={d.outcome ?? ""} onChange={(e) => set(e.target.value)}>
          <option value="">—</option>
          {OUTCOMES.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      {error && <div className="state-bad">{error}</div>}
    </div>
  );
}

/** "Check now": reads Gmail (read-only) for replies to sent emails. Only when you click. */
function RepliesBar({ onChange }: { onChange: () => void }) {
  const [last, setLast] = useState<ReplyCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    repliesApi.status().then((r) => setLast(r.last), () => null);
  }, []);
  const check = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await repliesApi.check();
      setLast(r.result);
      onChange();
    } catch (err) {
      setError(errText(err));
      repliesApi.status().then((r) => setLast(r.last), () => null);
    } finally {
      setBusy(false);
    }
  };
  const f = last?.found;
  return (
    <div className="process-row small">
      <strong>Replies</strong>
      <span className="muted">
        {!last
          ? "Not checked yet."
          : `Last checked ${fmt(last.at)} · ${last.checked} sent email${last.checked === 1 ? "" : "s"} · ${
              last.error ? "failed" : f && f.reply + f.auto + f.bounce ? `new: ${f.reply} repl${f.reply === 1 ? "y" : "ies"}, ${f.auto} auto-repl${f.auto === 1 ? "y" : "ies"}, ${f.bounce} bounce${f.bounce === 1 ? "" : "s"}` : "nothing new"
            }`}
      </span>
      <span className="spacer" />
      <button className="btn" onClick={check} disabled={busy} title="Reads your Gmail read-only, only messages connected to emails HireLoop sent">
        {busy ? "Checking…" : "Check now"}
      </button>
      {error && <div className="state-bad" style={{ flexBasis: "100%" }}>{error}</div>}
    </div>
  );
}

/** Everything except "To review": read-only, with the actions that status allows. */
function DraftReadOnly({ d, onChange }: { d: Draft; onChange: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = (fn: () => Promise<unknown>, ask?: string) => {
    if (ask && !confirm(ask)) return;
    setBusy(true);
    setError(null);
    fn()
      .then(onChange)
      .catch((err) => setError(errText(err)))
      .finally(() => setBusy(false));
  };
  const interrupted = d.status === "failed" && /stopped while sending/.test(d.error ?? "");
  return (
    <div className="draft-form">
      <div className="small">
        <span className="muted">To</span> <span className="mono">{d.to_email}</span>
        {d.resume && d.resume_mode === "link" && <span className="muted"> · resume: {d.resume} (link)</span>}
        {d.attached.length > 0 && (
          <span>
            {" "}
            · 📎{" "}
            {d.attached.map((name, i) => (
              <span key={name}>
                {i > 0 && " · "}
                <a href={`/api/drafts/${d.id}/attachment?i=${i}`} target="_blank" rel="noreferrer">
                  {name}
                </a>
              </span>
            ))}
          </span>
        )}
        {d.status === "approved" && d.approved_at && <span className="muted"> · approved {fmt(d.approved_at)}</span>}
        {(d.status === "sent" || d.status === "test_sent") && <span className="muted"> · {d.status === "sent" ? "sent" : "test sent to you"} {fmt(d.sent_at)}</span>}
      </div>
      {d.status === "rejected" && d.skip_reason && (
        <div className="reason small">
          <strong>Rejected automatically:</strong> {d.skip_reason}
        </div>
      )}
      {d.status === "skipped" ? (
        <div className="reason small">
          <strong>Skipped:</strong> {d.skip_reason}
        </div>
      ) : (
        <>
          {d.error && (
            <div className={`reason small ${d.status === "failed" ? "state-bad" : "state-warn"}`}>
              <strong>{d.status === "failed" ? "Failed" : "Last try failed, will retry"}:</strong> {d.error}
            </div>
          )}
          <div>
            <strong>{d.subject}</strong>
          </div>
          <EmailPreview body={d.body} />
        </>
      )}
      {d.status === "sent" && <RepliesBlock d={d} onChange={onChange} />}
      <div className="post-foot small">
        {d.status === "approved" && <span className="muted">In the send queue.</span>}
        {d.status === "sending" && <span className="muted">Sending now…</span>}
        {d.status === "sent" && !d.replied_at && <span className="state-ok">✓ Sent from your Gmail (see your Sent folder).</span>}
        {d.status === "sent" && d.replied_at && <span className="state-ok">✓ Replied {fmt(d.replied_at)}</span>}
        <span className="spacer" />
        {d.status === "test_sent" && (
          <button
            className="btn primary"
            disabled={busy}
            onClick={() => run(() => draftsApi.sendReal(d.id), "Queue this email to HR? (If dry_run is still true in preferences.yaml, it goes to you again.)")}
          >
            Send for real
          </button>
        )}
        {d.status === "failed" && (
          <button
            className="btn primary"
            disabled={busy}
            onClick={() => run(() => draftsApi.retry(d.id), interrupted ? "Check your Gmail Sent folder first: if this email is there, it was already sent. Send it again?" : undefined)}
          >
            Retry
          </button>
        )}
        {d.status === "failed" && (
          <button className="btn" disabled={busy} onClick={() => run(() => draftsApi.reject(d.id))}>
            Reject
          </button>
        )}
        {["approved", "rejected", "failed", "test_sent"].includes(d.status) && (
          <button className="btn" disabled={busy} onClick={() => run(() => draftsApi.reopen(d.id))}>
            Back to review
          </button>
        )}
      </div>
      {error && <div className="small state-bad">{error}</div>}
    </div>
  );
}

/** Gmail sender: what it's doing, why it's waiting, Pause/Resume, test email. */
function SendPanel() {
  const [st, setSt] = useState<SendStatus | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => sendApi.status().then(setSt, () => null), []);
  useEffect(() => {
    load();
    const id = setInterval(load, POLL_MS);
    return () => clearInterval(id);
  }, [load]);
  if (!st) return null;
  const act = (fn: () => Promise<unknown>, done?: (r: unknown) => string) => {
    setBusy(true);
    setMsg(null);
    fn()
      .then((r) => {
        if (done) setMsg(done(r));
        load();
      })
      .catch((err) => setMsg(errText(err)))
      .finally(() => setBusy(false));
  };
  const w = st.window;
  const state = !st.configured || !st.fromOk ? "bad" : st.paused ? "warn" : "ok";
  return (
    <section className="card process">
      <div className="process-row">
        <span className={`dot ${state}`} aria-hidden />
        <strong>Sending</strong>
        <span className="small">
          {st.dryRun ? <span className="state-warn">Dry run: emails go to you ({st.gmailUser ?? "GMAIL_USER"}), not HR</span> : <span className="state-ok">Live: emails go to HR</span>}
          <span className="muted">
            {" "}
            · {st.sentToday}/{st.cap} today · {st.queued} queued
            {w && ` · ${w.days.join(", ")} ${w.hours[0]}–${w.hours[1]} (${w.timezone})`}
          </span>
        </span>
        <span className="spacer" />
        {st.configured && (
          <button className="btn" disabled={busy} onClick={() => act(st.paused ? sendApi.resume : sendApi.pause)}>
            {st.paused ? "Resume" : "Pause"}
          </button>
        )}
        {st.configured && (
          <button className="btn" disabled={busy} onClick={() => act(sendApi.test, (r) => `Test email sent to ${(r as { to: string }).to}. Check your inbox.`)}>
            Send test email
          </button>
        )}
      </div>
      {!st.configured && !st.blocker && (
        <div className="small state-warn">Gmail isn't set up: add GMAIL_USER and GMAIL_APP_PASSWORD to server/.env, then restart npm run dev.</div>
      )}
      {st.configured && !st.fromOk && !st.blocker && (
        <div className="small state-warn">
          GMAIL_USER ({st.gmailUser}) must be the Email in profile.md ({st.profileEmail ?? "none"}).
        </div>
      )}
      {st.blocker && <div className="small state-warn">{st.blocker}</div>}
      {!st.blocker && st.queued > 0 && <div className="small muted">Next email goes out within a minute.</div>}
      {st.lastError && !st.paused && <div className="small state-bad">Last error: {st.lastError}</div>}
      {msg && <div className="small">{msg}</div>}
    </section>
  );
}

/** 046: approved jobs with no email to send (apply yourself, or call), or the ones you marked done. */
function ManualJobs({ view, title, hint }: { view: "ready_manual" | "done_manual"; title: string; hint: string }) {
  const [data, setData] = useState<PostList | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const load = useCallback(() => postsApi.list({ status: view, limit }).then(setData, () => null), [view, limit]);
  useEffect(() => {
    load();
    const id = setInterval(load, POLL_MS);
    return () => clearInterval(id);
  }, [load]);
  if (!data || data.total === 0) return null;
  return (
    <section className="card rows" aria-label={title}>
      <div className="card-head" style={{ padding: "14px 20px 4px" }}>
        <h2>
          {title} <span className="count">{data.total}</span>
        </h2>
        <span className="muted small">{hint}</span>
      </div>
      {data.posts.map((p) => (
        <PostRow key={p.id} post={p} open={openId === p.id} onToggle={() => setOpenId(openId === p.id ? null : p.id)} onChange={load} />
      ))}
      {data.total > data.posts.length && (
        <button className="more" onClick={() => setLimit(limit + PAGE)}>
          Show more ({data.total - data.posts.length} left)
        </button>
      )}
    </section>
  );
}

export function ReadyPage() {
  const [seg, setSeg] = useState<Seg>("review");
  const [data, setData] = useState<DraftList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [run, setRun] = useState<RunState | null>(null);
  const [runMsg, setRunMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await draftsApi.list(seg);
      setData(d);
      setError(null);
    } catch (err) {
      setError(errText(err));
    }
  }, [seg]);

  useEffect(() => {
    load();
    const id = setInterval(load, POLL_MS);
    return () => clearInterval(id);
  }, [load]);

  // Progress of "Draft them" (it runs as a Process run on the server).
  useEffect(() => {
    if (!run?.running) return;
    const id = setInterval(async () => {
      const r = await processApi.status().catch(() => null);
      if (!r) return;
      setRun(r.state);
      load();
      if (!r.state.running) {
        const parts = Object.entries(r.state.counts).map(([k, v]) => `${v} ${k.replace(/_/g, " ")}`);
        setRunMsg(`Done${parts.length ? `: ${parts.join(", ")}` : ""}.${r.state.stoppedReason ? ` ${r.state.stoppedReason}` : r.state.lastError ? ` ${r.state.lastError}` : ""}`);
      }
    }, 1000);
    return () => clearInterval(id);
  }, [run?.running, load]);

  const draftAll = async () => {
    setRunMsg(null);
    try {
      const r = await draftsApi.run();
      setRun(r.state);
    } catch (err) {
      setRunMsg(errText(err));
    }
  };

  const counts = data?.counts ?? {};
  const settingsOk = data?.settings.state === "ok";
  const running = !!run?.running;

  // Two-pane review (019): the selected draft stays selected across reloads; falls back to the first one.
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const list = data?.drafts ?? [];
  const selected = list.find((d) => d.id === selectedId) ?? list[0] ?? null;
  const move = useCallback(
    (step: number) => {
      if (!list.length) return;
      const i = Math.max(0, list.findIndex((d) => d.id === selected?.id));
      const next = list[Math.min(list.length - 1, Math.max(0, i + step))];
      setSelectedId(next.id);
      document.getElementById(`draft-item-${next.id}`)?.scrollIntoView({ block: "nearest" });
    },
    [list, selected?.id],
  );
  // Keyboard: J/K next/previous, A approve, R reject. Ignored while typing in a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.altKey || (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)))) return;
      const k = e.key.toLowerCase();
      if (k === "j") move(1);
      else if (k === "k") move(-1);
      else if (k === "a" || k === "r") {
        const btn = document.querySelector<HTMLButtonElement>(`.pane-detail [data-hotkey="${k === "a" ? "approve" : "reject"}"]`);
        if (btn && !btn.disabled) btn.click();
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [move]);

  const segInfo = SEGS.find((x) => x.id === seg)!;
  return (
    <div className="main">
      <header className="page-head">
        <div>
          <h1>Ready</h1>
          <p>What Claude prepared for the jobs you approved. Check it, then send: approved emails go out in your send hours.</p>
        </div>
        {seg === "review" && (
          <span className="kbd-hint">
            <kbd>J</kbd>/<kbd>K</kbd> next · <kbd>A</kbd> approve · <kbd>R</kbd> reject
          </span>
        )}
      </header>

      <div className="segments" role="tablist" aria-label="Ready">
        {SEGS.map((x) => (
          <button
            key={x.id}
            role="tab"
            aria-selected={seg === x.id}
            className={`seg ${seg === x.id ? "active" : ""}`}
            onClick={() => {
              setSeg(x.id);
              setSelectedId(null);
            }}
          >
            {x.label} <span className="count">{counts[x.id] ?? 0}</span>
          </button>
        ))}
      </div>

      {seg === "queue" && <SendPanel />}
      {seg === "done" && (
        <section className="card process">
          <RepliesBar onChange={load} />
        </section>
      )}
      {seg === "review" && data && (data.pending > 0 || data.linking > 0 || !settingsOk || data.settings.warnings.length > 0 || runMsg) && (
        <section className="card process">
          <div className="process-row">
            {data.pending > 0 && (
              <button className="btn primary" onClick={draftAll} disabled={running || !settingsOk}>
                {running ? `Drafting ${run!.done}/${run!.total}…` : `Draft them (${data.pending} Claude run${data.pending === 1 ? "" : "s"})`}
              </button>
            )}
            {data.linking > 0 && (
              <button
                className="btn"
                onClick={() =>
                  confirm(`Switch ${data.linking} email(s) in To review from the resume link to a tailored PDF? (${data.linking} Claude run(s)). Queued and sent emails aren't touched.`) &&
                  resumeApi.attachAll().then(load, (err) => setRunMsg(errText(err)))
                }
              >
                Tailor resumes for {data.linking} email{data.linking === 1 ? "" : "s"}
              </button>
            )}
            <span className="muted small">
              {data.pending > 0 ? `${data.pending} approved job${data.pending === 1 ? "" : "s"} still waiting for a draft. ` : ""}
              {data.from && (
                <>
                  From: <span className="mono">{data.from}</span>
                </>
              )}
            </span>
          </div>
          {!settingsOk && (
            <div className="small state-warn">
              ⚠ <span className="mono">profile/email.yaml</span> is {data.settings.state}
              {data.settings.reason ? `: ${data.settings.reason}` : ""} <a href="#/settings">Open Settings → Email</a>
            </div>
          )}
          {data.settings.warnings.map((w) => (
            <div key={w} className="small state-warn">
              ⚠ {w}
            </div>
          ))}
          {runMsg && <div className="small">{runMsg}</div>}
        </section>
      )}

      {error && <div className="card state-bad small">Could not load: {error}. Is the API running?</div>}
      {data && list.length === 0 && <section className="card muted small">{segInfo.empty}</section>}

      {data && list.length > 0 && selected && (
        <div className="panes">
          <nav className="card pane-list" aria-label={segInfo.label}>
            {list.map((d) => {
              const needs = d.status === "drafted" && FILL_IN.test(`${d.subject}\n${d.body}`);
              return (
                <button
                  key={d.id}
                  id={`draft-item-${d.id}`}
                  type="button"
                  className={`pane-item ${d.id === selected.id ? "selected" : ""}`}
                  aria-pressed={d.id === selected.id}
                  onClick={() => setSelectedId(d.id)}
                >
                  <span className={`score-box ${(d.job?.score ?? 0) >= 80 ? "hi" : ""}`} style={{ width: 38, height: 38, fontSize: 14 }}>
                    {d.kind === "followup" ? "↩" : (d.job?.score ?? "–")}
                  </span>
                  <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                    <span className="t">{d.role_title ?? "Untitled role"}</span>
                    <span className="s">{[d.job?.company, d.job?.location].filter(Boolean).join(" · ") || d.to_email}</span>
                    <span className="pane-badges">
                      {d.kind === "followup" && <span className="badge followup">Follow-up</span>}
                      {needs && <span className="badge warn">Needs details</span>}
                      {DRAFT_BADGE[d.status] && <span className={`badge draft-${d.status}`}>{DRAFT_BADGE[d.status]}</span>}
                      {d.outcome ? <span className="badge ok">{d.outcome.replace(/_/g, " ")}</span> : d.replied_at && <span className="badge ok">Replied</span>}
                    </span>
                  </span>
                </button>
              );
            })}
          </nav>
          <article key={selected.id} className="card post pane-detail">
            {selected.kind === "followup" && (
              <div className="followup-note small">
                <span className="badge followup">Follow-up</span> to your email of {selected.parent?.sent_at ? new Date(selected.parent.sent_at).toLocaleDateString() : "?"}
                {selected.parent && !selected.parent.replied_at ? " (no reply yet)" : ""} · sent in the same Gmail thread, from your template
              </div>
            )}
            <JobLine d={selected} />
            {selected.status === "drafted" ? <DraftEditor d={selected} resumes={data.resumes} tailoring={!!data?.tailoring} onChange={load} /> : <DraftReadOnly d={selected} onChange={load} />}
            {selected.status === "drafted" && selected.kind !== "followup" && <OtherRoles d={selected} onChange={load} />}
          </article>
        </div>
      )}

      {seg === "review" && <ManualJobs view="ready_manual" title="Apply yourself / Call" hint="Approved jobs with no email to send. Mark each one done when you've applied or called." />}
      {seg === "done" && <ManualJobs view="done_manual" title="Applied / called yourself" hint="Undo on a job puts it back in To review." />}
    </div>
  );
}
