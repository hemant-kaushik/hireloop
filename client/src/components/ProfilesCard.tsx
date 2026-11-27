import { useState } from "react";
import { currentProfile, envVar, profileFolder, profilesApi, switchProfile, type ProfileInfo } from "../lib/api";

// Profiles (030): more than one job seeker in one HireLoop. Each has their own files, filters, drafts and Gmail;
// captured posts reach everyone.

/** Sidebar picker. Shown once there's more than one profile. */
export function ProfileSwitcher({ profiles }: { profiles: ProfileInfo[] }) {
  if (profiles.length < 2) return null;
  const cur = currentProfile();
  // The side menu is narrow: just the name. The id is added only when two profiles share a name.
  const label = (p: ProfileInfo) => {
    const twin = profiles.some((o) => o.id !== p.id && o.name === p.name);
    return `${p.name}${twin && p.name !== p.id ? ` (${p.id})` : ""}${p.ready ? "" : " · setup needed"}`;
  };
  const current = profiles.find((p) => p.id === cur);
  return (
    <label className="profile-switch">
      <span className="small muted">Working as</span>
      <select value={cur} onChange={(e) => switchProfile(e.target.value)} aria-label="Profile" title={current ? `${current.name} · ${profileFolder(current.id)}/` : undefined}>
        {profiles.map((p) => (
          <option key={p.id} value={p.id}>
            {label(p)}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Setup page card: the list, and "Add profile". */
export function ProfilesCard({ profiles, onChange }: { profiles: ProfileInfo[]; onChange: () => void }) {
  const [id, setId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cur = currentProfile();

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await profilesApi.create(id.trim().toLowerCase());
      onChange();
      switchProfile(r.profile.id); // reloads into the new profile; its setup wizard opens
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <h2>Profiles</h2>
      <p className="small muted">
        One profile per job seeker. Each has their own files, filters, Accept / Reject, drafts, Gmail and send limits. Posts the extension captures go
        to every profile, and each one filters them its own way.
      </p>
      <ul className="profile-list">
        {profiles.map((p) => (
          <li key={p.id}>
            <span className={`dot ${p.ready ? "ok" : "bad"} inline`} aria-hidden="true" />
            <strong>{p.name}</strong> <span className="mono small muted">{profileFolder(p.id)}/</span>
            {p.id === cur ? (
              <span className="small state-ok"> · current</span>
            ) : (
              <button type="button" className="btn small-btn" onClick={() => switchProfile(p.id)}>
                Switch
              </button>
            )}
            {!p.ready && <span className="small muted"> · setup needed</span>}
          </li>
        ))}
      </ul>
      <form className="profile-add" onSubmit={add}>
        <label className="small">
          New profile id{" "}
          <input value={id} onChange={(e) => setId(e.target.value)} placeholder="e.g. friend" pattern="[a-zA-Z0-9-]{1,32}" required maxLength={32} />
        </label>
        <button className="btn" type="submit" disabled={busy || !id.trim()}>
          {busy ? "Adding…" : "Add profile"}
        </button>
      </form>
      {error && <p className="small state-bad">{error}</p>}
      <p className="small muted">
        The new profile's Gmail goes in server/.env as <span className="mono">{envVar("GMAIL_USER", id.trim().toLowerCase() || "<id>")}</span> and{" "}
        <span className="mono">{envVar("GMAIL_APP_PASSWORD", id.trim().toLowerCase() || "<id>")}</span>. It never uses another profile's Gmail.
      </p>
    </section>
  );
}
