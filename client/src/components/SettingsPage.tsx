import { useState, type ReactNode } from "react";
import { CompanyFinder } from "./CompanyFinder";
import type { HealthState } from "../lib/useHealth";
import { HealthCard } from "./HealthCard";
import { PreferencesForm } from "./PreferencesForm";
import { ProfileCard } from "./ProfileCard";
import { ResumeJaSetup } from "./ResumeJaSetup";
import { CvSetup } from "./CvSetup";
import { ResumeSetup } from "./ResumeSetup";
import { TextFileEditor } from "./SettingsEditors";
import { SourcesCard } from "./SourcesCard";

// Settings (046; was Setup): five sections, one open at a time.

type Section = "profile" | "jobs" | "sources" | "email" | "system";
const KEY = "hireloop.settingsSection";

export function SettingsPage({ health }: { health: HealthState }) {
  const online = health.kind === "online";
  const profile = online ? (health.health.profile ?? null) : null;
  const sendOk = online && !!health.health.send?.configured && !!health.health.send.fromOk;
  const emailOk = online && health.health.profile.files.email?.state === "ok";
  const [sourcesRev, setSourcesRev] = useState(0); // 047: reload the Sources editor after Add to watchlist
  const [open, setOpen] = useState<Section | null>(() => (localStorage.getItem(KEY) as Section | null) ?? (profile && !profile.ready ? "profile" : null));
  const toggle = (s: Section) => {
    const next = open === s ? null : s;
    setOpen(next);
    if (next) localStorage.setItem(KEY, next);
    else localStorage.removeItem(KEY);
  };

  const sections: { id: Section; title: string; sub: string; state?: "ok" | "warn" | "bad"; body: ReactNode }[] = [
    {
      id: "profile",
      title: "Profile",
      sub: "Who you are: profile.md, the resume and CV sources Claude tailors from, and the Japanese resume.",
      state: profile ? (profile.ready ? "ok" : "bad") : undefined,
      body: (
        <>
          <ProfileCard profile={profile} />
          {online && <TextFileEditor name="profile" title="profile.md" help="Plain Markdown. Drafts may only claim what's written here." />}
          {online && <ResumeSetup />}
          {online && <CvSetup />}
          {online && <ResumeJaSetup />}
        </>
      ),
    },
    {
      id: "jobs",
      title: "What jobs I want",
      sub: "Roles, experience, places, salary, rules, and sending (dry run, hours, daily cap).",
      body: online ? <PreferencesForm /> : null,
    },
    {
      id: "sources",
      title: "Sources",
      sub: "Job boards, Google Jobs searches, the daily fetch time, and Find companies.",
      body: online ? (
        <>
          <CompanyFinder onAdded={() => setSourcesRev((n) => n + 1)} />
          <SourcesCard key={sourcesRev} />
        </>
      ) : null,
    },
    {
      id: "email",
      title: "Email",
      sub: "The email template, your resume links, and follow-ups.",
      state: online ? (emailOk ? "ok" : "bad") : undefined,
      body: online ? <TextFileEditor name="email" title="Email template & resumes" /> : null,
    },
    {
      id: "system",
      title: "System",
      sub: "Server, model keys, Claude and Gmail.",
      state: health.kind === "offline" ? "bad" : online ? (sendOk ? "ok" : "warn") : undefined,
      body: (
        <>
          <HealthCard state={health} />
          <p className="small muted">
            API keys and the Gmail app password stay in <span className="mono">server/.env</span>: the wizard shows how to set them.{" "}
            <a href="#/welcome">Run setup wizard</a>
          </p>
        </>
      ),
    },
  ];

  return (
    <main className="main">
      <header className="page-head">
        <div>
          <h1>Settings</h1>
          <p>Changes are checked as you type and used right away (no restart).</p>
        </div>
        <a className="btn" href="#/welcome">
          Run setup wizard
        </a>
      </header>
      <div className="accordion">
        {sections.map((x) => (
          <section key={x.id} className={`card acc ${open === x.id ? "open" : ""}`}>
            <button type="button" className="acc-head" aria-expanded={open === x.id} onClick={() => toggle(x.id)}>
              {x.state && <span className={`dot ${x.state}`} aria-hidden="true" />}
              <span className="acc-title">
                <strong>{x.title}</strong>
                <span className="small muted">{x.sub}</span>
              </span>
              <span className="acc-chev" aria-hidden="true">
                {open === x.id ? "▾" : "▸"}
              </span>
            </button>
            {open === x.id && <div className="acc-body">{x.body ?? <p className="muted small">The API is offline: run npm run dev.</p>}</div>}
          </section>
        ))}
      </div>
    </main>
  );
}
