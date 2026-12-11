// 033: runs on Naukri, Indeed, Wellfound and Instahyre (040: and TokyoDev). READ-ONLY: never clicks, scrolls, types or submits.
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
  const MAX_WAIT_MS = 2500; // 035: read by now even if the page never stops changing

  let paused = false;
  let dead = false;
  let timer = null;
  let waitingSince = null;
  const sentLength = new Map(); // job key → description length already sent
  const stats = { site: J.siteOf(location), found: 0, captured: 0, full: 0, lastCaptureAt: null };

  chrome.storage.local.get("paused").then((v) => (paused = !!v.paused)).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && "paused" in changes) {
      paused = !!changes.paused.newValue;
      if (!paused) schedule();
    }
  });

  function read() {
    timer = null;
    waitingSince = null;
    if (paused || dead) return;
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
    waitingSince ??= Date.now();
    // 035: a page with carousels or ads changes all the time; don't let that postpone the read forever
    if (timer && Date.now() - waitingSince >= MAX_WAIT_MS - SETTLE_MS) return;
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

  // The popup asks for this tab's numbers.
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === "hl:pageStats") sendResponse({ ...stats, jobs: true, paused, url: location.href });
  });

  schedule();
})();
