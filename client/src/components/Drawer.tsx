import { useEffect, useState } from "react";
import type { Health, Today } from "../lib/api";
import { GuidePage } from "./GuidePage";
import { StatsPage } from "./StatsPage";
import { TodayPanel } from "./TodayPanel";

// Overview drawer (046): Today, Stats and Guide on the right, over whichever screen you're on. Closed by default.

export type DrawerSection = "today" | "stats" | "guide";
const SECTIONS: { id: DrawerSection; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "stats", label: "Stats" },
  { id: "guide", label: "Guide" },
];

export function Drawer({ open, section, onSection, onClose, today, health }: {
  open: boolean;
  section: DrawerSection;
  onSection: (s: DrawerSection) => void;
  onClose: () => void;
  today: Today | null;
  health: Health | null;
}) {
  const [greetingHour, setHour] = useState(() => new Date().getHours());
  useEffect(() => {
    if (!open) return;
    setHour(new Date().getHours());
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  const greeting = greetingHour < 12 ? "Good morning" : greetingHour < 17 ? "Good afternoon" : "Good evening";
  return (
    <>
      <div className="drawer-scrim" onClick={onClose} aria-hidden="true" />
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="Overview">
        <header className="drawer-head">
          <div>
            <span className="tiny muted">{new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</span>
            <h2>{greeting}</h2>
          </div>
          <button className="btn" onClick={onClose} aria-label="Close overview" autoFocus>
            ×
          </button>
        </header>
        <div className="segments" role="tablist" aria-label="Overview">
          {SECTIONS.map((x) => (
            <button key={x.id} role="tab" aria-selected={section === x.id} className={`seg ${section === x.id ? "active" : ""}`} onClick={() => onSection(x.id)}>
              {x.label}
            </button>
          ))}
        </div>
        <div className="drawer-body" onClick={(e) => (e.target as HTMLElement).closest("a[href^='#/']") && onClose()}>
          {section === "today" ? <TodayPanel today={today} /> : section === "stats" ? <StatsPage /> : <GuidePage today={today} health={health} />}
        </div>
      </aside>
    </>
  );
}
