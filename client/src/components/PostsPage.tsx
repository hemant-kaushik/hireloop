import { useCallback, useEffect, useState } from "react";
import { TailoredResume } from "./TailoredResume";
import { postsApi, type Country, type Job, type JobRole, type Post, type PostEvent, type PostList } from "../lib/api";
import { PhoneLinks } from "../lib/format";
import { ProcessBar } from "./ProcessBar";
import { FetchJobsButton } from "./SourcesCard";

const POLL_MS = 5000;
const PAGE = 50;

// Fixed tabs; any other status shows up automatically via counts, with a label from STATUS_LABEL.
// "flagged" is not a status: it lists posts you marked "Wrong?".
const TABS: { id: string; label: string }[] = [
  { id: "all", label: "All" },
  { id: "new", label: "New" },
  { id: "to_approve", label: "To approve" }, // 031: every job you can still approve, best score first; tick many at once
  // 025: Matched / Phone / Contract hold posts you haven't decided on. Accept → Accepted (email drafted) → ✉ Emailed.
  { id: "matched", label: "Matched" },
  { id: "phone", label: "📞 Phone" }, // 022: fits and has an HR phone (call; email too if there is one)
  { id: "contract", label: "Contract" }, // 025: fits, but a contract / freelance job
  { id: "accepted", label: "Accepted" }, // 025: you accepted it; its email is in Drafts
  { id: "mobile", label: "📱 Mobile" }, // 026: accepted phone-only posts: call them
  { id: "emailed", label: "✉ Emailed" }, // 024: its email is queued, sent or already done
  { id: "rejected", label: "Rejected" }, // 025: you rejected the post or its email
  { id: "no_email", label: "Apply manually" },
  { id: "applied", label: "✓ Applied" }, // 024: Apply-manually posts you marked applied
  { id: "filtered_out", label: "Filtered out" }, // 026: every dropped post: pre-filter, blocked, not a job, your rules
  { id: "flagged", label: "Flagged" },
];
const SORT_BY_SCORE = new Set(["matched", "no_email", "phone", "contract", "to_approve"]);
const SOURCE_LABEL: Record<string, string> = {
  feed: "LinkedIn", search: "LinkedIn", profile: "LinkedIn", other: "LinkedIn",
  greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", serpapi: "Google Jobs",
  naukri: "Naukri", indeed: "Indeed", wellfound: "Wellfound", instahyre: "Instahyre", // 033: read by the extension
  japandev: "Japan Dev", tokyodev: "TokyoDev", // 040
};
/** 032: fetched by the server from a job board, or (033) read by the extension on a job site: not a LinkedIn post. */
const JOB_BOARD = new Set(["greenhouse", "lever", "ashby", "serpapi", "naukri", "indeed", "wellfound", "instahyre", "japandev", "tokyodev"]);
/** 033: job sites the extension reads; a search card there is a snippet until you open the job. */
const JOB_SITE = new Set(["naukri", "indeed", "wellfound", "instahyre", "tokyodev"]);
const linksOf = (p: Post): { source: string; url: string | null }[] => {
  try {
    return JSON.parse(p.source_links ?? "[]");
  } catch {
    return [];
  }
};
/** Statuses whose card shows the extracted job (others were dropped before or without extraction). */
const SHOWS_JOB = new Set(["matched", "no_email", "phone", "contract", "filtered_out"]);
/** Statuses that can be re-run through the LLM from the card. */
const CAN_REEXTRACT = new Set(["matched", "no_email", "phone", "contract", "filtered_out", "not_job", "error"]);
/** 025: statuses you can Accept (an email gets drafted) or Reject. Apply-manually jobs can be accepted too (no
 *  email to draft). */
const CAN_ACCEPT = new Set(["matched", "phone", "contract", "no_email"]);
const CAN_REJECT = new Set(["matched", "phone", "contract", "no_email"]);
const EMAILED = new Set(["approved", "sending", "sent", "skipped"]);
const DROPPED = new Set(["blocked", "rejected_prefilter", "not_job", "filtered_out", "error"]);
const DRAFT_LABEL: Record<string, string> = {
  drafted: "to review", approved: "queued", sending: "sending", sent: "sent", test_sent: "test sent", failed: "failed", rejected: "rejected", skipped: "skipped",
};
const STATUS_LABEL: Record<string, string> = {
  phone: "📞 Phone",
  contract: "Contract",
  filtered_out: "Filtered out",
  not_job: "Not a job",
  rejected_prefilter: "Pre-filtered",
  blocked: "Blocked",
  error: "Errors",
  duplicate: "Duplicates",
};

function expLabel(j: Pick<JobRole, "exp_min" | "exp_max">): string | null {
  if (j.exp_min === null && j.exp_max === null) return null;
  if (j.exp_min !== null && j.exp_max !== null) return j.exp_min === j.exp_max ? `${j.exp_min} yrs` : `${j.exp_min}–${j.exp_max} yrs`;
  return j.exp_min !== null ? `${j.exp_min}+ yrs` : `≤${j.exp_max} yrs`;
}

const scoreClass = (n: number) => `score ${n >= 70 ? "hi" : n >= 45 ? "mid" : "lo"}`;

/** Job lists (010): one row per role, best role first, with why each role fits or not. */
function RoleTable({ job }: { job: Job }) {
  const order = job.roles.map((r, i) => ({ r, i }));
  if (job.best_role !== null) order.sort((a, b) => (a.i === job.best_role ? -1 : b.i === job.best_role ? 1 : 0));
  return (
    <table className="roles small">
      <thead>
        <tr>
          <th>Role</th>
          <th>Exp</th>
          <th>Location</th>
          <th>Fit</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {order.map(({ r, i }) => (
          <tr key={i} className={i === job.best_role ? "best" : r.fit ? "" : "muted"}>
            <td>
              <strong>{r.title ?? "Untitled role"}</strong>
              {r.company && <span className="muted"> · {r.company}</span>}
              {r.tech_stack.length > 0 && <div className="muted">{r.tech_stack.join(", ")}</div>}
            </td>
            <td>{expLabel(r) ?? "—"}</td>
            <td>{[r.location, r.work_mode].filter(Boolean).join(" · ") || "—"}</td>
            <td>
              {r.fit ? (
                r.score != null && <span className={scoreClass(r.score)}>{r.score}</span>
              ) : (
                <span title={(r.filter_reasons ?? []).join("\n")}>{(r.filter_reasons ?? []).join("; ")}</span>
              )}
            </td>
            <td className="role-links">
              {r.emails?.map((e) => (
                <span key={e} className="badge email mono">
                  {e}
                </span>
              ))}
              {r.apply_url && (
                <a href={r.apply_url} target="_blank" rel="noreferrer">
                  Apply
                </a>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Extracted job (Phase 2): title line, stack, summary, and why it matched or was dropped. */
function JobSummary({ job, status }: { job: Job; status: string }) {
  if (!job.is_job_post) return null;
  const list = job.roles.length > 1;
  const facts = [job.company, expLabel(job), [job.location, job.work_mode].filter(Boolean).join(" · ") || null, job.employment_type].filter(Boolean);
  const reasons = status === "filtered_out" ? [] : job.match_reasons;
  return (
    <div className="job">
      <div className="job-title">
        {job.score !== null && <span className={scoreClass(job.score)}>{job.score}</span>}
        <strong>{list && status === "filtered_out" ? `Job list: ${job.roles.length} roles` : (job.title ?? "Untitled role")}</strong>
        {!list && facts.length > 0 && <span className="muted small"> · {facts.join(" · ")}</span>}
        {list && status !== "filtered_out" && <span className="muted small"> · best of {job.roles.length} roles</span>}
      </div>
      {job.summary && <div className="small">{job.summary}</div>}
      {list ? (
        <RoleTable job={job} />
      ) : (
        <>
          {job.other_titles.length > 0 && <div className="small muted">Also: {job.other_titles.join(", ")}</div>}
          {job.tech_stack.length > 0 && (
            <div className="chips">
              {job.tech_stack.map((t) => (
                <span key={t} className="chip small">
                  {t}
                </span>
              ))}
            </div>
          )}
        </>
      )}
      {reasons.length > 0 && <div className="small muted">{reasons.join(" · ")}</div>}
      {job.apply_url && (
        <a className="small" href={job.apply_url} target="_blank" rel="noreferrer">
          Apply link
        </a>
      )}
      {job.provider && (
        <div className="tiny muted">
          extracted by {job.provider}
          {job.model ? ` · ${job.model}` : ""}
          {job.roles.length === 0 ? " · before per-role support: Re-extract for a role breakdown" : ""}
        </div>
      )}
    </div>
  );
}

/** Why a post was dropped. For a job list, the role table already lists each role's reason. */
function DropReason({ post }: { post: Post }) {
  if (!DROPPED.has(post.status) || !post.reject_reason) return null;
  const list = post.status === "filtered_out" && (post.job?.roles.length ?? 0) > 1;
  const text = list ? post.reject_reason.split("; ")[0] : post.reject_reason;
  return (
    <div className={`reason small ${post.status === "error" ? "state-bad" : ""}`}>
      <strong>{STATUS_LABEL[post.status] ?? post.status}:</strong> {text}
    </div>
  );
}

/** "Wrong?" → note → flag; replay lists flags so you can measure accuracy before changing prompts or rules. */
function FlagControl({ post, onChange }: { post: Post; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    await postsApi.flag(post.id, note).catch(() => null);
    setBusy(false);
    setOpen(false);
    setNote("");
    onChange();
  };
  if (post.flag) {
    return (
      <div className="flag small">
        <strong>Flagged as wrong</strong>
        {post.flag.status !== post.status && <span className="muted"> (was {STATUS_LABEL[post.flag.status] ?? post.flag.status})</span>}
        {post.flag.note && <>: {post.flag.note}</>}{" "}
        <button className="linkish" onClick={() => postsApi.unflag(post.id).then(onChange, onChange)}>
          Remove
        </button>
      </div>
    );
  }
  if (!open) {
    return (
      <button className="linkish" onClick={() => setOpen(true)} title="This decision looks wrong">
        Wrong?
      </button>
    );
  }
  return (
    <form
      className="flag-form small"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <input autoFocus value={note} maxLength={1000} placeholder="What's wrong? e.g. this is a recruiter list" onChange={(e) => setNote(e.target.value)} />
      <button className="btn" disabled={busy}>
        Flag
      </button>
      <button type="button" className="linkish" onClick={() => setOpen(false)}>
        Cancel
      </button>
    </form>
  );
}

/** Apply-manually posts (013): a short note to paste into the application form or a LinkedIn message, written on click. */
function NoteControl({ post, onChange }: { post: Post; onChange: () => void }) {
  const note = post.note && post.note.body ? post.note : null;
  const [text, setText] = useState(note?.body ?? "");
  const [hint, setHint] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const dirty = !!note && text !== note.body;
  useEffect(() => {
    if (!dirty) setText(note?.body ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note?.body]);

  const act = async (name: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(name);
    setMsg(null);
    try {
      const r = (await fn()) as { note?: { body: string } } | undefined;
      if (r?.note) setText(r.note.body);
      if (done) setMsg(done);
      onChange();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setMsg("Copied.");
    } catch {
      setMsg("Couldn't copy: select the text and press Ctrl+C.");
    }
  };
  const applied = post.note?.applied_at;

  return (
    <div className="note small">
      {note ? (
        <>
          <textarea value={text} rows={Math.max(4, text.split("\n").length + 1)} onChange={(e) => setText(e.target.value)} />
          {note.warnings.length > 0 && !dirty && note.warnings.map((w) => <div key={w} className="state-warn">⚠ {w}</div>)}
          <div className="post-foot">
            <button className="btn primary" onClick={copy} disabled={!!busy}>
              Copy note
            </button>
            {dirty && (
              <button className="btn" onClick={() => act("save", () => postsApi.saveNote(post.id, text), "Saved.")} disabled={!!busy}>
                Save
              </button>
            )}
            <input className="hint" value={hint} maxLength={300} placeholder="Regenerate hint (optional)" onChange={(e) => setHint(e.target.value)} />
            <button
              className="linkish"
              disabled={!!busy}
              onClick={() => (!dirty || confirm("Regenerating replaces your edits. Continue?")) && act("write", () => postsApi.writeNote(post.id, hint))}
            >
              {busy === "write" ? "Writing…" : "Regenerate (1 LLM call)"}
            </button>
          </div>
        </>
      ) : (
        <button className="linkish" onClick={() => act("write", () => postsApi.writeNote(post.id))} disabled={!!busy} title="A 3–4 line note to paste into the application form or a LinkedIn message, with your resume link">
          {busy === "write" ? "Writing note…" : "Write note (1 LLM call)"}
        </button>
      )}
      <div className="post-foot">
        {applied ? (
          <>
            <span className="state-ok">✓ Applied {new Date(applied).toLocaleDateString()}</span>
            <button className="linkish" onClick={() => act("applied", () => postsApi.applied(post.id, false))}>
              Undo
            </button>
          </>
        ) : (
          <button className="linkish" onClick={() => act("applied", () => postsApi.applied(post.id, true))} disabled={!!busy}>
            Mark applied
          </button>
        )}
      </div>
      {msg && <div className={/Copied|Saved/.test(msg) ? "muted" : "state-bad"}>{msg}</div>}
    </div>
  );
}

function timeAgo(ms: number): string {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(ms).toLocaleDateString();
}

/** The new LinkedIn DOM has no permalinks: fall back to a content search for the opening words. */
function findOnLinkedIn(p: Post): string {
  if (p.url) return p.url;
  const words = p.text.replace(/[#@]\S+/g, "").split(/\s+/).filter(Boolean).slice(0, 10).join(" ");
  return `https://www.linkedin.com/search/results/content/?keywords=${encodeURIComponent(words)}`;
}

/**
 * 025: Accept (drafts the email, 1 LLM call) / Reject, or your decision with Undo. Used in the row and in the card;
 * clicks don't toggle the row.
 */
function DecisionButtons({ post, onChange, compact }: { post: Post; onChange: () => void; compact?: boolean }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);
  const emailed = post.drafts.some((d) => d.kind === "email" && EMAILED.has(d.status));
  if (emailed) return null;
  const decide = async (decision: "accepted" | "rejected" | null) => {
    setBusy(decision ?? "undo");
    setMsg(null);
    try {
      const r = await postsApi.decide(post.id, decision);
      if (r.note) setMsg({ text: r.note, bad: false });
      else if (decision === "accepted" && r.draft) setMsg({ text: "Drafted: review it on Drafts.", bad: false });
      onChange();
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : String(err), bad: true });
    } finally {
      setBusy(null);
    }
  };
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  const canAccept = CAN_ACCEPT.has(post.status);
  const canReject = CAN_REJECT.has(post.status);
  let body: React.ReactNode = null;
  if (post.decision) {
    body = (
      <>
        <span className={`decided ${post.decision}`}>
          {post.decision === "rejected" ? "✕ Rejected" : post.status === "phone" && post.emails.length === 0 ? "📱 To call" : "✓ Accepted"}
        </span>
        <button type="button" className="linkish" disabled={!!busy} onClick={() => decide(null)} title="Back to undecided (drafts stay where they are)">
          {busy === "undo" ? "…" : "Undo"}
        </button>
      </>
    );
  } else if (canAccept || canReject) {
    body = (
      <>
        {canAccept && (
          <button
            type="button"
            className="btn small-btn accept"
            disabled={!!busy}
            onClick={() => decide("accepted")}
            title={
              post.status === "no_email"
                ? "You want this job: apply through its link"
                : post.emails.length
                  ? "Draft the email for this post (1 LLM call) and move it to Accepted"
                  : "Mark it accepted (no email in the post to draft)"
            }
          >
            {busy === "accepted" ? (post.status === "no_email" ? "Saving…" : "Drafting…") : "Accept"}
          </button>
        )}
        {canReject && (
          <button type="button" className="btn small-btn reject" disabled={!!busy} onClick={() => decide("rejected")} title="Not interested: move it to Rejected (no LLM call)">
            {busy === "rejected" ? "…" : "Reject"}
          </button>
        )}
      </>
    );
  }
  if (!body) return null;
  return (
    <span className={`decide ${compact ? "compact" : ""}`} onClick={stop} onKeyDown={stop}>
      {body}
      {msg && <span className={`tiny ${msg.bad ? "state-bad" : "muted"}`}>{msg.text}</span>}
    </span>
  );
}

function PostCard({ post, onChange }: { post: Post; onChange: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const [events, setEvents] = useState<PostEvent[] | null>(null);
  const [reextracting, setReextracting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const long = post.text.length > 420;

  const reextract = async () => {
    setReextracting(true);
    setActionError(null);
    try {
      await postsApi.reextract(post.id);
      setEvents(null);
      onChange();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setReextracting(false);
    }
  };

  const toggleLog = async () => {
    if (events) return setEvents(null);
    const d = await postsApi.get(post.id).catch(() => null);
    setEvents(d?.events ?? []);
  };

  return (
    <article className="card post">
      <div className="post-head">
        <div className="post-author">
          {post.author_url ? (
            <a href={post.author_url} target="_blank" rel="noreferrer" className="label">
              {post.author ?? "Unknown author"}
            </a>
          ) : (
            <span className="label">{post.author ?? "Unknown author"}</span>
          )}
          {post.author_headline && <div className="muted small clamp1">{post.author_headline}</div>}
        </div>
        <div className="post-meta small muted">
          {post.posted_label && <span>{post.posted_label} on {SOURCE_LABEL[post.source ?? "other"] ?? "LinkedIn"} · </span>}
          <span title={new Date(post.seen_at).toLocaleString()}>captured {timeAgo(post.seen_at)}</span>
        </div>
      </div>

      <DropReason post={post} />
      {post.job && SHOWS_JOB.has(post.status) && <JobSummary job={post.job} status={post.status} />}
      {post.status === "no_email" && <NoteControl post={post} onChange={onChange} />}
      {post.status === "no_email" && post.decision === "accepted" && post.job && <TailoredResume postId={post.id} role={post.job.best_role ?? 0} download onChange={onChange} />}

      <div className={`post-text ${expanded || !long ? "" : "collapsed"}`}>{post.text || <em className="muted">No text captured.</em>}</div>
      {long && (
        <button className="linkish small" onClick={() => setExpanded(!expanded)}>
          {expanded ? "Show less" : "Show more"}
        </button>
      )}

      <div className="post-foot small">
        <DecisionButtons post={post} onChange={onChange} />
        <span className={`badge status-${post.status}`}>{STATUS_LABEL[post.status] ?? post.status.replace(/_/g, " ")}</span>
        {post.parse_quality !== "ok" &&
          (JOB_SITE.has(post.source ?? "") ? (
            <span className="badge warn" title="Read from the search list: only a short snippet of the job description">
              snippet only
            </span>
          ) : (
            <span className="badge warn" title="How the text was read from the page">
              {post.parse_quality}
            </span>
          ))}
        {post.source && <span className="badge">{SOURCE_LABEL[post.source] ?? post.source}</span>}
        {post.emails.map((e) => (
          <span key={e} className="badge email mono">
            {e}
          </span>
        ))}
        <PhoneLinks phones={post.phones} />
        {post.drafts.map((d) => (
          <a key={d.id} className={`badge draft-${d.status}`} href="#/drafts" title="Open Drafts">
            {d.kind === "followup" ? "follow-up" : "email"} {d.outcome ?? (d.replied_at ? "replied" : (DRAFT_LABEL[d.status] ?? d.status))}
          </a>
        ))}
        <span className="spacer" />
        {JOB_BOARD.has(post.source ?? "") ? (
          <>
            {/* 032: a job-board posting: its page, the apply link, and every other place it was seen */}
            {post.url &&
              (JOB_SITE.has(post.source ?? "") && post.parse_quality === "truncated" ? (
                <a
                  href={post.url}
                  target="_blank"
                  rel="noreferrer"
                  title="Opens the job. The extension reads its full description, and Process then re-reads it (1 LLM call) if you haven't decided on it yet."
                >
                  Open to read full JD
                </a>
              ) : (
                <a href={post.url} target="_blank" rel="noreferrer">
                  Open job posting
                </a>
              ))}
            {post.job_url && post.job_url !== post.url && (
              <a href={post.job_url} target="_blank" rel="noreferrer">
                Apply
              </a>
            )}
            {linksOf(post)
              .filter((l) => l.url && l.url !== post.url && l.url !== post.job_url)
              .map((l) => (
                <a key={l.url} href={l.url!} target="_blank" rel="noreferrer" title="The same job, seen in another source">
                  Also on {SOURCE_LABEL[l.source] ?? l.source}
                </a>
              ))}
          </>
        ) : (
          <>
            {post.job_url && (
              <a href={post.job_url} target="_blank" rel="noreferrer">
                Job
              </a>
            )}
            <a href={findOnLinkedIn(post)} target="_blank" rel="noreferrer" title={post.url ? "Open the post" : "No permalink; searches LinkedIn for the post"}>
              {post.url ? "Open post" : "Find post"}
            </a>
          </>
        )}
        {CAN_REEXTRACT.has(post.status) && (
          <button className="linkish" onClick={reextract} disabled={reextracting} title="Run this post through the LLM again (1 call)">
            {reextracting ? "Re-extracting…" : "Re-extract"}
          </button>
        )}
        {!post.flag && <FlagControl post={post} onChange={onChange} />}
        <button className="linkish" onClick={toggleLog}>
          {events ? "Hide log" : "Log"}
        </button>
      </div>
      {post.flag && <FlagControl post={post} onChange={onChange} />}
      {actionError && <div className="small state-bad">{actionError}</div>}
      {events && (
        <ul className="events small mono">
          {events.length === 0 && <li className="muted">No events.</li>}
          {events.map((ev) => (
            <li key={ev.id}>
              {new Date(ev.at).toLocaleTimeString()} {ev.type} {ev.data ? JSON.stringify(ev.data) : ""}
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

/** Short decision text for a compact row: the reason when dropped, the role fit when kept. */
function decisionNote(p: Post): string {
  if (p.reject_reason) return p.reject_reason.split("; ")[0];
  const email = p.drafts.find((x) => x.kind === "email");
  const emailNote = email ? `email ${email.replied_at ? "replied" : email.status === "drafted" ? "to review" : (DRAFT_LABEL[email.status] ?? email.status)}` : null;
  if (p.decision === "rejected" && !(email && EMAILED.has(email.status))) return email ? `You rejected it · ${emailNote}` : "You rejected it";
  if (p.status === "contract") return emailNote ? `Contract · ${emailNote}` : p.decision === "accepted" ? "Contract · draft pending" : "Contract job";
  if (p.status === "matched") return emailNote ? emailNote[0].toUpperCase() + emailNote.slice(1) : p.decision === "accepted" ? "Accepted · draft pending" : "Accept to draft an email";
  if (p.status === "no_email") {
    if (p.note?.applied_at) return "You applied";
    if (p.decision === "accepted") return JOB_SITE.has(p.source ?? "") && p.parse_quality === "truncated" ? "Accepted · open it for the full JD" : "Accepted · apply via link";
    return "No email: apply via link";
  }
  if (p.status === "phone") {
    const call = `Call ${p.phones[0] ?? "HR"}`;
    return emailNote ? `${call} · ${emailNote}` : p.emails.length && p.decision === "accepted" ? `${call} · draft pending` : call;
  }
  if (p.status === "new") return "Waiting for Process";
  return "";
}

const ROW_LABEL: Record<string, string> = { ...STATUS_LABEL, matched: "Matched", contract: "Contract", no_email: "Apply manually", phone: "📞 Phone", new: "New", rejected_prefilter: "Pre-filtered" };

/** The `Location:` … `Skills:` lines a job board / job site puts above the description. */
function headerFacts(post: Post): Record<string, string> {
  if (!JOB_BOARD.has(post.source ?? "")) return {};
  const head = post.text.split(/\n\s*\n/)[0];
  return Object.fromEntries([...head.matchAll(/^(Location|Experience|Salary|Skills):\s*(.+)$/gm)].map((m) => [m[1], m[2].trim()]));
}

/** 035 / 037: one highlighted line per row: source, experience, location, salary, stack. Each only when stated. */
function JobFacts({ post }: { post: Post }) {
  const j = post.job;
  const head = headerFacts(post);
  const exp = (j && expLabel(j)) || head.Experience;
  const where = (j && [j.location, j.work_mode].filter(Boolean).join(" · ")) || head.Location;
  const salary = post.salary || head.Salary;
  const stack = j?.tech_stack.length ? j.tech_stack.join(" · ") : head.Skills?.split(/,\s*/).join(" · ");
  const fact = (kind: string, label: string, icon: string, value: string | undefined) =>
    value ? (
      <span className={`fact ${kind}`} title={`${label}: ${value}`} aria-label={`${label}: ${value}`}>
        {icon} {value}
      </span>
    ) : null;
  return (
    <span className="job-facts">
      <span className="fact src" title="Where it was captured">
        {SOURCE_LABEL[post.source ?? "other"] ?? post.source}
      </span>
      {post.japan && <JapanBadges facts={post.japan} />}
      {fact("exp", "Experience", "💼", exp)}
      {fact("loc", "Location", "📍", where)}
      {fact("pay", "Salary", "💰", salary)}
      {fact("stack", "Tech stack", "🛠", stack)}
    </span>
  );
}

/** 041: Japanese level, visa sponsorship and "must live in Japan", on Japan jobs. Shown only: they never drop a job. */
function JapanBadges({ facts }: { facts: NonNullable<Post["japan"]> }) {
  const jp = facts.japanese ? `Japanese: ${facts.japanese}` : "Japanese: not stated";
  return (
    <>
      <span className="fact jp" title={jp} aria-label={jp}>
        🇯🇵 {facts.japanese ?? "JP ?"}
      </span>
      {facts.visa && (
        <span className={`fact jp ${facts.visa === "no" ? "no" : "yes"}`} title={`Visa sponsorship: ${facts.visa}`}>
          {facts.visa === "yes" ? "visa ✓" : "no visa"}
        </span>
      )}
      {facts.abroad === "no" && (
        <span className="fact jp no" title="Needs you to already live in Japan">
          lives in JP only
        </span>
      )}
    </>
  );
}

const COUNTRY_TABS: { id: Country | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "japan", label: "🇯🇵 Japan" },
  { id: "india", label: "🇮🇳 India" },
];
const COUNTRY_KEY = "hireloop.postsCountry";
const savedCountry = (): Country | "all" => {
  const v = typeof localStorage !== "undefined" ? localStorage.getItem(COUNTRY_KEY) : null;
  return v === "japan" || v === "india" ? v : "all";
};

/** Compact row (019): click to expand into the full card with every action. */
function PostRow({
  post, open, onToggle, onChange,
}: { post: Post; open: boolean; onToggle: () => void; onChange: () => void }) {
  const title = post.job?.title ?? post.text.split("\n").find((l) => l.trim())?.slice(0, 90) ?? "(no text)";
  const initials = (post.author ?? "?").split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  const score = post.job?.score ?? null;
  const old = post.reject_reason?.startsWith("Posted ") ?? false;
  return (
    <>
      <div
        role="button"
        tabIndex={0}
        className={`post-row ${open ? "open" : ""}`}
        aria-expanded={open}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            onToggle();
          }
        }}
      >
        <span className="who">
          <span className="avatar" aria-hidden="true">
            {initials}
          </span>
          <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
            <strong className="small clamp1">
              {post.author ?? "Unknown author"}
            </strong>
            <span className="tiny muted clamp1">{post.author_headline ?? ""}</span>
          </span>
        </span>
        <span className="what">
          <b title={title}>{title}</b>
          <JobFacts post={post} />
          {DROPPED.has(post.status) && post.reject_reason ? (
            <span className="drop-why" title={post.reject_reason}>
              <strong>Why:</strong> {post.reject_reason}
            </span>
          ) : (
            <span className="sum">{post.job?.summary ?? post.text.slice(0, 220)}</span>
          )}
        </span>
        <span className={`badge age ${old ? "warn" : ""}`}>
          {post.posted_label ?? "–"}
          {post.phones.length > 0 && (
            <span title={`HR phone: ${post.phones.join(", ")}`} aria-label="Has HR phone">
              {" "}
              📞
            </span>
          )}
        </span>
        <span className="decision">
          <span className={`badge status-${post.status}`}>{ROW_LABEL[post.status] ?? post.status.replace(/_/g, " ")}</span>
          <span className="decision-note" title={decisionNote(post)}>{decisionNote(post)}</span>
          <DecisionButtons post={post} onChange={onChange} compact />
        </span>
        <span className={`num ${score !== null && score >= 80 ? "hi" : ""}`}>{score ?? "–"}</span>
      </div>
      {open && (
        <div className="row-detail">
          <PostCard post={post} onChange={onChange} />
        </div>
      )}
    </>
  );
}

export function PostsPage() {
  const [openId, setOpenId] = useState<number | null>(null);
  const [status, setStatus] = useState("all");
  const [country, setCountry] = useState<Country | "all">(savedCountry); // 041: All / Japan / India, remembered
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState(""); // debounced search
  const [limit, setLimit] = useState(PAGE);
  const [data, setData] = useState<PostList | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const load = useCallback(async () => {
    try {
      const d = await postsApi.list({
        status: status === "flagged" ? "all" : status,
        flagged: status === "flagged" ? 1 : undefined,
        sort: SORT_BY_SCORE.has(status) ? "score" : undefined,
        q: query,
        limit,
        country: country === "all" ? undefined : country,
      });
      if (!d.ok) throw new Error("API error");
      setData(d);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [status, query, limit, country]);

  useEffect(() => {
    load();
    const id = setInterval(load, POLL_MS);
    return () => clearInterval(id);
  }, [load]);

  const counts = data?.counts ?? {};
  const allCount = Object.entries(counts).reduce((n, [s, c]) => (s === "duplicate" ? n : n + c), 0);
  const extraTabs = Object.keys(counts)
    .filter((s) => !TABS.some((t) => t.id === s) && !(s in (data?.views ?? {})))
    .map((s) => ({ id: s, label: STATUS_LABEL[s] ?? s.replace(/_/g, " ") }));

  return (
    <div className="main wide posts-page">
      <header className="page-head">
        <div>
          <h1>Posts</h1>
        </div>
      </header>
      <FetchJobsButton onDone={load} />
      <ProcessBar pending={(counts.new ?? 0) + (counts.error ?? 0)} onChange={load} />
      <div className="country-switch" role="radiogroup" aria-label="Country">
        {COUNTRY_TABS.map((c) => {
          const n = c.id === "all" ? null : data?.country_counts?.[c.id];
          return (
            <button
              key={c.id}
              role="radio"
              aria-checked={country === c.id}
              className={`chip ${country === c.id ? "active" : ""}`}
              onClick={() => {
                setCountry(c.id);
                localStorage.setItem(COUNTRY_KEY, c.id);
                setLimit(PAGE);
              }}
            >
              {c.label}
              {n !== null && n !== undefined && <span className="count">{n}</span>}
            </button>
          );
        })}
        <span className="muted small">Every tab below shows only {country === "all" ? "both countries" : country === "japan" ? "Japan jobs" : "India jobs"}.</span>
      </div>
      <div className="toolbar">
        <div className="tabs" role="tablist">
          {[...TABS, ...extraTabs].map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={status === t.id}
              className={`tab ${status === t.id ? "active" : ""}`}
              onClick={() => {
                setStatus(t.id);
                setLimit(PAGE);
              }}
            >
              {t.label} <span className="count">{t.id === "all" ? allCount : t.id === "flagged" ? (data?.flagged ?? 0) : (counts[t.id] ?? data?.views?.[t.id] ?? 0)}</span>
            </button>
          ))}
        </div>
        <input
          className="search"
          type="search"
          placeholder="Search text, author, headline…"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setLimit(PAGE);
          }}
        />
      </div>

      {error && <div className="card state-bad small">Could not load posts: {error}. Is the API running?</div>}

      {data && data.total === 0 && (
        <section className="card muted">
          {query || status !== "all" || country !== "all" ? (
            <p>No posts match.</p>
          ) : (
            <>
              <h2>No posts captured yet</h2>
              <ol className="next">
                <li>
                  Load the extension: <span className="mono">chrome://extensions</span> → Developer mode → Load unpacked → pick
                  the <span className="mono">extension/</span> folder.
                </li>
                <li>Open LinkedIn (feed or a search for posts) and scroll as usual.</li>
                <li>Posts appear here within a few seconds.</li>
              </ol>
            </>
          )}
        </section>
      )}

      {data && data.posts.length > 0 && (
        <section className="card rows" aria-label="Posts">
          <div className="rows-head" aria-hidden="true">
            <span>Author</span>
            <span>Post</span>
            <span>Posted</span>
            <span>Decision</span>
            <span>Score</span>
          </div>
          {data.posts.map((p) => (
            <PostRow
              key={p.id}
              post={p}
              open={openId === p.id}
              onToggle={() => setOpenId(openId === p.id ? null : p.id)}
              onChange={load}
            />
          ))}
        </section>
      )}

      {data && data.total > data.posts.length && (
        <button className="more" onClick={() => setLimit(limit + PAGE)}>
          Show more ({data.total - data.posts.length} left)
        </button>
      )}
    </div>
  );
}
