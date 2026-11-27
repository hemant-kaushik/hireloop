import { createApp } from "./app.js";
import { config } from "./config.js";
import { movePhoneLeads } from "./pipeline/process.js";
import { dbPathFor, listProfileIds, withProfile } from "./profiles/index.js";
import { startSender } from "./send/sender.js";
import { startDailyFetch } from "./sources/index.js";

createApp().listen(config.port, "127.0.0.1", () => {
  console.log(`[api] HireLoop API on http://localhost:${config.port}`);
  const ids = listProfileIds();
  console.log(`[api] db: ${config.dbPath}${config.envFileLoaded ? "" : "  (no server/.env, using defaults)"}`);
  if (ids.length > 1) console.log(`[api] profiles: ${ids.map((id) => `${id} (${dbPathFor(id)})`).join(", ")}`); // 030
  for (const id of ids) {
    const moved = withProfile(id, movePhoneLeads); // 022: posts with an HR phone → the Phone tab (once)
    if (moved) console.log(`[phone${ids.length > 1 ? `:${id}` : ""}] moved ${moved} post(s) with an HR phone to the Phone tab`);
  }
  startDailyFetch(); // 032: job boards + Google Jobs once a day at sources.fetch_at (if set)
  startSender(); // the approved-email queues (013), one per profile; checks every 15 s, sends only within each send window
});
