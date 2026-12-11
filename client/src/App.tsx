import { useCallback, useEffect, useState } from "react";
import { Drawer, type DrawerSection } from "./components/Drawer";
import { InboxPage } from "./components/InboxPage";
import { ReadyPage } from "./components/ReadyPage";
import { SettingsPage } from "./components/SettingsPage";
import { Sidebar, type View } from "./components/Sidebar";
import { Wizard, wizardSeen } from "./components/Wizard";
import { todayApi, type Today } from "./lib/api";
import { useHealth } from "./lib/useHealth";

// 046: three screens (Inbox → Ready → Settings) and the Overview drawer (Today / Stats / Guide).
// Old links still work: #/posts → Inbox, #/drafts → Ready, #/setup → Settings, #/today|stats|guide → the drawer.
const VIEWS: View[] = ["inbox", "ready", "settings", "welcome"];
const OLD: Record<string, View> = { posts: "inbox", drafts: "ready", setup: "settings" };
const DRAWER_LINKS: DrawerSection[] = ["today", "stats", "guide"];
const hashName = () => location.hash.replace(/^#\//, "");
const viewFromHash = (): View => VIEWS.find((v) => v === hashName()) ?? OLD[hashName()] ?? "inbox";
const TODAY_POLL_MS = 10_000;

export function App() {
  const health = useHealth();
  const [view, setView] = useState<View>(viewFromHash);
  const [today, setToday] = useState<Today | null>(null);
  const [drawer, setDrawer] = useState<DrawerSection | null>(() => DRAWER_LINKS.find((d) => d === hashName()) ?? null);
  const [lastSection, setLastSection] = useState<DrawerSection>("today");
  const closeDrawer = useCallback(() => setDrawer(null), []);
  useEffect(() => {
    const onHash = () => {
      const name = hashName();
      const section = DRAWER_LINKS.find((d) => d === name);
      if (section) {
        setDrawer(section); // an old #/today|stats|guide link opens the drawer over the current screen
        history.replaceState(null, "", `#/${view}`);
        return;
      }
      setDrawer(null); // a link inside the drawer goes to its screen and closes it
      setView(viewFromHash());
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [view]);

  // One summary call feeds the side-menu counts and the Today page (019).
  const loadToday = useCallback(() => {
    todayApi.get().then(setToday, () => null);
  }, []);
  useEffect(() => {
    loadToday();
    const id = setInterval(loadToday, TODAY_POLL_MS);
    return () => clearInterval(id);
  }, [loadToday, view]);

  const online = health.kind === "online";
  const offline = health.kind === "offline";
  const profile = online ? (health.health.profile ?? null) : null;
  const setupNeeded = offline || (profile !== null && !profile.ready);

  // First run (018): open the wizard once when setup is incomplete, unless it was finished or skipped in this browser.
  const incomplete =
    online && (!health.health.profile.ready || health.health.profile.files.email?.state !== "ok" || !health.health.llm?.providers.some((p) => p.configured));
  useEffect(() => {
    if (incomplete && !wizardSeen() && view !== "welcome") location.hash = "#/welcome";
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomplete]);

  return (
    <div className="shell">
      <Sidebar view={view} today={today} setupNeeded={setupNeeded} onOverview={() => setDrawer(lastSection)} />
      <div className="content">
        {setupNeeded && view !== "settings" && view !== "welcome" && (
          <div className="banner small">
            {health.kind === "offline" ? "The API is offline: run npm run dev. " : "Your profile isn't set up yet. "}
            <a href="#/settings">Open Settings</a>
          </div>
        )}
        {view === "welcome" ? <Wizard /> : view === "settings" ? <SettingsPage health={health} /> : view === "ready" ? <ReadyPage /> : <InboxPage />}
      </div>
      <Drawer
        open={drawer !== null}
        section={drawer ?? lastSection}
        onSection={(x) => {
          setDrawer(x);
          setLastSection(x);
        }}
        onClose={closeDrawer}
        today={today}
        health={online ? health.health : null}
      />
    </div>
  );
}
