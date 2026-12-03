// Service worker. Receives captured posts from content.js, keeps them in a persistent queue
// (chrome.storage.local survives worker restarts and browser restarts), and delivers them to
// the local HireLoop API. If the server is down, nothing is lost: retry every minute.

importScripts("search-url.js"); // HL_SEARCH.url (027)

const API = "http://127.0.0.1:3001";
const BATCH = 50; // server accepts up to 100
const MAX_QUEUE = 3000; // oldest posts are dropped beyond this
const RECENT = 50; // window for the "posts without text" warning
const TIMEOUT_MS = 10_000;

const DEFAULT_STATS = {
  captured: 0, // posts received from tabs (new + text updates)
  delivered: 0, // accepted by the server
  newOnServer: 0, // of those, stored as new posts
  dropped: 0, // lost because the queue was full, or rejected by the server
  recentNoText: [], // 1 = parsed without text (last RECENT posts)
  serverOnline: null,
  lastError: null,
  lastAttemptAt: null,
  lastDeliveredAt: null,
};

// Serialize every read-modify-write of storage (messages and alarms can overlap).
let chain = Promise.resolve();
const locked = (fn) => {
  const p = chain.then(fn, fn);
  chain = p.catch(() => {});
  return p;
};

async function load() {
  const v = await chrome.storage.local.get(["queue", "stats"]);
  return { queue: v.queue || [], stats: { ...DEFAULT_STATS, ...(v.stats || {}) } };
}
const save = (queue, stats) => chrome.storage.local.set({ queue, stats });

async function updateBadge(queueLen, online) {
  // During an auto search run (027) the badge shows "search i / n" instead of the queue.
  const { searchRun } = await chrome.storage.local.get("searchRun");
  if (searchRun) {
    const paused = searchRun.status === "paused";
    await chrome.action.setBadgeText({ text: paused ? "II" : `${searchRun.index + 1}/${searchRun.queries.length}` });
    await chrome.action.setBadgeBackgroundColor({ color: paused ? "#a15c00" : "#0f6e74" });
    return;
  }
  const text = queueLen > 0 ? (queueLen > 999 ? "999+" : String(queueLen)) : "";
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color: online === false ? "#b3261e" : "#a15c00" });
}

function enqueue(posts) {
  return locked(async () => {
    const { queue, stats } = await load();
    queue.push(...posts);
    if (queue.length > MAX_QUEUE) {
      const extra = queue.length - MAX_QUEUE;
      queue.splice(0, extra);
      stats.dropped += extra;
      stats.lastError = `Queue full: dropped ${extra} oldest posts. Is the server running?`;
    }
    stats.captured += posts.length;
    stats.recentNoText = [...stats.recentNoText, ...posts.map((p) => (p.text ? 0 : 1))].slice(-RECENT);
    await save(queue, stats);
    await updateBadge(queue.length, stats.serverOnline);
  });
}

async function postBatch(batch) {
  const res = await fetch(`${API}/api/ingest`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ posts: batch }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

/** Delivers the queue in batches until it's empty or the server fails. */
function flush() {
  return locked(async () => {
    const { queue, stats } = await load();
    let online = stats.serverOnline;
    while (queue.length) {
      const batch = queue.slice(0, BATCH);
      stats.lastAttemptAt = Date.now();
      try {
        const { status, body } = await postBatch(batch);
        online = true;
        if (status >= 200 && status < 300) {
          queue.splice(0, batch.length);
          stats.delivered += batch.length;
          stats.newOnServer += body.inserted || 0;
          stats.lastDeliveredAt = Date.now();
          stats.lastError = body.invalid ? `Server rejected ${body.invalid} post(s): ${(body.errors || []).join("; ")}` : null;
        } else if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
          // The server will never accept this batch: drop it instead of retrying forever.
          queue.splice(0, batch.length);
          stats.dropped += batch.length;
          stats.lastError = `Server rejected a batch (${status}): ${body.error || "unknown error"}`;
        } else {
          stats.lastError = `Server error ${status}. Will retry.`;
          break;
        }
      } catch (err) {
        online = false;
        stats.lastError = `Server offline (${err.name === "TimeoutError" ? "timeout" : "not reachable"}). ${queue.length} post(s) queued; retrying every minute.`;
        break;
      }
    }
    stats.serverOnline = online;
    await save(queue, stats);
    await updateBadge(queue.length, online);
    return { queued: queue.length, online };
  });
}

// ---------- jobs from Naukri, Indeed, Wellfound, Instahyre (033) ----------
// Same idea as posts: a persistent queue (jobQueue) delivered to POST /api/ingest/jobs, retried every minute.

const DEFAULT_JOB_STATS = { captured: 0, delivered: 0, newOnServer: 0, dropped: 0, lastError: null, lastDeliveredAt: null };

async function loadJobs() {
  const v = await chrome.storage.local.get(["jobQueue", "jobStats", "queue", "stats"]);
  return { jobs: v.jobQueue || [], jstats: { ...DEFAULT_JOB_STATS, ...(v.jobStats || {}) }, postsQueued: (v.queue || []).length, online: (v.stats || {}).serverOnline };
}

function enqueueJobs(jobs) {
  return locked(async () => {
    const { jobs: q, jstats, postsQueued, online } = await loadJobs();
    // A job seen again with a longer text (you opened it) replaces its queued copy.
    for (const j of jobs) {
      const at = q.findIndex((x) => x.key === j.key);
      if (at >= 0) q.splice(at, 1);
      q.push(j);
    }
    if (q.length > MAX_QUEUE) {
      const extra = q.length - MAX_QUEUE;
      q.splice(0, extra);
      jstats.dropped += extra;
    }
    jstats.captured += jobs.length;
    await chrome.storage.local.set({ jobQueue: q, jobStats: jstats });
    await updateBadge(postsQueued + q.length, online);
  });
}

function flushJobs() {
  return locked(async () => {
    const { jobs: q, jstats, postsQueued, online } = await loadJobs();
    while (q.length) {
      const batch = q.slice(0, BATCH);
      try {
        const res = await fetch(`${API}/api/ingest/jobs`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jobs: batch }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const body = await res.json().catch(() => ({}));
        if (res.ok) {
          q.splice(0, batch.length);
          jstats.delivered += batch.length;
          jstats.newOnServer += body.inserted || 0;
          jstats.lastDeliveredAt = Date.now();
          jstats.lastError = body.invalid ? `Server rejected ${body.invalid} job(s): ${(body.errors || []).join("; ")}` : null;
        } else if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
          q.splice(0, batch.length);
          jstats.dropped += batch.length;
          jstats.lastError = `Server rejected a batch of jobs (${res.status}): ${body.error || "unknown error"}`;
        } else {
          jstats.lastError = `Server error ${res.status}. Will retry.`;
          break;
        }
      } catch (err) {
        jstats.lastError = `Server offline: ${q.length} job(s) queued; retrying every minute.`;
        break;
      }
    }
    await chrome.storage.local.set({ jobQueue: q, jobStats: jstats });
    await updateBadge(postsQueued + q.length, online);
  });
}

// ---------- full JD of approved jobs, in background tabs (034) ----------
// The driver (jobs-content.js in a visible site tab) asks for one job at a time. Here: open it in an inactive tab next
// to that one, wait until its own content script delivers the job with the full description (or a login / captcha
// page, or 25 s), close the tab, answer done / blocked / timeout. Tabs we opened are remembered in session storage,
// so one left behind by a worker restart is closed.

const JD_TIMEOUT_MS = 25_000;
const jdWaits = new Map(); // tabId → { key, finish }

async function jdApi(method, path, body) {
  const res = await fetch(`${API}/api/ingest/jobs${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.ok === false) throw new Error(json.error || `Server error ${res.status}`);
  return json;
}

async function rememberJdTab(tabId, on) {
  const { jdOpenTabs = [] } = await chrome.storage.session.get("jdOpenTabs");
  const next = on ? [...new Set([...jdOpenTabs, tabId])] : jdOpenTabs.filter((t) => t !== tabId);
  await chrome.storage.session.set({ jdOpenTabs: next });
}

function openJdTab(msg, sender) {
  return new Promise(async (resolve) => {
    let tab;
    try {
      const url = new URL(msg.url);
      if (url.protocol !== "https:") throw new Error("not an https link");
      tab = await chrome.tabs.create({ url: url.toString(), active: false, ...(sender.tab ? { openerTabId: sender.tab.id, index: sender.tab.index + 1 } : {}) });
    } catch (err) {
      resolve({ ok: false, result: "error", error: err.message });
      return;
    }
    await rememberJdTab(tab.id, true);
    const finish = async (result) => {
      const w = jdWaits.get(tab.id);
      if (!w) return;
      jdWaits.delete(tab.id);
      clearTimeout(w.timer);
      await chrome.tabs.remove(tab.id).catch(() => {});
      await rememberJdTab(tab.id, false);
      resolve({ ok: true, result });
    };
    jdWaits.set(tab.id, { key: msg.key, finish, timer: setTimeout(() => finish("timeout"), JD_TIMEOUT_MS) });
  });
}

/** Jobs captured in one of our background tabs are tagged, and finish the wait once the job arrives in full. */
function onJdTabJobs(tabId, jobs) {
  const w = jdWaits.get(tabId);
  if (!w) return jobs;
  const tagged = jobs.map((j) => ({ ...j, via: "jd_fetch" }));
  if (tagged.some((j) => j.key === w.key && !j.partial)) setTimeout(() => w.finish("done"), 500); // after it's queued
  return tagged;
}

chrome.tabs.onRemoved.addListener((tabId) => {
  const w = jdWaits.get(tabId);
  if (w) w.finish("closed"); // you closed it yourself
});

// A worker restart loses jdWaits: close tabs we opened and no longer watch.
(async () => {
  const { jdOpenTabs = [] } = await chrome.storage.session.get("jdOpenTabs");
  for (const t of jdOpenTabs) if (!jdWaits.has(t)) await chrome.tabs.remove(t).catch(() => {});
  await chrome.storage.session.set({ jdOpenTabs: [] });
})();

function onJdMessage(msg, sender, sendResponse) {
  const reply = (p) => {
    p.then(sendResponse, (err) => sendResponse({ ok: false, error: err.message }));
    return true;
  };
  switch (msg.type) {
    case "hl:jd:pending":
      return reply(jdApi("GET", `/pending-jd?site=${encodeURIComponent(msg.site || "")}`));
    case "hl:jd:open":
      return reply(openJdTab(msg, sender));
    case "hl:jd:failed":
      return reply(jdApi("POST", "/jd-failed", { key: msg.key, reason: msg.reason }));
    case "hl:jd:blocked": {
      const w = sender.tab && jdWaits.get(sender.tab.id);
      if (w) w.finish("blocked");
      return false;
    }
    default:
      return false;
  }
}

// ---------- auto search runner (027) ----------
// The server decides whether a run may start (limits, active hours, halt lock) and which queries it gets.
// runner.js (in the LinkedIn tab) does the waiting and scrolling and reports back through here.

async function api(method, path, body) {
  const res = await fetch(`${API}/api/search${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.ok === false) throw new Error(json.error || `Server error ${res.status}`);
  return json;
}

async function startRun(tabId, trigger) {
  const { searchRun, searchLast } = await chrome.storage.local.get(["searchRun", "searchLast"]);
  if (searchRun) throw new Error("A search run is already going.");
  // Local copy of the server's halt lock, in case the halt report never reached the server.
  if (searchLast && searchLast.kind === "halted" && !searchLast.unlocked) throw new Error(`Locked: ${searchLast.reason}. Unlock it first (24 h after the warning).`);
  // The extension can't read tab addresses (no "tabs" permission), so ask the tab: only LinkedIn pages run content.js.
  const page = await chrome.tabs.sendMessage(tabId, { type: "hl:pageStats" }).catch(() => null);
  if (!page || !/^https:\/\/www\.linkedin\.com\//.test(page.url || "")) throw new Error("Open your LinkedIn tab first (reload it once if it was open before the extension was updated), then start.");
  const r = await api("POST", "/start", { trigger });
  const s = r.settings;
  const run = {
    run: r.run,
    tabId,
    trigger,
    queries: r.queries,
    index: 0,
    phase: "loading",
    status: "running",
    datePosted: s.date_posted,
    postsPerQuery: s.posts_per_query,
    maxMinutesPerQuery: s.max_minutes_per_query,
    autoScroll: s.auto_scroll,
    startedAt: Date.now(),
    captured: 0,
    activeMs: 0,
  };
  await chrome.storage.local.set({ searchRun: run, paused: false }); // capturing must be on during a run
  await chrome.tabs.update(tabId, { url: HL_SEARCH.url(run.queries[0], run.datePosted) });
  return { ok: true, run: r.run, queries: r.queries };
}

async function stopRun(reason) {
  const { searchRun } = await chrome.storage.local.get("searchRun");
  if (!searchRun) return { ok: true };
  await chrome.storage.local.remove("searchRun");
  await chrome.storage.local.set({ searchLast: { at: Date.now(), kind: "stopped", reason, run: searchRun.run } });
  await api("POST", "/event", { run: searchRun.run, type: "run_done", reason }).catch(() => {});
  return { ok: true };
}

let lastAutoCheck = 0;
async function autoStart(tabId) {
  if (Date.now() - lastAutoCheck < 10 * 60_000) return; // at most one check per 10 minutes
  lastAutoCheck = Date.now();
  const { searchRun } = await chrome.storage.local.get("searchRun");
  if (searchRun) return;
  const st = await api("GET", "/status").catch(() => null);
  if (!st || !st.settings.auto_start || !st.canStart) return;
  await startRun(tabId, "auto").catch((err) => console.info("[HireLoop] auto start skipped:", err.message));
}

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const { searchRun } = await chrome.storage.local.get("searchRun");
  if (searchRun && searchRun.tabId === tabId) stopRun("the LinkedIn tab was closed");
});

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== "local" || !("searchRun" in changes)) return;
  const { queue = [], stats = {} } = await chrome.storage.local.get(["queue", "stats"]);
  updateBadge(queue.length, stats.serverOnline);
});

/** Answers search messages; returns true when the answer is async. */
function onSearchMessage(msg, sender, sendResponse) {
  const reply = (p) => {
    p.then(sendResponse, (err) => sendResponse({ ok: false, error: err.message }));
    return true;
  };
  switch (msg.type) {
    case "hl:search:whoami":
      sendResponse({ tabId: sender.tab ? sender.tab.id : null });
      return false;
    case "hl:search:status":
      return reply(api("GET", "/status"));
    case "hl:search:start":
      return reply(startRun(msg.tabId, "manual"));
    case "hl:search:stop":
      return reply(stopRun(msg.reason || "stopped by you"));
    case "hl:search:unlock":
      return reply(
        (async () => {
          const { searchLast } = await chrome.storage.local.get("searchLast");
          if (searchLast && searchLast.kind === "halted" && Date.now() - searchLast.at < 24 * 3_600_000) {
            throw new Error("Still locked: 24 h haven't passed since LinkedIn's warning.");
          }
          await api("POST", "/unlock");
          if (searchLast) await chrome.storage.local.set({ searchLast: { ...searchLast, unlocked: true } });
          return { ok: true };
        })(),
      );
    case "hl:search:event":
      return reply(api("POST", "/event", msg.event));
    case "hl:search:auto":
      if (sender.tab) autoStart(sender.tab.id);
      return false;
  }
  return undefined;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== "string") return;
  if (msg.type.startsWith("hl:search:")) return onSearchMessage(msg, sender, sendResponse);
  if (msg.type === "hl:posts" && Array.isArray(msg.posts)) {
    enqueue(msg.posts).then(flush);
    return; // no response needed
  }
  if (msg.type.startsWith("hl:jd:")) return onJdMessage(msg, sender, sendResponse); // 034
  if (msg.type === "hl:jobs" && Array.isArray(msg.jobs)) {
    const jobs = sender.tab ? onJdTabJobs(sender.tab.id, msg.jobs) : msg.jobs; // 034: from one of our background tabs?
    enqueueJobs(jobs).then(flushJobs); // 033
    return;
  }
  if (msg.type === "hl:flush") {
    flush().then((r) => flushJobs().then(() => sendResponse(r)));
    return true; // async response
  }
  if (msg.type === "hl:resetStats") {
    locked(async () => {
      const { queue } = await load();
      await save(queue, { ...DEFAULT_STATS });
      await chrome.storage.local.set({ jobStats: { ...DEFAULT_JOB_STATS } });
    }).then(() => sendResponse({ ok: true }));
    return true;
  }
});

// Retry loop. Alarms survive the worker being shut down between events.
chrome.alarms.create("hl-retry", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "hl-retry") flush().then(flushJobs);
});
chrome.runtime.onStartup.addListener(() => flush().then(flushJobs));
chrome.runtime.onInstalled.addListener(() => flush().then(flushJobs));
