import type { Today } from "../lib/api";

// Side menu (019): pages with icons and live counts, plus the dry-run / sending notice.

export type View = "inbox" | "ready" | "settings" | "welcome";

// 046: three screens. Today / Stats / Guide live in the Overview drawer.
const ICON: Record<string, string> = {
  inbox: "M4 13l2.5-8h11L20 13v6H4zM4 13h5l1 2h4l1-2h5",
  ready: "M4 6h16v12H4zM4 7l8 6 8-6",
  settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4",
  overview: "M5 20V11M12 20V4M19 20v-7",
};

const ITEMS: { id: View; label: string }[] = [
  { id: "inbox", label: "Inbox" },
  { id: "ready", label: "Ready" },
  { id: "settings", label: "Settings" },
];

export function Sidebar({ view, today, setupNeeded, onOverview }: { view: View; today: Today | null; setupNeeded: boolean; onOverview: () => void }) {
  const count = (id: View): number | null => {
    if (!today) return null;
    if (id === "inbox") return today.counts.toDecide || null;
    if (id === "ready") return today.counts.toReview || null;
    return null;
  };
  const s = today?.send;
  return (
    <aside className="sidebar">
      <a className="brand" href="#/inbox">
        <span className="brand-mark" aria-hidden="true">
          H
        </span>
        <span className="brand-name">HireLoop</span>
      </a>
      <nav className="side-nav" aria-label="Main">
        {ITEMS.map((it) => {
          const n = count(it.id);
          const active = view === it.id || (it.id === "settings" && view === "welcome");
          return (
            <a key={it.id} href={`#/${it.id}`} className={active ? "active" : ""} aria-current={active ? "page" : undefined}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d={ICON[it.id]} />
              </svg>
              {it.label}
              {n !== null && <span className="count">{n}</span>}
              {it.id === "settings" && setupNeeded && <span className="dot bad inline" style={{ marginLeft: "auto" }} aria-label="needs attention" />}
            </a>
          );
        })}
        <button type="button" className="side-overview" onClick={onOverview} title="Today, Stats and Guide">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={ICON.overview} />
          </svg>
          Overview
        </button>
      </nav>
      {s && (
        <div className={`side-note ${s.dryRun || s.paused || !s.configured ? "warn" : "ok"}`}>
          {!s.configured ? (
            <>
              <strong>Gmail not set up</strong>
              <br />
              Emails can't be sent yet.
            </>
          ) : s.paused ? (
            <>
              <strong>Sending paused</strong>
              <br />
              Resume it in Ready → Queued.
            </>
          ) : s.dryRun ? (
            <>
              <strong>Dry run is on</strong>
              <br />
              Approved emails go to you, not HR.
            </>
          ) : (
            <>
              <strong>Sending is live</strong>
              <br />
              {s.open ? `Window open until ${s.until}` : `Next window: ${s.nextOpen ?? "not set"}`}
            </>
          )}
        </div>
      )}
    </aside>
  );
}
