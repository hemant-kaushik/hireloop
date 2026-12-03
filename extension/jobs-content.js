// 033: runs on Naukri, Indeed, Wellfound and Instahyre. READ-ONLY: never clicks, scrolls, types or submits.
// These sites are single-page apps, so a MutationObserver re-reads the page (HL_JOBS.parse, jobsites.js) after it
// changes: a new search page, more results, a job opened in a panel or pop-up. Each job is sent once, and again only
// if its text grows (you opened the job, so the full description replaces the search snippet).
// Batches go to background.js, which delivers them to the local server (POST /api/ingest/jobs).

(() => {
  if (globalThis.__hireloopJobs) return; // injected once per page
  globalThis.__hireloopJobs = true;

  const J = globalThis.HL_JOBS;
  const SETTLE_MS = 800; // wait for the page to stop changing before reading it
  const MAX_TEXT = 20_000;

  let paused = false;
  let dead = false;
  let timer = null;
  const sentLength = new Map(); // job key → description length already sent
  const stats = { site: J.siteOf(location), found: 0, captured: 0, full: 0, lastCaptureAt: null };

  chrome.storage.local.get("paused").then((v) => (paused = !!v.paused)).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && "paused" in changes) {
      paused = !!changes.paused.newValue;
      if (!paused) schedule();
    }
  });

  let reportedBlock = false;
  function read() {
    timer = null;
    if (paused || dead) return;
    // 034: a background tab HireLoop opened that turned into a login / captcha page (some draw it after loading)
    if (!reportedBlock && document.visibilityState === "hidden" && J.isBlocked(document, location)) {
      reportedBlock = true;
      chrome.runtime.sendMessage({ type: "hl:jd:blocked", url: location.href }).catch(() => {});
      return;
    }
    let res;
    try {
      res = J.parse(document, location);
    } catch (err) {
      console.warn("[HireLoop] job parse error", err);
      return;
    }
    stats.found = res.jobs.length;
    const batch = [];
    for (const j of res.jobs) {
      const len = j.description.length;
      const prev = sentLength.get(j.key);
      if (prev !== undefined && len <= prev) continue;
      if (prev === undefined) stats.captured++;
      if (!j.partial) stats.full++;
      sentLength.set(j.key, len);
      batch.push({ ...j, description: j.description.slice(0, MAX_TEXT) });
    }
    if (!batch.length) return;
    stats.lastCaptureAt = Date.now();
    try {
      chrome.runtime.sendMessage({ type: "hl:jobs", jobs: batch }).catch(onSendError);
    } catch (err) {
      onSendError(err);
    }
  }

  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(read, SETTLE_MS);
  };

  function onSendError(err) {
    if (/context invalidated/i.test(String(err && err.message))) {
      dead = true;
      mo.disconnect();
      console.info("[HireLoop] extension was reloaded. Refresh this tab to resume capturing.");
    } else console.warn("[HireLoop] could not reach the extension worker", err);
  }

  const mo = new MutationObserver(schedule);
  mo.observe(document.body, { childList: true, subtree: true, characterData: true });
  // Single-page apps change the address without a reload (e.g. Indeed's ?vjk= when you pick a job).
  let lastUrl = location.href;
  setInterval(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      schedule();
    }
  }, 1000);

  // ---------- 034: full JD of approved jobs, read in background tabs ----------
  // Only a VISIBLE tab drives (a background tab HireLoop opened is hidden, so it only captures). Limits: 10 jobs per
  // page visit, 30 per site per day, one tab at a time, a random 6–12 s before each, stop for the day on a
  // login / captcha page. Switch: "jdFetch" in the popup (on unless turned off); the pause switch stops it too.
  const JD = { perVisit: 10, perDay: 30, gapMs: [6000, 12000] };
  const site = stats.site;
  let driving = false;
  let openedThisVisit = 0;
  const today = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD, local
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const ask = (msg) => chrome.runtime.sendMessage(msg).catch((err) => ({ ok: false, error: String(err && err.message) }));

  async function jdLimits() {
    const { jdFetch = true, jdDaily = {}, jdStopped = {} } = await chrome.storage.local.get(["jdFetch", "jdDaily", "jdStopped"]);
    const day = jdDaily.date === today() ? jdDaily : { date: today(), counts: {} };
    const stoppedToday = jdStopped[site] === today();
    return { on: jdFetch !== false, used: day.counts[site] || 0, stoppedToday, day };
  }

  async function countOne() {
    const { jdDaily = {} } = await chrome.storage.local.get("jdDaily");
    const day = jdDaily.date === today() ? jdDaily : { date: today(), counts: {} };
    day.counts[site] = (day.counts[site] || 0) + 1;
    await chrome.storage.local.set({ jdDaily: day });
  }

  async function drive() {
    if (driving || dead || !["naukri", "indeed", "wellfound"].includes(site)) return;
    if (document.visibilityState !== "visible" || paused || openedThisVisit >= JD.perVisit) return;
    driving = true;
    try {
      let lim = await jdLimits();
      if (!lim.on || lim.stoppedToday || lim.used >= JD.perDay) return;
      const res = await ask({ type: "hl:jd:pending", site });
      const jobs = (res && res.ok && res.jobs) || [];
      for (const job of jobs) {
        lim = await jdLimits();
        if (dead || paused || !lim.on || lim.stoppedToday || lim.used >= JD.perDay || openedThisVisit >= JD.perVisit) break;
        if (document.visibilityState !== "visible") break; // you left the site: stop until you're back
        await sleep(JD.gapMs[0] + Math.random() * (JD.gapMs[1] - JD.gapMs[0]));
        if (document.visibilityState !== "visible" || paused) break;
        openedThisVisit++;
        await countOne();
        const r = await ask({ type: "hl:jd:open", site, key: job.key, url: job.url });
        if (r && r.result === "blocked") {
          const { jdStopped = {} } = await chrome.storage.local.get("jdStopped");
          await chrome.storage.local.set({ jdStopped: { ...jdStopped, [site]: today() } });
          await ask({ type: "hl:jd:failed", key: job.key, reason: "login or captcha page: stopped for today" });
          console.info(`[HireLoop] ${site} showed a login or captcha page: background reading stopped for today.`);
          break;
        }
        if (!r || r.result !== "done") await ask({ type: "hl:jd:failed", key: job.key, reason: (r && (r.error || r.result)) || "no answer" });
      }
    } finally {
      driving = false;
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") setTimeout(drive, 2000);
  });
  setTimeout(drive, 4000); // let the page settle first

  // The popup asks for this tab's numbers.
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === "hl:pageStats") sendResponse({ ...stats, jobs: true, paused, url: location.href });
  });

  schedule();
})();
