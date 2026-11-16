import { useCallback, useEffect, useState } from "react";
import { statsApi, type Stats } from "../lib/api";
import { BarChart } from "./BarChart";

const RANGES = [
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 0, label: "All" },
];

const pct = (x: number | null) => (x === null ? "—" : `${Math.round(x * 100)}%`);

function Tile({ label, value, sub }: { label: string; value: string | number; sub?: string }) {
  return (
    <div className="tile">
      <div className="tile-value">{value}</div>
      <div className="tile-label small">{label}</div>
      {sub && <div className="tiny muted">{sub}</div>}
    </div>
  );
}

/** Horizontal bars, one hue: each stage as a share of what was captured. */
function Funnel({ stats }: { stats: Stats }) {
  const top = stats.funnel[0]?.count ?? 0;
  return (
    <section className="card">
      <div className="card-head">
        <h3>From post to interview</h3>
        <span className="muted small">posts captured in this range, followed through{stats.tiles.waiting ? ` · ${stats.tiles.waiting} still waiting for Process` : ""}</span>
      </div>
      {top === 0 ? (
        <p className="muted small">No posts captured in this range yet.</p>
      ) : (
        <ol className="funnel">
          {stats.funnel.map((f, i) => {
            const prev = i ? stats.funnel[i - 1].count : null;
            const share = top ? f.count / top : 0;
            return (
              <li key={f.id} title={`${f.label}: ${f.count}${prev ? ` (${pct(f.count / prev)} of the step before)` : ""}`}>
                <span className="funnel-label small">{f.label}</span>
                <span className="funnel-track">
                  <span className="funnel-bar" style={{ width: `${Math.max(share * 100, f.count ? 1.5 : 0)}%` }} />
                </span>
                <span className="funnel-value small">
                  <strong>{f.count}</strong>
                  {i > 0 && <span className="muted"> · {pct(share)}</span>}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

export function StatsPage() {
  const [days, setDays] = useState(30);
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setStats(await statsApi.get(days));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [days]);
  useEffect(() => {
    load();
  }, [load]);

  const t = stats?.tiles;
  const providers = stats ? Object.keys(stats.daily.llm) : [];

  return (
    <div className="main">
      <header className="page-head">
        <div>
          <h1>Stats</h1>
          <p>How the search is going, from your local database.</p>
        </div>
      </header>
      <div className="toolbar">
        <div className="tabs" role="tablist" aria-label="Range">
          {RANGES.map((r) => (
            <button key={r.days} role="tab" aria-selected={days === r.days} className={`tab ${days === r.days ? "active" : ""}`} onClick={() => setDays(r.days)}>
              {r.label}
            </button>
          ))}
        </div>
        <span className="muted small">Computed from your local database{stats ? ` · days in ${stats.range.timezone}` : ""}</span>
      </div>

      {error && <div className="card state-bad small">Could not load stats: {error}. Is the API running?</div>}

      {stats && t && (
        <>
          <section className="tiles">
            <Tile label="Emails sent" value={t.sent} sub={t.testSent ? `+ ${t.testSent} dry-run test${t.testSent === 1 ? "" : "s"}` : undefined} />
            <Tile label="Reply rate" value={pct(t.replyRate)} sub={`${t.replied} repl${t.replied === 1 ? "y" : "ies"}`} />
            <Tile label="Interviews" value={t.interviews} sub={t.rejected ? `${t.rejected} rejected` : undefined} />
            <Tile label="Follow-ups sent" value={t.followupsSent} sub={`${t.repliedAfterFollowup} replied after one`} />
            <Tile label="Bounced" value={t.bounced} />
            <Tile label="Applied manually" value={t.applied} sub={`${t.notesWritten} note${t.notesWritten === 1 ? "" : "s"} written`} />
          </section>
          <p className="muted small">
            Now: {t.toReview} draft{t.toReview === 1 ? "" : "s"} to review · {t.queued} queued to send.
          </p>

          <Funnel stats={stats} />

          <BarChart
            title="Emails sent per day"
            days={stats.daily.days}
            series={[
              { key: "email", label: "First emails", values: stats.daily.sent.email },
              { key: "followup", label: "Follow-ups", values: stats.daily.sent.followup },
            ]}
            empty="No real emails sent in this range."
          />
          <BarChart title="Posts captured per day" days={stats.daily.days} series={[{ key: "captured", label: "Posts", values: stats.daily.captured }]} empty="No posts captured in this range." />
          <BarChart
            title="LLM calls per day"
            days={stats.daily.days}
            series={providers.slice(0, 3).map((p) => ({ key: p, label: p, values: stats.daily.llm[p] }))}
            empty="No LLM calls in this range."
          />

          <section className="card">
            <div className="card-head">
              <h3>Which resume gets replies</h3>
            </div>
            {stats.resumes.length === 0 ? (
              <p className="muted small">No real emails sent in this range.</p>
            ) : (
              <div className="table-wrap">
                <table className="data small">
                  <thead>
                    <tr>
                      <th>Resume</th>
                      <th>Sent</th>
                      <th>Replies</th>
                      <th>Reply rate</th>
                      <th>Interviews</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stats.resumes.map((r) => (
                      <tr key={r.resume}>
                        <td>{r.resume}</td>
                        <td>{r.sent}</td>
                        <td>{r.replied}</td>
                        <td>{pct(r.sent ? r.replied / r.sent : null)}</td>
                        <td>{r.interviews}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="card">
            <div className="card-head">
              <h3>Why posts were dropped</h3>
              <span className="muted small">top reasons, posts captured in this range</span>
            </div>
            {stats.reasons.length === 0 ? (
              <p className="muted small">Nothing dropped in this range.</p>
            ) : (
              <div className="table-wrap">
                <table className="data small">
                  <thead>
                    <tr>
                      <th>Stage</th>
                      <th>Reason</th>
                      <th>Posts</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stats.reasons.map((r) => (
                      <tr key={`${r.stage}|${r.reason}`}>
                        <td className="muted">{r.stage}</td>
                        <td>{r.reason}</td>
                        <td>{r.count}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="card">
            <div className="card-head">
              <h3>LLM usage</h3>
              <span className="muted small">
                today {stats.llm.usedToday} / {stats.llm.budget} calls (daily budget)
              </span>
            </div>
            {stats.llm.byTask.length === 0 ? (
              <p className="muted small">No LLM calls in this range.</p>
            ) : (
              <div className="table-wrap">
                <table className="data small">
                  <thead>
                    <tr>
                      <th>Task</th>
                      <th>OK</th>
                      <th>Failed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stats.llm.byTask.map((r) => (
                      <tr key={r.task}>
                        <td>{{ extract: "Read a post", draft: "Write an email", note: "Write a note" }[r.task] ?? r.task}</td>
                        <td>{r.ok}</td>
                        <td>{r.failed}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
