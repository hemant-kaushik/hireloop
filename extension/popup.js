const API = "http://127.0.0.1:3001";
const UI = "http://localhost:5173";
const $ = (id) => document.getElementById(id);

function show(id, text) {
  const el = $(id);
  el.hidden = !text;
  el.textContent = text || "";
}

async function checkServer() {
  try {
    const res = await fetch(`${API}/api/health`, { signal: AbortSignal.timeout(3000) });
    const h = await res.json();
    $("serverDot").className = `dot ${h.ok ? "ok" : "bad"}`;
    $("serverText").textContent = h.ok ? (h.profile && !h.profile.ready ? "Online · profile not ready" : "Server online") : "Server error";
  } catch {
    $("serverDot").className = "dot bad";
    $("serverText").textContent = "Server offline";
  }
}

async function renderStats() {
  const { queue = [], stats = {}, paused = false, jobQueue = [], jobStats = {} } = await chrome.storage.local.get(["queue", "stats", "paused", "jobQueue", "jobStats"]);
  // 033: jobs from Naukri, Indeed, Wellfound, Instahyre
  $("jobLine").textContent = jobStats.captured
    ? `Jobs (Naukri, Indeed, Wellfound, Instahyre): ${jobStats.captured} captured · ${jobStats.newOnServer || 0} new${jobQueue.length ? ` · ${jobQueue.length} queued` : ""}`
    : "";
  $("captured").textContent = stats.captured || 0;
  $("delivered").textContent = stats.delivered || 0;
  $("newOnServer").textContent = stats.newOnServer || 0;
  $("queued").textContent = queue.length;
  $("pause").checked = paused;

  const recent = stats.recentNoText || [];
  const noText = recent.reduce((a, b) => a + b, 0);
  const warn =
    recent.length >= 5 && noText / recent.length > 0.3
      ? `${noText} of the last ${recent.length} posts were captured without their text. LinkedIn may have changed its HTML: update extension/selectors.js.`
      : "";
  show("warnBox", warn);
  show("errorBox", stats.lastError || jobStats.lastError || "");
}

async function renderTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const s = await chrome.tabs.sendMessage(tab.id, { type: "hl:pageStats" });
    if (s.jobs) {
      // 033: a job site
      const name = { naukri: "Naukri", indeed: "Indeed", wellfound: "Wellfound", instahyre: "Instahyre" }[s.site] || "This site";
      show("tabBox", s.found
        ? `${name}: ${s.found} job(s) on this page, ${s.captured} captured (${s.full} with the full description). Open a job to capture its full description.`
        : `${name}: no jobs read on this page yet. Open a search results list or a job.`);
      return;
    }
    let text = `This page: ${s.found} posts found, ${s.captured} captured`;
    if (s.noText) text += `, ${s.noText} without text`;
    if (s.promoted) text += `, ${s.promoted} ads skipped`;
    text += ".";
    if (s.found === 0) text += " No posts detected yet. Scroll a little, or reload the tab if you just installed the extension.";
    show("tabBox", text);
  } catch {
    show("tabBox", "Open a LinkedIn, Naukri, Indeed, Wellfound or Instahyre tab to capture. Already open? Reload it once.");
  }
}

$("pause").addEventListener("change", (e) => chrome.storage.local.set({ paused: e.target.checked }));

// ---------- 034: full JD of approved jobs (background tabs) ----------
const JD_SITES = { naukri: "Naukri", indeed: "Indeed", wellfound: "Wellfound" };
async function renderJd() {
  const { jdFetch = true, jdDaily = {}, jdStopped = {} } = await chrome.storage.local.get(["jdFetch", "jdDaily", "jdStopped"]);
  $("jdFetch").checked = jdFetch !== false;
  const day = new Date().toLocaleDateString("en-CA");
  const counts = jdDaily.date === day ? jdDaily.counts || {} : {};
  const waiting = await Promise.all(
    Object.keys(JD_SITES).map(async (s) => {
      try {
        const r = await fetch(`${API}/api/ingest/jobs/pending-jd?site=${s}`, { signal: AbortSignal.timeout(3000) }).then((x) => x.json());
        return [s, (r.jobs || []).length];
      } catch {
        return [s, null];
      }
    }),
  );
  const today = Object.entries(JD_SITES).map(([s, n]) => `${n} ${counts[s] || 0}/30${jdStopped[s] === day ? " (stopped today: login/captcha)" : ""}`).join(" · ");
  const wait = waiting.filter(([, n]) => n).map(([s, n]) => `${JD_SITES[s]} ${n >= 10 ? "10+" : n}`).join(", ");
  $("jdLine").textContent = `Today: ${today}.${wait ? ` Waiting for their full JD: ${wait}. Open that site to read them.` : ""}`;
}
$("jdFetch").addEventListener("change", (e) => chrome.storage.local.set({ jdFetch: e.target.checked }));

$("flush").addEventListener("click", async () => {
  const btn = $("flush");
  btn.disabled = true;
  btn.textContent = "Sending…";
  try {
    await chrome.runtime.sendMessage({ type: "hl:flush" });
  } finally {
    btn.disabled = false;
    btn.textContent = "Send now";
    await Promise.all([renderStats(), checkServer()]);
  }
});

$("open").addEventListener("click", () => chrome.tabs.create({ url: UI }));

$("reset").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "hl:resetStats" });
  await renderStats();
});

// ---------- auto search runner (027) ----------

const ask = (msg) => chrome.runtime.sendMessage(msg).catch((err) => ({ ok: false, error: err.message }));
const mins = (ms) => `${(ms / 60_000).toFixed(1)} min`;
let searchStatus = null;
let searchError = "";

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function loadSearchStatus() {
  const r = await ask({ type: "hl:search:status" });
  searchStatus = r && r.ok ? r : null;
  if (!searchStatus && r && r.error && !/fetch|reach/i.test(r.error)) searchError = r.error;
  renderSearch();
}

async function renderSearch() {
  const { searchRun: run, searchLast: last } = await chrome.storage.local.get(["searchRun", "searchLast"]);
  const btn = (id, show, text) => {
    $(id).hidden = !show;
    if (text) $(id).textContent = text;
  };
  const box = $("searchBox");
  box.className = "box small";

  if (run) {
    const q = run.queries[run.index];
    let text = `Search ${run.index + 1}/${run.queries.length}: “${q}”`;
    if (run.phase === "loading") text += " · opening…";
    else if (run.phase === "waiting") text += ` done · next search in ${Math.max(0, Math.round((run.waitUntil - Date.now()) / 1000))} s`;
    else text += ` · ${run.captured || 0}/${run.postsPerQuery} posts · ${mins(run.activeMs || 0)} of ${run.maxMinutesPerQuery}`;
    if (!run.autoScroll) text += " · you scroll (auto_scroll is off)";
    if (run.note && run.status !== "paused") text += `\nNow: ${run.note}`;
    if (run.status === "paused") text += `\nPaused: ${run.pauseReason || "by you"}`;
    box.textContent = text;
    box.style.whiteSpace = "pre-line";
    box.classList.add(run.status === "paused" ? "warn" : "run");
    btn("sStart", false);
    btn("sPause", true, run.status === "paused" ? "Resume" : "Pause");
    btn("sStop", true);
    btn("sUnlock", false);
    $("searchMeta").textContent = run.trigger === "auto" ? "auto-started" : "";
    return;
  }

  btn("sPause", false);
  btn("sStop", false);
  const st = searchStatus;
  if (!st) {
    box.textContent = searchError || "Start the HireLoop server to use auto search.";
    btn("sStart", false);
    btn("sUnlock", false);
    $("searchMeta").textContent = "";
    return;
  }
  const s = st.settings;
  $("searchMeta").textContent = `${st.runsToday}/${s.max_runs_per_day} runs today · ${s.queries.length} searches`;
  const lines = [];
  if (st.canStart) lines.push(`Ready: ${Math.min(s.max_queries_per_run, s.queries.length)} searches, up to ${s.posts_per_query} posts each.`);
  else lines.push(st.reason + (st.nextAllowedLabel ? ` Next run: ${st.nextAllowedLabel}.` : ""));
  if (last) {
    const what = last.kind === "halted" ? `halted (${last.reason})` : last.kind === "stopped" ? `stopped (${last.reason})` : "finished";
    lines.push(`Last run ${what}, ${new Date(last.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`);
  }
  if (searchError) lines.push(searchError);
  box.textContent = lines.join("\n");
  box.style.whiteSpace = "pre-line";
  if (st.locked) box.classList.add("bad");
  // Tab addresses aren't readable without the "tabs" permission: ask the tab instead (only LinkedIn runs content.js).
  const tab = await activeTab().catch(() => null);
  const page = tab ? await chrome.tabs.sendMessage(tab.id, { type: "hl:pageStats" }).catch(() => null) : null;
  const onLinkedIn = !!(page && /^https:\/\/www\.linkedin\.com\//.test(page.url || ""));
  btn("sStart", st.canStart);
  $("sStart").disabled = !onLinkedIn;
  $("sStart").title = onLinkedIn ? "Runs in this tab. Don't use the tab while it runs (that pauses it)." : "Open your LinkedIn tab first";
  btn("sUnlock", !!st.locked);
  $("sUnlock").disabled = !!st.locked && Date.now() < st.locked.unlockableAt;
}

$("sStart").addEventListener("click", async () => {
  searchError = "";
  const tab = await activeTab();
  const r = await ask({ type: "hl:search:start", tabId: tab.id });
  if (!r || !r.ok) searchError = (r && r.error) || "Could not start.";
  await loadSearchStatus();
});
$("sPause").addEventListener("click", async () => {
  const { searchRun: run } = await chrome.storage.local.get("searchRun");
  if (!run) return;
  const paused = run.status === "paused";
  await chrome.storage.local.set({ searchRun: { ...run, status: paused ? "running" : "paused", pauseReason: paused ? null : "paused from the popup" } });
});
$("sStop").addEventListener("click", async () => {
  await ask({ type: "hl:search:stop" });
  await loadSearchStatus();
});
$("sUnlock").addEventListener("click", async () => {
  if (!confirm("Unlock auto search? Check your LinkedIn account by hand first: no warnings, no restrictions.")) return;
  const r = await ask({ type: "hl:search:unlock" });
  searchError = r && r.ok ? "" : (r && r.error) || "Could not unlock.";
  await loadSearchStatus();
});

chrome.storage.onChanged.addListener((_c, area) => {
  if (area !== "local") return;
  renderStats();
  renderSearch();
});

checkServer();
renderStats();
renderTab();
renderJd(); // 034
setInterval(renderJd, 10000);
loadSearchStatus();
setInterval(() => {
  checkServer();
  renderTab();
  renderSearch();
}, 3000);
setInterval(loadSearchStatus, 15000);
