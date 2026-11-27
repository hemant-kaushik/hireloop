import { envVar } from "../lib/api";
import type { ReactNode } from "react";
import type { Health, Today } from "../lib/api";

// Guide (020): the real end-to-end test, from scanning LinkedIn to a sent email, a reply and a follow-up.
// Each step ticks itself when it has really happened (counts from the local DB; no LLM).

type Step = { id: string; title: string; done: boolean; doing: ReactNode; see: ReactNode; link?: { href: string; label: string }; extra?: ReactNode };

const ago = (ms: number | null) => {
  if (!ms) return "never";
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(ms).toLocaleString();
};

export function GuidePage({ today, health }: { today: Today | null; health: Health | null }) {
  if (!today) return <div className="main muted">Loading…</div>;
  const p = today.progress;
  const files = health?.profile.files;
  const setupDone = !!health && health.profile.ready && files?.email?.state === "ok" && !!health.llm?.providers.some((x) => x.configured);
  const gmailDone = !!health?.send?.configured && !!health.send.fromOk;

  const steps: Step[] = [
    {
      id: "setup",
      title: "Setup is ready",
      done: setupDone,
      doing: (
        <ol>
          <li>Open <strong>Setup</strong>: every row should be green (profile, preferences, email template).</li>
          <li>
            Or click <strong>Run setup wizard</strong> and press <strong>Test keys</strong> in step 1 (free, no prompt sent).
          </li>
          <li>Check that your resume links in the email template open for anyone with the link (Drive → Share → Anyone with the link → Viewer).</li>
        </ol>
      ),
      see: "Setup shows ✓ for profile, preferences and email template, and at least one LLM key works.",
      link: { href: "#/setup", label: "Open Setup" },
    },
    {
      id: "gmail",
      title: "Gmail is connected",
      done: gmailDone,
      doing: (
        <ol>
          <li>
            Put <span className="mono">{envVar("GMAIL_USER")}</span> (the same address as in your profile) and <span className="mono">{envVar("GMAIL_APP_PASSWORD")}</span> in{" "}
            <span className="mono">server/.env</span>, then restart <span className="mono">npm run dev</span>.
          </li>
          <li>
            Setup → <strong>Run setup wizard</strong> → step 5 → <strong>Test login</strong>, then <strong>Send me a test email</strong>.
          </li>
        </ol>
      ),
      see: "“Gmail login works”, and a “HireLoop test email” in your inbox.",
      link: { href: "#/welcome", label: "Open the wizard" },
    },
    {
      id: "capture",
      title: "The extension captures posts",
      done: p.posts > 0,
      doing: (
        <ol>
          <li>
            In Chrome open <span className="mono">chrome://extensions</span> and click the reload icon on <strong>HireLoop Capture</strong>. Its popup should say the server
            is online.
          </li>
          <li>
            On LinkedIn, search something like <span className="mono">hiring full stack developer noida</span>, open the <strong>Posts</strong> results, set{" "}
            <strong>Date posted: Past week</strong> and <strong>Sort by: Latest</strong>.
          </li>
          <li>Scroll slowly for 2–3 minutes. The extension only reads what's on screen: it never clicks or scrolls by itself.</li>
        </ol>
      ),
      see: (
        <>
          Posts appear on the Posts page within seconds. {p.posts > 0 ? `${p.posts} captured so far; last one ${ago(p.lastCapturedAt)}.` : "Nothing captured yet."}
        </>
      ),
      link: { href: "#/posts", label: "Open Posts" },
    },
    {
      id: "process",
      title: "Process the new posts",
      done: p.processed > 0,
      doing: (
        <ol>
          <li>
            Click <strong>Process N new posts</strong> on Today (or Posts). The free filters run first; only posts that pass are read by the LLM (1 call each).
          </li>
          <li>Open a few rows. Each one says why it was kept or dropped (“Posted 2w ago”, “Needs 6+ yrs”, “Not a job”…).</li>
          <li>
            If a decision looks wrong, open the row and click <strong>Wrong?</strong> with a short note.
          </li>
        </ol>
      ),
      see: "Posts move from New to Matched, Apply manually, Filtered out, Not a job or Pre-filtered, each with a reason.",
      link: { href: "#/posts", label: "Open Posts" },
    },
    {
      id: "drafts",
      title: "Check the drafted emails",
      done: p.drafts > 0,
      doing: (
        <ol>
          <li>On Posts → Matched, click <strong>Accept</strong> on the posts you want: each one gets an email draft (1 LLM call). <strong>Reject</strong> the rest.</li>
          <li>On Drafts, read each one: the greeting name, the resume link, and any yellow warning (a skill or number that isn't in your profile).</li>
          <li>
            Edit the text if needed. Use <kbd>J</kbd>/<kbd>K</kbd> to move, <strong>Rewrite with a hint</strong> to regenerate.
          </li>
        </ol>
      ),
      see: `Drafts in “To review”${p.drafts ? ` (${p.drafts} written so far)` : ""}.`,
      link: { href: "#/drafts", label: "Open Drafts" },
    },
    {
      id: "dry",
      title: "Send a dry-run email (to yourself)",
      done: p.testSent > 0,
      doing: (
        <ol>
          <li>Keep <strong>Dry run</strong> on (Setup → Preferences → Sending).</li>
          <li>
            Approve one draft (<kbd>A</kbd>). Emails only go out Mon–Fri 09:30–18:30 IST, while <span className="mono">npm run dev</span> is running.
          </li>
          <li>Open your inbox: check the layout, that the resume link opens, and the signature.</li>
        </ol>
      ),
      see: "Within 1–2 minutes: an email in YOUR inbox titled “[DRY RUN → hr@…] Application for …”, and the draft under Drafts → Test sent.",
      link: { href: "#/drafts", label: "Open Drafts" },
    },
    {
      id: "real",
      title: "Send a first real email: to your own second address",
      done: p.sent > 0,
      doing: (
        <ol>
          <li>
            Pick two drafts. Change <strong>To</strong> on one to a <strong>second account you own</strong> (A: you'll reply from it), and on the other to{" "}
            <span className="mono">yourname+followup@gmail.com</span> (B: you won't reply, for the follow-up test).
          </li>
          <li>
            Setup → Preferences → untick <strong>Dry run</strong> → Save. Approve both.
          </li>
          <li>
            Afterwards, turn <strong>Dry run</strong> back on until you're ready to go live.
          </li>
        </ol>
      ),
      see: "Both arrive, and both are in your Gmail “Sent” folder. Drafts → Sent lists them; Stats counts them.",
      link: { href: "#/setup", label: "Open Preferences" },
      extra: <p className="small state-warn">Don't use a real HR address for this test. Each address can only be emailed once per 30 days.</p>,
    },
    {
      id: "reply",
      title: "Reply, then let HireLoop find it",
      done: p.replies > 0,
      doing: (
        <ol>
          <li>From the second account (A), reply to the email you got.</li>
          <li>
            Drafts → <strong>Check now</strong>. HireLoop reads only that thread (read-only).
          </li>
          <li>
            On the <strong>Replied</strong> tab, set an <strong>Outcome</strong> (for example Other).
          </li>
        </ol>
      ),
      see: "The email moves to Replied with a snippet of the reply; Today shows it under Recent activity.",
      link: { href: "#/drafts", label: "Open Drafts" },
    },
    {
      id: "followup",
      title: "See a follow-up appear",
      done: p.followups > 0,
      doing: (
        <ol>
          <li>
            Follow-ups need email B with no reply. To test sooner, set <span className="mono">followup → after_working_days: 1</span> in the email template (Setup).
          </li>
          <li>On the next working day a Follow-up card appears in To review. Approve it.</li>
          <li>Set the days back to 5 afterwards.</li>
        </ol>
      ),
      see: "“Re: Application for …” arrives in the same Gmail thread as email B.",
      link: { href: "#/drafts", label: "Open Drafts" },
    },
    {
      id: "note",
      title: "Try an Apply-manually post",
      done: p.notes > 0,
      doing: (
        <ol>
          <li>
            Posts → <strong>Apply manually</strong> tab ({p.noEmail} so far): posts with an apply link but no email.
          </li>
          <li>
            Open a row → <strong>Write note</strong> (1 LLM call) → <strong>Copy note</strong>, paste it in the job's form → <strong>Mark applied</strong>.
          </li>
        </ol>
      ),
      see: "A 3–4 line note with your resume link, and “✓ Applied” on the post.",
      link: { href: "#/posts", label: "Open Posts" },
    },
    {
      id: "live",
      title: "Go live",
      done: !today.send.dryRun && p.sent > 0,
      doing: (
        <ol>
          <li>
            Setup → Preferences → untick <strong>Dry run</strong> → Save.
          </li>
          <li>Each day: scroll LinkedIn, Process, accept the matches you want, review their drafts, approve. HireLoop sends in your hours, 60–120 s apart, up to your daily limit.</li>
          <li>
            Check replies on Drafts → <strong>Check now</strong>; watch progress on Stats.
          </li>
        </ol>
      ),
      see: "Real emails to HR go out from your Gmail; Stats shows sent, replies and interviews.",
      link: { href: "#/stats", label: "Open Stats" },
    },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  const current = steps.findIndex((s) => !s.done);

  return (
    <div className="main guide">
      <header className="page-head">
        <div>
          <h1>Guide: test HireLoop end to end</h1>
          <p>From scanning LinkedIn to a sent email, a reply and a follow-up. Steps tick themselves when they've really happened.</p>
        </div>
        <span className="pill ok">
          {doneCount} of {steps.length} done
        </span>
      </header>

      <section className="card">
        <h2>Before you start</h2>
        <ul className="small" style={{ margin: 0, paddingLeft: 20, display: "flex", flexDirection: "column", gap: 4 }}>
          <li>
            Keep <span className="mono">npm run dev</span> running: sending, follow-ups and the extension all need the server.
          </li>
          <li>Emails only go out Mon–Fri 09:30–18:30 IST (change it in Preferences → Sending).</li>
          <li>Have a second email account you own, to receive your first real email and reply from it.</li>
          <li>
            <strong>Dry run</strong> stays on until step 7. While it's on, every “sent” email goes to you, not HR.
          </li>
        </ul>
      </section>

      <ol className="guide-steps">
        {steps.map((s, i) => (
          <li key={s.id} className={`card guide-step ${s.done ? "done" : i === current ? "current" : ""}`}>
            <div className="guide-head">
              <span className="guide-num" aria-hidden="true">
                {s.done ? "✓" : i + 1}
              </span>
              <h2>{s.title}</h2>
              <span className={`badge ${s.done ? "status-matched" : i === current ? "status-new" : ""}`}>{s.done ? "Done" : i === current ? "Next" : "To do"}</span>
            </div>
            <div className="guide-body small">
              {s.doing}
              <p>
                <strong>You should see:</strong> {s.see}
              </p>
              {s.extra}
            </div>
            {s.link && (
              <a className="btn" href={s.link.href} style={{ alignSelf: "flex-start" }}>
                {s.link.label} →
              </a>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
