import { Fragment, useCallback, useEffect, useState } from "react";
import { postsApi, type Country, type PostList } from "../lib/api";
import { COUNTRY_KEY, COUNTRY_TABS, PostRow, savedCountry } from "./PostParts";
import { ProcessBar } from "./ProcessBar";
import { FetchJobsButton } from "./SourcesCard";

// Inbox (046): two tabs.
//   New posts: captured, waiting for Process (nothing to decide yet).
//   Matched:   jobs that fit you, to Accept or Reject. Filter: Has email / Has phone / Apply manually. Sort: newest or best.
// History (bottom link) holds what you rejected and what the pipeline dropped, each with its reason.

const POLL_MS = 5000;
const PAGE = 50;
const DAY = 86_400_000;

type Tab = "matched" | "new";
type Hist = "rejected" | "filtered_out" | "flagged" | "error";
type Has = "all" | "email" | "phone" | "apply";
type Sort = "recent" | "score";

const HISTORY: { id: Hist; label: string; hint: string }[] = [
  { id: "rejected", label: "Rejected", hint: "Jobs you rejected (or whose email you rejected). Undo puts one back in Matched." },
  { id: "filtered_out", label: "Filtered out", hint: "Dropped by the free pre-filter, not a job, or not fitting your rules. Each row says why." },
  { id: "flagged", label: "Flagged", hint: "Posts you marked “Wrong?”." },
  { id: "error", label: "Errors", hint: "The model couldn't read these. Process tries them again." },
];
const HAS: { id: Has; label: string; hint: string }[] = [
  { id: "all", label: "All", hint: "every job you can accept" },
  { id: "email", label: "✉ Has email", hint: "Accept → Claude drafts the email for you" },
  { id: "phone", label: "📞 Has phone", hint: "you can call HR" },
  { id: "apply", label: "🔗 Apply manually", hint: "no email: you apply through its link" },
];

const store = <T extends string>(key: string, ok: readonly T[], dflt: T): [() => T, (v: T) => void] => [
  () => {
    const v = localStorage.getItem(key) as T | null;
    return v && ok.includes(v) ? v : dflt;
  },
  (v) => localStorage.setItem(key, v),
];
const [savedTab, saveTab] = store<Tab>("hireloop.inboxTab", ["matched", "new"], "matched");
const [savedHas, saveHas] = store<Has>("hireloop.inboxHas", ["all", "email", "phone", "apply"], "all");
const [savedSort, saveSort] = store<Sort>("hireloop.inboxSort", ["recent", "score"], "recent");

const dayLabel = (ms: number) => {
  const start = new Date().setHours(0, 0, 0, 0);
  if (ms >= start) return "Today";
  if (ms >= start - DAY) return "Yesterday";
  return new Date(ms).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
};

export function InboxPage() {
  const [tab, setTab] = useState<Tab>(savedTab);
  const [hist, setHist] = useState<Hist | null>(null);
  const [has, setHas] = useState<Has>(savedHas);
  const [sort, setSort] = useState<Sort>(savedSort);
  const [openId, setOpenId] = useState<number | null>(null);
  const [country, setCountry] = useState<Country | "all">(savedCountry);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [data, setData] = useState<PostList | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const fetchList = useCallback(async () => {
    try {
      const base = hist
        ? { status: hist === "flagged" ? "all" : hist, flagged: hist === "flagged" ? (1 as const) : undefined }
        : tab === "new"
          ? { status: "new" }
          : { status: "to_approve", sort, has: has === "all" ? undefined : has };
      const d = await postsApi.list({ ...base, q: query, limit, country: country === "all" ? undefined : country });
      if (!d.ok) throw new Error("API error");
      setData(d);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [hist, tab, sort, has, query, limit, country]);

  useEffect(() => {
    fetchList();
    const id = setInterval(fetchList, POLL_MS);
    return () => clearInterval(id);
  }, [fetchList]);

  const reset = () => {
    setLimit(PAGE);
    setOpenId(null);
  };
  const goTab = (t: Tab) => {
    setTab(t);
    saveTab(t);
    setHist(null);
    reset();
  };
  const goHist = (h: Hist | null) => {
    setHist(h);
    reset();
    window.scrollTo(0, 0);
  };

  const counts = data?.counts ?? {};
  const newCount = counts.new ?? 0;
  const pending = newCount + (counts.error ?? 0);
  const matchedCount = data?.views?.to_approve ?? 0;
  const histCount = (h: Hist) => (h === "flagged" ? (data?.flagged ?? 0) : (counts[h] ?? 0));
  const anyPosts = Object.entries(counts).some(([s, n]) => s !== "duplicate" && n > 0);
  const h = HISTORY.find((x) => x.id === hist);
  const showDays = !h && (tab === "new" || sort === "recent");

  return (
    <div className="main wide posts-page">
      <header className="page-head">
        <div>
          <h1>{h ? `History · ${h.label}` : "Inbox"}</h1>
          <p>
            {h
              ? h.hint
              : tab === "new"
                ? "Posts the extension or Fetch jobs found. Press Process: the ones that fit you move to Matched."
                : "Jobs that fit you. Accept the ones you want: Claude drafts the email and resume, and they appear in Ready."}
          </p>
        </div>
        {h && (
          <button className="btn" onClick={() => goHist(null)}>
            ← Back to Inbox
          </button>
        )}
      </header>

      {!h && (
        <div className="big-tabs" role="tablist" aria-label="Inbox">
          <button role="tab" aria-selected={tab === "new"} className={`big-tab ${tab === "new" ? "active" : ""}`} onClick={() => goTab("new")}>
            <span className="big-tab-n">{newCount}</span>
            <span className="big-tab-text">
              <strong>New posts</strong>
              <span className="small muted">waiting for Process</span>
            </span>
          </button>
          <span className="big-tab-arrow" aria-hidden="true">
            →
          </span>
          <button role="tab" aria-selected={tab === "matched"} className={`big-tab ${tab === "matched" ? "active" : ""}`} onClick={() => goTab("matched")}>
            <span className="big-tab-n">{matchedCount}</span>
            <span className="big-tab-text">
              <strong>Matched</strong>
              <span className="small muted">ready for you to accept</span>
            </span>
          </button>
        </div>
      )}

      {!h && tab === "new" && <ProcessBar pending={pending} onChange={fetchList} extra={<FetchJobsButton onDone={fetchList} />} />}

      {h && (
        <div className="segments" role="tablist" aria-label="History">
          {HISTORY.map((x) => (
            <button key={x.id} role="tab" aria-selected={hist === x.id} className={`seg ${hist === x.id ? "active" : ""}`} onClick={() => goHist(x.id)}>
              {x.label} <span className="count">{histCount(x.id)}</span>
            </button>
          ))}
        </div>
      )}

      {!h && tab === "matched" && (
        <div className="filter-bar">
          <div className="has-chips" role="radiogroup" aria-label="Show">
            {HAS.map((x) => {
              const n = x.id === "all" ? matchedCount : data?.has_counts?.[x.id];
              return (
                <button
                  key={x.id}
                  role="radio"
                  aria-checked={has === x.id}
                  title={x.hint}
                  className={`has-chip ${has === x.id ? "active" : ""}`}
                  onClick={() => {
                    setHas(x.id);
                    saveHas(x.id);
                    reset();
                  }}
                >
                  {x.label}
                  {n !== undefined && <span className="count">{n}</span>}
                </button>
              );
            })}
          </div>
          <label className="small sort-pick">
            Sort{" "}
            <select
              value={sort}
              onChange={(e) => {
                const v = e.target.value as Sort;
                setSort(v);
                saveSort(v);
                reset();
              }}
            >
              <option value="recent">Newest first</option>
              <option value="score">Best match first</option>
            </select>
          </label>
        </div>
      )}

      <div className="toolbar">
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
        </div>
        <input className="search" type="search" placeholder="Search text, author, company…" value={search} onChange={(e) => (setSearch(e.target.value), setLimit(PAGE))} />
      </div>

      {error && <div className="card state-bad small">Could not load jobs: {error}. Is the API running?</div>}

      {data && data.total === 0 && (
        <section className="card muted">
          {h || query || country !== "all" || (tab === "matched" && has !== "all") ? (
            <p>Nothing here.</p>
          ) : tab === "new" ? (
            <p>No new posts. Scroll LinkedIn, open job sites, or press Fetch jobs now.</p>
          ) : anyPosts ? (
            <p>
              Nothing to accept right now.
              {pending ? (
                <>
                  {" "}
                  {pending} new post{pending === 1 ? "" : "s"} waiting:{" "}
                  <button className="linkish" onClick={() => goTab("new")}>
                    open New posts and press Process
                  </button>
                  .
                </>
              ) : (
                " Scroll LinkedIn, open job sites, or Fetch jobs to find more."
              )}
            </p>
          ) : (
            <>
              <h2>No posts captured yet</h2>
              <ol className="next">
                <li>
                  Load the extension: <span className="mono">chrome://extensions</span> → Developer mode → Load unpacked → pick the <span className="mono">extension/</span>{" "}
                  folder.
                </li>
                <li>Open LinkedIn (feed or a search for posts) and scroll as usual, or press Fetch jobs.</li>
                <li>Open New posts and press Process: the jobs that fit you appear in Matched.</li>
              </ol>
            </>
          )}
        </section>
      )}

      {data && data.posts.length > 0 && (
        <section className="card rows" aria-label={h ? h.label : tab === "new" ? "New posts" : "Matched jobs"}>
          <div className="rows-head" aria-hidden="true">
            <span>Author</span>
            <span>Job</span>
            <span>{showDays ? "Found" : "Posted"}</span>
            <span>{h ? "Why" : tab === "new" ? "Status" : "Accept?"}</span>
            <span>Score</span>
          </div>
          {data.posts.map((p, i) => {
            const day = showDays ? dayLabel(p.seen_at) : null;
            const showDay = day !== null && (i === 0 || dayLabel(data.posts[i - 1].seen_at) !== day);
            return (
              <Fragment key={p.id}>
                {showDay && <div className="rows-day">{day}</div>}
                <PostRow post={p} open={openId === p.id} onToggle={() => setOpenId(openId === p.id ? null : p.id)} onChange={fetchList} />
              </Fragment>
            );
          })}
        </section>
      )}

      {data && data.total > data.posts.length && (
        <button className="more" onClick={() => setLimit(limit + PAGE)}>
          Show more ({data.total - data.posts.length} left)
        </button>
      )}

      {!h && data && (
        <nav className="history-link small" aria-label="History">
          <strong>History</strong>
          {HISTORY.map((x) => (
            <button key={x.id} className="linkish" onClick={() => goHist(x.id)}>
              {histCount(x.id)} {x.label.toLowerCase()}
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}
