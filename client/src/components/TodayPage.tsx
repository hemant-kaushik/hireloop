import { useEffect, useState } from "react";
import { processApi, type Today } from "../lib/api";

// Home page (019): what needs you now, this week's funnel, the best drafts to review, recent activity.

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

export function TodayPage({ today, onChange }: { today: Today | null; onChange: () => void }) {
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [hour, setHour] = useState(() => new Date().getHours());
  useEffect(() => {
    const id = setInterval(() => setHour(new Date().getHours()), 60_000);
    return () => clearInterval(id);
  }, []);

  if (!today) return <div className="main muted">Loading…</div>;
  const c = today.counts;
  const s = today.send;
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";

  const process = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await processApi.start();
      setMsg(r.state.total ? `Processing ${r.state.total} post${r.state.total === 1 ? "" : "s"}… follow progress on the Posts page.` : "Nothing to process.");
      onChange();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const cards = [
    { href: "#/drafts", kicker: "To review", big: c.toReview, sub: c.needsDraft
        ? `${c.needsDraft} accepted post${c.needsDraft === 1 ? "" : "s"} waiting for a draft`
        : c.toDecide
          ? `${c.toDecide} match${c.toDecide === 1 ? "" : "es"} to accept or reject on Posts`
          : "emails for the posts you accepted", cta: "Review drafts", primary: c.toReview > 0 },
    { href: "#/drafts", kicker: "Replies", big: c.replies, sub: `in the last 7 days${c.interviews ? ` · ${c.interviews} interview${c.interviews === 1 ? "" : "s"}` : ""}`, cta: "Open replies" },
    { href: "#/posts", kicker: "New posts", big: c.newPosts, sub: "waiting for the LLM to read them", cta: "See posts" },
    { href: "#/drafts", kicker: "Queued", big: c.queued, sub: s.blocker ?? (c.queued ? "going out in send hours" : "nothing waiting to send"), cta: "See queue" },
  ];
  const steps = today.funnel.filter((f) => ["captured", "passed", "fit", "drafted", "sent", "replied", "interview"].includes(f.id));

  return (
    <div className="main">
      <header className="page-head">
        <div>
          <p style={{ margin: "0 0 4px" }}>{new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</p>
          <h1>{greeting}</h1>
        </div>
        <div className="process-row">
          {s.configured &&
            (s.paused ? (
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
            ))}
          <button className="btn primary" onClick={process} disabled={busy || c.newPosts === 0}>
            {c.newPosts ? `Process ${c.newPosts} new post${c.newPosts === 1 ? "" : "s"}` : "No new posts"}
          </button>
        </div>
      </header>
      {msg && <div className="small">{msg}</div>}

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
        <div className="card-head">
          <h2>This week, from post to interview</h2>
          <a href="#/stats" className="small">
            Open stats
          </a>
        </div>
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

      <div className="two-col">
        <section className="card" aria-label="Up next" style={{ gap: 4 }}>
          <div className="card-head" style={{ marginBottom: 8 }}>
            <h2>Up next to review</h2>
            <span className="muted small">follow-ups, then best matches</span>
          </div>
          {today.upNext.length === 0 ? (
            <p className="muted small">Nothing to review. Accept a match on Posts to draft its email.</p>
          ) : (
            today.upNext.map((d) => (
              <a key={d.id} href="#/drafts" className="next-row">
                <span className={`score-box ${(d.score ?? 0) >= 80 ? "hi" : ""}`}>{d.kind === "followup" ? "↩" : (d.score ?? "–")}</span>
                <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                  <strong>
                    {d.kind === "followup" ? "Follow-up: " : ""}
                    {d.role_title ?? "Untitled role"}
                  </strong>
                  <span className="small muted">{[d.company, d.location, exp(d.exp_min, d.exp_max), d.to_email].filter(Boolean).join(" · ")}</span>
                </span>
                <span className="small" style={{ fontWeight: 600, color: "var(--accent-text)" }}>
                  Review
                </span>
              </a>
            ))
          )}
        </section>

        <section className="card" aria-label="Recent activity">
          <h2>Recent activity</h2>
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
    </div>
  );
}
