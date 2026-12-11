import { createApp } from "./app.js";
import { config } from "./config.js";
import { startPreparer } from "./pipeline/prepare.js";
import { backfillCountries, movePhoneLeads } from "./pipeline/process.js";
import { startSender } from "./send/sender.js";
import { startDailyFetch } from "./sources/index.js";

createApp().listen(config.port, "127.0.0.1", () => {
  console.log(`[api] HireLoop API on http://localhost:${config.port}`);
  console.log(`[api] db: ${config.dbPath}${config.envFileLoaded ? "" : "  (no server/.env, using defaults)"}`);
  const moved = movePhoneLeads(); // 022: posts with an HR phone → the Phone tab (once)
  if (moved) console.log(`[phone] moved ${moved} post(s) with an HR phone to the Phone tab`);
  const countries = backfillCountries(); // 041: India / Japan for posts stored before countries (once)
  if (countries) console.log(`[country] set the country of ${countries} post(s)`);
  startDailyFetch(); // 032: job boards + Google Jobs once a day at sources.fetch_at (if set)
  startPreparer(); // 038: tailored resumes, in the background
  startSender(); // the approved-email queue (013); checks every 15 s, sends only within the send window
});
