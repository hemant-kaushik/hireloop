import { useCallback, useEffect, useState } from "react";
import { envVar, currentProfile, api, sendApi, settingsApi, type Health, type Secrets } from "../lib/api";
import { PreferencesForm } from "./PreferencesForm";
import { TextFileEditor } from "./SettingsEditors";

// First-run wizard (018). Keys and the Gmail app password are never typed here: the steps show what's set,
// the exact server/.env lines, and Test buttons (CLAUDE.md: secrets only in server/.env).

// "done" | "skipped", per browser and per profile (030: a new profile gets its own first-run wizard)
const wizardKey = () => (currentProfile() === "default" ? "hireloop.wizard" : `hireloop.wizard.${currentProfile()}`);
export function wizardSeen(): boolean {
  try {
    return !!localStorage.getItem(wizardKey());
  } catch {
    return true; // storage blocked: don't keep redirecting
  }
}
function markWizard(v: "done" | "skipped") {
  try {
    localStorage.setItem(wizardKey(), v);
  } catch {
    /* fine: it just may show again */
  }
}

type Step = { id: string; title: string; done: (h: Health | null, s: Secrets | null) => boolean };
const STEPS: Step[] = [
  { id: "keys", title: "LLM keys", done: (_h, s) => !!s?.llm.some((p) => p.configured) },
  { id: "profile", title: "Your profile", done: (h) => h?.profile.files.profile.state === "ok" },
  { id: "preferences", title: "Preferences", done: (h) => h?.profile.files.preferences.state === "ok" },
  { id: "email", title: "Email & resumes", done: (h) => h?.profile.files.email?.state === "ok" },
  { id: "gmail", title: "Gmail", done: (_h, s) => !!s && !!s.gmail.user && s.gmail.passwordSet && s.gmail.fromOk },
  { id: "done", title: "Done", done: () => false },
];

function Env({ lines }: { lines: string[] }) {
  return <pre className="env mono small">{lines.join("\n")}</pre>;
}

function KeysStep({ secrets, reload }: { secrets: Secrets | null; reload: () => void }) {
  const [result, setResult] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const test = async () => {
    setBusy(true);
    try {
      const r = await settingsApi.testLlm();
      setResult(
        r.none
          ? ["No key is set yet (or the server wasn't restarted after editing server/.env)."]
          : r.results.map((x) => (x.ok ? `✓ ${x.name}: key works${x.modelAvailable === false ? `, but model "${x.model}" isn't available for it` : ` (model ${x.model})`}` : `✗ ${x.name}: ${x.error}`)),
      );
      reload();
    } catch (err) {
      setResult([err instanceof Error ? err.message : String(err)]);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card">
      <h3>1. Free LLM keys</h3>
      <p className="small">HireLoop reads posts and writes emails with free LLM tiers. You need at least one key; two gives a fallback.</p>
      <ul className="small status-list">
        {(secrets?.llm ?? []).map((p) => (
          <li key={p.name}>
            <span className={p.configured ? "state-ok" : "muted"}>{p.configured ? "✓" : "○"}</span> <strong>{p.name}</strong>{" "}
            <span className="muted">{p.configured ? `set · model ${p.model}` : "not set"}</span>
          </li>
        ))}
        {secrets && !secrets.envFile && <li className="state-warn">server/.env doesn't exist yet: create it (copy server/.env.example).</li>}
      </ul>
      <ol className="small next">
        <li>
          Gemini (main): <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">aistudio.google.com/apikey</a> → Create API key.
        </li>
        <li>
          Groq (fallback): <a href="https://console.groq.com/keys" target="_blank" rel="noreferrer">console.groq.com/keys</a> → Create API key.
        </li>
        <li>
          Add them to <span className="mono">server/.env</span> (no quotes), save, then <strong>restart</strong> <span className="mono">npm run dev</span>:
          <Env lines={["GEMINI_API_KEY=your-gemini-key", "GROQ_API_KEY=your-groq-key", "LLM_ORDER=gemini,groq"]} />
        </li>
      </ol>
      <p className="tiny muted">Keys stay in server/.env on this laptop. This page never shows or asks for them.</p>
      <div className="post-foot small">
        <button className="btn" onClick={test} disabled={busy}>
          {busy ? "Testing…" : "Test keys (free, no prompt sent)"}
        </button>
      </div>
      {result?.map((l) => (
        <div key={l} className={`small ${l.startsWith("✓") ? "state-ok" : "state-bad"}`}>
          {l}
        </div>
      ))}
    </section>
  );
}

function GmailStep({ secrets, reload }: { secrets: Secrets | null; reload: () => void }) {
  const [msgs, setMsgs] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    try {
      setMsgs([await fn()]);
    } catch (err) {
      setMsgs([`✗ ${err instanceof Error ? err.message : String(err)}`]);
    } finally {
      setBusy(false);
      reload();
    }
  };
  const g = secrets?.gmail;
  const email = g?.profileEmail ?? "you@gmail.com";
  return (
    <section className="card">
      <h3>5. Gmail</h3>
      <p className="small">Approved emails go out from your own Gmail, with an app password (not your normal password).</p>
      <ul className="small status-list">
        <li>
          <span className={g?.user ? "state-ok" : "muted"}>{g?.user ? "✓" : "○"}</span> {envVar("GMAIL_USER")}: <span className="mono">{g?.user ?? "not set"}</span>
        </li>
        <li>
          <span className={g?.passwordSet ? "state-ok" : "muted"}>{g?.passwordSet ? "✓" : "○"}</span> {envVar("GMAIL_APP_PASSWORD")}: {g?.passwordSet ? "set" : "not set"}
        </li>
        <li>
          <span className={g?.fromOk ? "state-ok" : "state-warn"}>{g?.fromOk ? "✓" : "!"}</span> Same address as the Email in profile.md
          {g?.profileEmail ? <span className="mono"> ({g.profileEmail})</span> : " (add an Email line to the Contact section)"}
        </li>
      </ul>
      <ol className="small next">
        <li>Turn on 2-step verification: Google Account → Security → 2-Step Verification.</li>
        <li>
          Open <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer">myaccount.google.com/apppasswords</a>, name it "HireLoop", click
          Create, and copy the 16-letter code.
        </li>
        <li>
          Add to <span className="mono">server/.env</span>, save, then <strong>restart</strong> <span className="mono">npm run dev</span>:
          <Env lines={[`${envVar("GMAIL_USER")}=${email}`, `${envVar("GMAIL_APP_PASSWORD")}=abcdefghijklmnop`]} />
        </li>
      </ol>
      <p className="tiny muted">Dry run is on by default (Preferences → Sending): approved emails go to you until you switch it off.</p>
      <div className="post-foot small">
        <button className="btn" disabled={busy} onClick={() => run(async () => `✓ Gmail login works for ${(await settingsApi.testGmail()).user}`)}>
          Test login (reads nothing)
        </button>
        <button className="btn" disabled={busy} onClick={() => run(async () => `✓ Test email sent to ${(await sendApi.test()).to}: check your inbox`)}>
          Send me a test email
        </button>
      </div>
      {msgs.map((m) => (
        <div key={m} className={`small ${m.startsWith("✓") ? "state-ok" : "state-bad"}`}>
          {m}
        </div>
      ))}
    </section>
  );
}

export function Wizard() {
  const [health, setHealth] = useState<Health | null>(null);
  const [secrets, setSecrets] = useState<Secrets | null>(null);
  const [step, setStep] = useState(0);
  const reload = useCallback(() => {
    api.health().then(setHealth, () => null);
    settingsApi.secrets().then(setSecrets, () => null);
  }, []);
  useEffect(() => {
    reload();
  }, [reload]);

  const leave = (v: "done" | "skipped") => {
    markWizard(v);
    location.hash = v === "done" ? "#/posts" : "#/setup";
  };
  const cur = STEPS[step];

  return (
    <main className="main wizard">
      <section className="card">
        <div className="card-head">
          <h2>Set up HireLoop</h2>
          <button className="linkish small" onClick={() => leave("skipped")}>
            Skip for now
          </button>
        </div>
        <ol className="stepper small">
          {STEPS.map((s, i) => {
            const done = s.done(health, secrets);
            return (
              <li key={s.id} className={i === step ? "current" : ""}>
                <button className="linkish" onClick={() => setStep(i)} aria-current={i === step ? "step" : undefined}>
                  <span className={done ? "state-ok" : "muted"}>{done ? "✓" : i + 1}</span> {s.title}
                </button>
              </li>
            );
          })}
        </ol>
      </section>

      {cur.id === "keys" && <KeysStep secrets={secrets} reload={reload} />}
      {cur.id === "profile" && (
        <TextFileEditor
          name="profile"
          title="2. Your profile"
          rows={26}
          onSaved={reload}
          help="Who you are: summary, skills, experience, projects, and a Contact section (Email, Phone, LinkedIn, GitHub). Email drafts may only claim what's written here. Replace every <…> placeholder."
        />
      )}
      {cur.id === "preferences" && <PreferencesForm onSaved={reload} />}
      {cur.id === "email" && (
        <TextFileEditor
          name="email"
          title="4. Email template & resumes"
          rows={28}
          onSaved={reload}
          help={
            <>
              Your resumes as Google Drive links (Drive → Share → "Anyone with the link" → Viewer → Copy link), your title for the signature, and the email and
              follow-up templates. <span className="mono">{"{{intro}}"}</span> and <span className="mono">{"{{highlights}}"}</span> are written by the LLM for each job.
            </>
          }
        />
      )}
      {cur.id === "gmail" && <GmailStep secrets={secrets} reload={reload} />}
      {cur.id === "done" && (
        <section className="card">
          <h3>6. You're set</h3>
          <ol className="small next">
            <li>
              Load the extension: <span className="mono">chrome://extensions</span> → Developer mode → Load unpacked → the <span className="mono">extension/</span> folder.
            </li>
            <li>Scroll LinkedIn (feed or a Posts search) as usual. Posts appear on the Posts page.</li>
            <li>Click Process: free filters first, then the LLM reads the rest. Accept the matches you want, and their emails get drafted.</li>
            <li>Review drafts on the Drafts page and approve. With dry run on, they come to you first.</li>
          </ol>
          {STEPS.slice(0, 5).some((s) => !s.done(health, secrets)) && (
            <p className="small state-warn">Some steps aren't finished yet ({STEPS.slice(0, 5).filter((s) => !s.done(health, secrets)).map((s) => s.title).join(", ")}). You can come back from Setup.</p>
          )}
          <button className="btn primary" onClick={() => leave("done")}>
            Finish
          </button>
        </section>
      )}

      <div className="post-foot">
        <button className="btn" onClick={() => setStep(Math.max(0, step - 1))} disabled={step === 0}>
          Back
        </button>
        <span className="spacer" />
        {step < STEPS.length - 1 && (
          <button className="btn primary" onClick={() => setStep(step + 1)}>
            {cur.done(health, secrets) ? "Next" : "Next (finish later)"}
          </button>
        )}
      </div>
    </main>
  );
}
