import { useCallback, useEffect, useState } from "react";
import { resumeApi, type CvStatus } from "../lib/api";
import { TextFileEditor } from "./SettingsEditors";

/** 050 on Settings → Profile: is cv.yaml usable and finished, and its preview. */
export function CvSetup() {
  const [st, setSt] = useState<CvStatus | null>(null);
  const load = useCallback(() => resumeApi.cvStatus().then(setSt, () => null), []);
  useEffect(() => {
    load();
  }, [load]);
  const f = st?.file;
  return (
    <>
      {f && (
        <section className="card">
          <div className="card-head">
            <h3>English CV (non-Japan jobs)</h3>
            <span className={st.ready ? "state-ok small" : "state-warn small"}>{st.ready ? "● ready" : "● not ready"}</span>
          </div>
          <div className="small muted">The full, multi-page CV, printed from profile/cv.yaml. Your name and contact details never go to Claude.</div>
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
              {!f.checked && <div className="small">Open the preview, fix anything wrong below, then set <span className="mono">checked: true</span> and Save.</div>}
              <div className="post-foot small">
                <span className="muted">Preview:</span>
                <a href={resumeApi.cvPreviewUrl()} target="_blank" rel="noreferrer">
                  English CV
                </a>
              </div>
            </>
          )}
          {!st.chrome && <div className="small state-bad">No Chrome / Chromium found to print the PDF: set CHROME_PATH in server/.env.</div>}
        </section>
      )}
      <TextFileEditor name="cv" title="English CV source" help="cv.yaml: only true facts. [To fill] marks what's still missing." onSaved={load} />
    </>
  );
}
