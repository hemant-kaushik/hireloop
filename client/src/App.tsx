import { useEffect, useState } from "react";
import { DraftsPage } from "./components/DraftsPage";
import { HealthCard } from "./components/HealthCard";
import { PostsPage } from "./components/PostsPage";
import { ProfileCard } from "./components/ProfileCard";
import { PreferencesForm } from "./components/PreferencesForm";
import { TextFileEditor } from "./components/SettingsEditors";
import { StatsPage } from "./components/StatsPage";
import { Wizard, wizardSeen } from "./components/Wizard";
import { useHealth } from "./lib/useHealth";

type View = "posts" | "drafts" | "stats" | "setup" | "welcome";
const VIEWS: View[] = ["posts", "drafts", "stats", "setup", "welcome"];
const viewFromHash = (): View => VIEWS.find((v) => location.hash === `#/${v}`) ?? "posts";

export function App() {
  const health = useHealth();
  const [view, setView] = useState<View>(viewFromHash);

  useEffect(() => {
    const onHash = () => setView(viewFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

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
    <div className="app">
      <header className="topbar">
        <h1>HireLoop</h1>
        <nav className="nav">
          <a href="#/posts" className={view === "posts" ? "active" : ""}>
            Posts
          </a>
          <a href="#/drafts" className={view === "drafts" ? "active" : ""}>
            Drafts
          </a>
          <a href="#/stats" className={view === "stats" ? "active" : ""}>
            Stats
          </a>
          <a href="#/setup" className={view === "setup" ? "active" : ""}>
            Setup {setupNeeded && <span className="dot bad inline" aria-label="needs attention" />}
          </a>
        </nav>
      </header>

      {view === "welcome" ? (
        <Wizard />
      ) : view === "setup" ? (
        <main className="main">
          <HealthCard state={health} />
          {health.kind !== "loading" && <ProfileCard profile={profile} />}
          <section className="card">
            <div className="card-head">
              <h2>Edit your settings</h2>
              <a className="btn" href="#/welcome">
                Run setup wizard
              </a>
            </div>
            <p className="small muted">
              Changes are checked as you type and used right away (no restart). API keys and the Gmail app password stay in server/.env: the wizard shows how to
              set them.
            </p>
          </section>
          {online && (
            <>
              <TextFileEditor name="profile" title="Profile" help="Plain Markdown. Drafts may only claim what's written here." />
              <PreferencesForm />
              <TextFileEditor name="email" title="Email template & resumes" />
            </>
          )}
        </main>
      ) : (
        <>
          {setupNeeded && (
            <div className="banner small">
              {health.kind === "offline" ? "The API is offline. " : "Your profile isn't set up yet. "}
              <a href="#/setup">Open Setup</a>
            </div>
          )}
          {view === "drafts" ? <DraftsPage /> : view === "stats" ? <StatsPage /> : <PostsPage />}
        </>
      )}
    </div>
  );
}
