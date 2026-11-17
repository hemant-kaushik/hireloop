import { createApp } from "./app.js";
import { config } from "./config.js";
import { movePhoneLeads } from "./pipeline/process.js";
import { startSender } from "./send/sender.js";

createApp().listen(config.port, "127.0.0.1", () => {
  console.log(`[api] HireLoop API on http://localhost:${config.port}`);
  console.log(`[api] db: ${config.dbPath}${config.envFileLoaded ? "" : "  (no server/.env, using defaults)"}`);
  const moved = movePhoneLeads(); // 022: posts with an HR phone → the Phone tab (once)
  if (moved) console.log(`[phone] moved ${moved} post(s) with an HR phone to the Phone tab`);
  startSender(); // the approved-email queue (013); checks every 15 s, sends only within the send window
});
