import type { Today } from "../lib/api";

// Today (019; 046: a section of the Overview drawer): what needs you now, this week's funnel, the next emails to review, recent activity.

const timeAgo = (ms: number) => {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 2 * 86400) return "yesterday";
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
};

const exp = (min: number | null, max: number | null) =>
  min === null && max === null ? null : min !== null && max !== null ? `${min}–${max} yrs` : min !== null ? `${min}+ yrs` : `≤${max} yrs`;

export function TodayPanel({ today }: { today: Today | null }) {
  if (!today) return <p className="muted small">Loading…</p>;
  const c = today.counts;
  const s = today.send;
  const cards = [
    { href: "#/inbox", kicker: "To approve", big: c.toDecide, sub: c.newPosts ? `${c.newPosts} new post${c.newPosts === 1 ? "" : "s"} waiting for Process` : "jobs that fit you", cta: "Open Inbox", primary: c.toDecide > 0 },
    { href: "#/ready", kicker: "To review", big: c.toReview, sub: c.needsDraft ? `${c.needsDraft} approved job${c.needsDraft === 1 ? "" : "s"} waiting for a draft` : "emails Claude drafted", cta: "Open Ready", primary: c.toReview > 0 },
    { href: "#/ready", kicker: "Queued", big: c.queued, sub: s.blocker ?? (c.queued ? "going out in send hours" : "nothing waiting to send"), cta: "Open Ready" },
    { href: "#/ready", kicker: "Replies", big: c.replies, sub: `in the last 7 days${c.interviews ? ` · ${c.interviews} interview${c.interviews === 1 ? "" : "s"}` : ""}`, cta: "Open Ready" },
  ];
  const steps = today.funnel.filter((f) => ["captured", "passed", "fit", "drafted", "sent", "replied", "interview"].includes(f.id));

  return (
    <div className="panel-stack">
      {s.configured && (
        <div>
          {s.paused ? (
            <span className="pill warn">
              <span className="dot" aria-hidden="true" />
              Sending paused
            </span>
          ) : s.open ? (
            <span className="pill ok">
              <span className="dot" aria-hidden="true" />
              Send window open until {s.until}
            </span>
          ) : (
            <span className="pill warn">
              <span className="dot" aria-hidden="true" />
              Sends again {s.nextOpen}
            </span>
          )}
        </div>
      )}

      <section className="action-cards" aria-label="What needs you">
        {cards.map((k) => (
          <a key={k.kicker} href={k.href} className={`action-card ${k.primary ? "primary" : ""}`}>
            <span className="kicker">{k.kicker}</span>
            <span className="big">{k.big}</span>
            <span className="sub">{k.sub}</span>
            <span className="cta">{k.cta} →</span>
          </a>
        ))}
      </section>

      <section className="card" aria-label="This week">
        <h3>This week, from post to interview</h3>
        <ol className="steps">
          {steps.map((f, i) => (
            <li key={f.id}>
              <div className={`step ${i >= 4 ? "late" : ""}`}>
                <b>{f.count}</b>
                <span>{f.label}</span>
              </div>
              {i < steps.length - 1 && (
                <span aria-hidden="true" className="muted">
                  ›
                </span>
              )}
            </li>
          ))}
        </ol>
      </section>

      <section className="card" aria-label="Up next" style={{ gap: 4 }}>
        <h3 style={{ marginBottom: 8 }}>Up next to review</h3>
        {today.upNext.length === 0 ? (
          <p className="muted small">Nothing to review. Approve jobs in the Inbox and Claude drafts their emails.</p>
        ) : (
          today.upNext.map((d) => (
            <a key={d.id} href="#/ready" className="next-row">
              <span className={`score-box ${(d.score ?? 0) >= 80 ? "hi" : ""}`}>{d.kind === "followup" ? "↩" : (d.score ?? "–")}</span>
              <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                <strong>
                  {d.kind === "followup" ? "Follow-up: " : ""}
                  {d.role_title ?? "Untitled role"}
                </strong>
                <span className="small muted">{[d.company, d.location, exp(d.exp_min, d.exp_max), d.to_email].filter(Boolean).join(" · ")}</span>
              </span>
            </a>
          ))
        )}
      </section>

      <section className="card" aria-label="Recent activity">
        <h3>Recent activity</h3>
        {today.activity.length === 0 ? (
          <p className="muted small">Nothing yet. Sends, replies and follow-ups show up here.</p>
        ) : (
          <ul className="activity">
            {today.activity.map((a, i) => (
              <li key={`${a.at}-${i}`}>
                <span className={`tone tone-${a.tone}`} aria-hidden="true" />
                <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <span className="small" style={{ fontSize: 14 }}>
                    {a.text}
                  </span>
                  <span className="tiny muted">{timeAgo(a.at)}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
