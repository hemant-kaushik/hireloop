import type { ProfileInfo, Today } from "../lib/api";
import { ProfileSwitcher } from "./ProfilesCard";

// Side menu (019): pages with icons and live counts, plus the dry-run / sending notice.

export type View = "today" | "posts" | "drafts" | "stats" | "setup" | "guide" | "welcome";

const ICON: Record<string, string> = {
  today: "M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
  posts: "M4 6h16M4 12h16M4 18h10",
  drafts: "M4 6h16v12H4zM4 7l8 6 8-6",
  stats: "M5 20V11M12 20V4M19 20v-7",
  setup: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4",
  guide: "M5 4h10a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h10",
};

const ITEMS: { id: View; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "posts", label: "Posts" },
  { id: "drafts", label: "Drafts" },
  { id: "stats", label: "Stats" },
  { id: "setup", label: "Setup" },
  { id: "guide", label: "Guide" },
];

export function Sidebar({ view, today, setupNeeded, profiles }: { view: View; today: Today | null; setupNeeded: boolean; profiles: ProfileInfo[] }) {
  const count = (id: View): number | null => {
    if (!today) return null;
    if (id === "posts") return today.counts.newPosts || null;
    if (id === "drafts") return today.counts.toReview || null;
    return null;
  };
  const s = today?.send;
  return (
    <aside className="sidebar">
      <a className="brand" href="#/today">
        <span className="brand-mark" aria-hidden="true">
          H
        </span>
        <span className="brand-name">HireLoop</span>
      </a>
      <ProfileSwitcher profiles={profiles} />
      <nav className="side-nav" aria-label="Main">
        {ITEMS.map((it) => {
          const n = count(it.id);
          const active = view === it.id || (it.id === "setup" && view === "welcome");
          return (
            <a key={it.id} href={`#/${it.id}`} className={active ? "active" : ""} aria-current={active ? "page" : undefined}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d={ICON[it.id]} />
              </svg>
              {it.label}
              {n !== null && <span className="count">{n}</span>}
              {it.id === "setup" && setupNeeded && <span className="dot bad inline" style={{ marginLeft: "auto" }} aria-label="needs attention" />}
            </a>
          );
        })}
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
              Resume it on the Drafts page.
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
