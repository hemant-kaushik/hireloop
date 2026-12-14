import { useCallback, useEffect, useState } from "react";
import { resumeApi, type ResumeJaStatus } from "../lib/api";
import { TextFileEditor } from "./SettingsEditors";

/** 048 on Settings → Profile: is resume_ja.yaml usable and finished, is the photo there, and the two previews. */
export function ResumeJaSetup() {
  const [st, setSt] = useState<ResumeJaStatus | null>(null);
  const load = useCallback(() => resumeApi.jaStatus().then(setSt, () => null), []);
  useEffect(() => {
    load();
  }, [load]);
  const f = st?.file;
  return (
    <>
      {f && (
        <section className="card">
          <div className="card-head">
            <h3>Japanese resume (Japan jobs)</h3>
            <span className={st.ready ? "state-ok small" : "state-warn small"}>{st.ready ? "● ready" : "● not ready"}</span>
          </div>
          <div className="small muted">履歴書 + 職務経歴書, printed from profile/resume_ja.yaml and profile/photo.jpg. Your birth date, address, phone and photo never go to Claude.</div>
          {f.state === "missing" && (
            <div className="small state-warn">
              No file yet: <span className="mono">{f.fix}</span>
            </div>
          )}
          {f.state === "invalid" && <div className="small state-bad">{f.reason}</div>}
          {f.state === "ok" && (
            <>
              {f.unfinished.length > 0 && (
                <div className="small state-warn">
                  Unfinished (marked red in the preview): <span className="mono">{f.unfinished.join(", ")}</span>
                </div>
              )}
              {f.photo === "missing" && <div className="small state-warn">The photo file named in resume_ja.yaml isn't in profile/.</div>}
              {!f.checked && <div className="small">Open both previews, fix anything wrong below, then set <span className="mono">checked: true</span> and Save.</div>}
              <div className="post-foot small">
                <span className="muted">Preview:</span>
                <a href={resumeApi.jaPreviewUrl("rirekisho")} target="_blank" rel="noreferrer">
                  履歴書
                </a>
                <a href={resumeApi.jaPreviewUrl("shokumu")} target="_blank" rel="noreferrer">
                  職務経歴書
                </a>
              </div>
            </>
          )}
          {!st.chrome && <div className="small state-bad">No Chrome / Chromium found to print the PDF: set CHROME_PATH in server/.env.</div>}
        </section>
      )}
      <TextFileEditor name="resume_ja" title="Japanese resume source" help="resume_ja.yaml: only true facts. Write in Japanese; 【要記入】 marks what's still missing." onSaved={load} />
    </>
  );
}
