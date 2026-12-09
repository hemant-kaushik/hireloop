import { useCallback, useEffect, useState } from "react";
import { resumeApi, type ResumeStatus } from "../lib/api";
import { TextFileEditor } from "./SettingsEditors";

/** 038 + 039 on Setup: is Claude there, is resume.yaml checked, a preview PDF per variant, and the file's editor. */
export function ResumeSetup() {
  const [st, setSt] = useState<ResumeStatus | null>(null);
  const load = useCallback(() => resumeApi.status().then(setSt, () => null), []);
  useEffect(() => {
    load();
    const id = setInterval(load, 15_000);
    return () => clearInterval(id);
  }, [load]);
  return (
    <>
      {st && (
        <section className="card">
          <div className="card-head">
            <h3>Tailored resume</h3>
            <span className={st.file.checked ? "state-ok small" : "state-warn small"}>{st.file.checked ? "● on: emails attach the PDF" : "● off: emails link your resume"}</span>
          </div>
          {st.file.state !== "ok" && <div className="small state-bad">{st.file.reason}</div>}
          {!st.file.checked && st.file.state === "ok" && <div className="small">Open every preview, fix anything wrong below, then set <span className="mono">checked: true</span> and Save.</div>}
          {st.variants.length > 0 && (
            <div className="post-foot small">
              <span className="muted">Preview:</span>
              {st.variants.map((v) => (
                <a key={v.id} href={resumeApi.previewUrl(v.id)} target="_blank" rel="noreferrer">
                  {v.name}
                </a>
              ))}
            </div>
          )}
          <div className="small">
            <span className="muted">Claude:</span>{" "}
            {!st.claude.enabled ? (
              <span className="state-warn">turned off (Gemini / Groq tailor the resume)</span>
            ) : st.claude.found ? (
              <span className="state-ok">
                {st.claude.version} · {st.claude.usedToday}/{st.claude.limit} runs today
              </span>
            ) : (
              <span className="state-warn">not found, so Gemini / Groq tailor the resume. {st.claude.error}</span>
            )}
            {st.claude.lastError && <div className="state-warn">Last Claude error: {st.claude.lastError}</div>}
          </div>
          {!st.chrome && <div className="small state-bad">No Chrome / Chromium found to print the PDF: set CHROME_PATH in server/.env.</div>}
          {Object.keys(st.queue).length > 0 && (
            <div className="small muted">
              Prepare queue: {Object.entries(st.queue).map(([k, n]) => `${n} ${k.replace(/_/g, " ")}`).join(" · ")}
            </div>
          )}
        </section>
      )}
      <TextFileEditor name="resume" title="Resume source" help="The only facts a tailored resume may use." onSaved={load} />
    </>
  );
}
