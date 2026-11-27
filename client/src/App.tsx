import { useCallback, useEffect, useState } from "react";
import { DraftsPage } from "./components/DraftsPage";
import { GuidePage } from "./components/GuidePage";
import { HealthCard } from "./components/HealthCard";
import { PostsPage } from "./components/PostsPage";
import { PreferencesForm } from "./components/PreferencesForm";
import { ProfileCard } from "./components/ProfileCard";
import { SearchCard } from "./components/SearchCard";
import { SourcesCard } from "./components/SourcesCard";
import { TextFileEditor } from "./components/SettingsEditors";
import { Sidebar, type View } from "./components/Sidebar";
import { StatsPage } from "./components/StatsPage";
import { TodayPage } from "./components/TodayPage";
import { Wizard, wizardSeen } from "./components/Wizard";
import { ProfilesCard } from "./components/ProfilesCard";
import { profilesApi, todayApi, type ProfileInfo, type Today } from "./lib/api";
import { useHealth } from "./lib/useHealth";

const VIEWS: View[] = ["today", "posts", "drafts", "stats", "setup", "guide", "welcome"];
const viewFromHash = (): View => VIEWS.find((v) => location.hash === `#/${v}`) ?? "today";
const TODAY_POLL_MS = 10_000;

export function App() {
  const health = useHealth();
  const [view, setView] = useState<View>(viewFromHash);
  const [today, setToday] = useState<Today | null>(null);
  const [profiles, setProfiles] = useState<ProfileInfo[]>([]); // 030

  const loadProfiles = useCallback(() => {
    profilesApi.list().then((r) => setProfiles(r.profiles), () => null);
  }, []);
  useEffect(loadProfiles, [loadProfiles, view]);

  useEffect(() => {
    const onHash = () => {
      setView(viewFromHash());
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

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
      <Sidebar view={view} today={today} setupNeeded={setupNeeded} profiles={profiles} />
      <div className="content">
        {setupNeeded && view !== "setup" && view !== "welcome" && (
          <div className="banner small">
            {health.kind === "offline" ? "The API is offline: run npm run dev. " : "Your profile isn't set up yet. "}
            <a href="#/setup">Open Setup</a>
          </div>
        )}
        {view === "welcome" ? (
          <Wizard />
        ) : view === "setup" ? (
          <main className="main">
            <header className="page-head">
              <div>
                <h1>Setup</h1>
                <p>Status of your files and keys, and editors for your settings.</p>
              </div>
              <a className="btn" href="#/welcome">
                Run setup wizard
              </a>
            </header>
            <HealthCard state={health} />
            {health.kind !== "loading" && <ProfileCard profile={profile} />}
            <p className="small muted">
              Changes are checked as you type and used right away (no restart). API keys and the Gmail app password stay in server/.env: the wizard shows how to
              set them.
            </p>
            {online && (
              <>
                <ProfilesCard profiles={profiles} onChange={loadProfiles} />
                <TextFileEditor name="profile" title="Profile" help="Plain Markdown. Drafts may only claim what's written here." />
                <PreferencesForm />
                <SearchCard />
                <SourcesCard />
                <TextFileEditor name="email" title="Email template & resumes" />
              </>
            )}
          </main>
        ) : view === "drafts" ? (
          <DraftsPage />
        ) : view === "stats" ? (
          <StatsPage />
        ) : view === "guide" ? (
          <GuidePage today={today} health={online ? health.health : null} />
        ) : view === "posts" ? (
          <PostsPage />
        ) : (
          <TodayPage today={today} onChange={loadToday} />
        )}
      </div>
    </div>
  );
}
