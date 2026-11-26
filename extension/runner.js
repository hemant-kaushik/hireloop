// Auto search runner (027). Runs on linkedin.com next to content.js, which still does all the capturing.
// For each query of a run: open the Posts search (by URL, see search-url.js), wait like a person, then scroll
// with uneven steps and pauses until enough new posts were captured, time is up, or the results end.
//
// It NEVER clicks anything on LinkedIn. It adds nothing to LinkedIn's page: progress shows on the extension
// badge and in the popup. Kill switches:
//  - you scroll, click, tap or type on the page → paused until you press Resume in the popup
//  - the tab is hidden (another tab in front, window minimised) → waits, and goes on 10–30 s after you're back.
//    Focus is NOT required: right after Start the popup holds the focus, and clicking the page to give it
//    focus would count as "you used the page".
//  - a checkpoint / captcha / login page → halts at once; the server locks auto-scroll for 24 h
// Run state lives in chrome.storage.local ("searchRun"), so a page load mid-run carries on.

(() => {
  if (globalThis.__hireloopRunner) return;
  globalThis.__hireloopRunner = true;

  const S = globalThis.HL_SELECTORS;
  const U = globalThis.HL_SEARCH;
  const KEY = "searchRun";
  const NO_NEW_LIMIT = 6; // scrolls in a row without a new post → the results have run out
  const TICK = 250;

  const rand = (a, b) => a + (b - a) * Math.random();
  // Most waits short, some long: a flat random spread is a pattern of its own.
  const skewed = (a, b) => a + (b - a) * Math.pow(Math.random(), 1.8);

  let st = null; // the run state (mirror of storage)
  let myTab = null;
  let stopped = false; // run ended / removed: every loop exits
  let looping = false;
  let wasAway = false;

  const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => null);
  const pageCaptured = () => (globalThis.__hlStats ? globalThis.__hlStats.captured : 0);

  async function save(patch) {
    // Pause / Resume / Stop come from the popup through storage: never write over them.
    const cur = (await chrome.storage.local.get(KEY))[KEY];
    if (!cur || (st && cur.run !== st.run)) {
      stopped = true;
      return;
    }
    st = { ...st, status: cur.status, pauseReason: cur.pauseReason, ...patch };
    await chrome.storage.local.set({ [KEY]: st });
  }

  /** What the runner is doing now, shown in the popup ("scrolling", "reading pause"…). Saved only when it changes. */
  let lastNote = "";
  function note(text) {
    if (!st || text === lastNote) return;
    lastNote = text;
    save({ note: text, activeMs: st.activeMs, captured: st.captured }).catch(() => {});
  }

  // ---------- page checks (selectors.js) ----------

  function haltReason() {
    const path = location.pathname;
    if (S.haltPaths.some((r) => r.test(path))) return `LinkedIn opened ${path.split("/").slice(0, 2).join("/")} (security check or login)`;
    for (const sel of S.haltElements) if (document.querySelector(sel)) return "LinkedIn showed a security check on the page";
    return null;
  }

  function endOfResults() {
    for (const el of document.querySelectorAll(S.endTextHosts)) {
      const t = el.textContent || "";
      if (t.length > 40) continue;
      if (S.noResultsText.test(t)) return "no_results";
      if (S.endButtonText.test(t)) {
        const r = el.getBoundingClientRect();
        if (r.height > 0 && r.top < window.innerHeight) return "end_of_results"; // reached it; it's never clicked
      }
    }
    return null;
  }

  const loggedIn = () => S.loggedIn.some((sel) => document.querySelector(sel));

  // ---------- waiting that respects pause / away ----------

  const away = () => document.hidden;
  const blocked = () => st && (st.status === "paused" || away());

  /** Sleeps `ms` of un-paused time. Time spent paused or away doesn't count; coming back adds 10–30 s. */
  async function sleep(ms) {
    let left = ms;
    while (left > 0) {
      if (stopped) throw new Error("stopped");
      await new Promise((r) => setTimeout(r, Math.min(TICK, left)));
      if (blocked()) {
        if (away()) {
          if (!wasAway) note("waiting: the LinkedIn tab isn't in front");
          wasAway = true;
        }
        continue;
      }
      if (wasAway) {
        wasAway = false;
        left += rand(10_000, 30_000);
      }
      left -= TICK;
      if (st && st.phase === "scrolling") st.activeMs = (st.activeMs || 0) + TICK;
    }
  }

  // ---------- scrolling ----------

  /**
   * The element that actually scrolls the results. LinkedIn's 2026 layout scrolls an inner box
   * (<main id="workspace">), not the window, so look upward from the posts first; the window is the fallback.
   * Called before every scroll step: the layout can change as results load.
   */
  function scroller() {
    const roots = Array.from(globalThis.HL_PARSE.findPostRoots(document));
    const start = roots[roots.length - 1] || document.querySelector("main");
    for (let el = start && start.parentElement; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
      const oy = getComputedStyle(el).overflowY;
      if ((oy === "auto" || oy === "scroll" || oy === "overlay") && el.scrollHeight > el.clientHeight + 50) return el;
    }
    return document.scrollingElement || document.documentElement;
  }

  /** An eased scroll of `dy` px over `ms`, like a trackpad flick (not an instant jump). */
  function glide(el, dy, ms) {
    return new Promise((resolve) => {
      const from = el.scrollTop;
      const t0 = performance.now();
      const step = (t) => {
        const k = Math.min(1, (t - t0) / ms);
        const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
        el.scrollTop = from + dy * e;
        if (k < 1 && !stopped && !blocked()) requestAnimationFrame(step);
        else resolve();
      };
      requestAnimationFrame(step);
    });
  }

  // ---------- run steps ----------

  const report = (type, data) => send({ type: "hl:search:event", event: { run: st.run, type, ...data } });

  async function end(kind, reason) {
    if (stopped) return;
    stopped = true;
    if (kind === "halted") await report("halted", { reason, url: location.href });
    else await report("run_done", { reason });
    await chrome.storage.local.remove(KEY);
    await chrome.storage.local.set({ searchLast: { at: Date.now(), kind, reason, run: st.run } });
  }

  async function queryDone(stop) {
    const query = st.queries[st.index];
    await report("query_done", { query, captured: st.captured || 0, minutes: (st.activeMs || 0) / 60_000, stop });
    if (st.index + 1 >= st.queries.length) return end("done", "done");
    await save({ phase: "waiting", waitUntil: Date.now() + rand(60_000, 180_000), note: "waiting before the next search" });
    return betweenQueries();
  }

  async function betweenQueries() {
    while (Date.now() < st.waitUntil) await sleep(Math.min(1000, st.waitUntil - Date.now()));
    await sleep(TICK); // waits here while paused or away
    if (stopped) return;
    await save({ index: st.index + 1, phase: "loading", navTries: 0, captured: 0, activeMs: 0, note: "opening the next search" });
    location.assign(U.url(st.queries[st.index], st.datePosted));
  }

  /** One scroll step. If the chosen box didn't move, the window is tried (layouts differ between pages). */
  async function step(dy, ms) {
    const el = scroller();
    const before = el.scrollTop;
    await glide(el, dy, ms);
    if (Math.abs(el.scrollTop - before) < 5 && dy > 0) {
      const win = document.scrollingElement || document.documentElement;
      if (win !== el) await glide(win, dy, ms);
    }
  }

  async function scrollQuery() {
    if (looping) return;
    looping = true;
    let errors = 0;
    try {
      const target = st.postsPerQuery;
      const maxMs = st.maxMinutesPerQuery * 60_000;
      // Every query opens a fresh page, so content.js's count on this page is the query's count. After a
      // reload mid-query, what was counted before the reload is added on top.
      const before = st.captured || 0;
      const count = () => before + pageCaptured();

      note("looking at the page");
      await sleep(rand(5_000, 15_000)); // look at the page first, like a person
      let noNew = 0;
      for (;;) {
        try {
          const halt = haltReason();
          if (halt) return await end("halted", halt);
          const n = count();
          st.captured = n;
          if (n >= target) return await queryDone("target");
          if ((st.activeMs || 0) >= maxMs) return await queryDone("time");
          const fin = endOfResults();
          if (fin) return await queryDone(fin);
          if (st.autoScroll && noNew >= NO_NEW_LIMIT) return await queryDone("no_new_posts");

          if (st.autoScroll) {
            note("scrolling");
            if (Math.random() < 1 / 15) {
              await step(-rand(80, 260), rand(300, 650)); // glance back up
              await sleep(rand(700, 1800));
            }
            const ms = rand(450, 1100);
            await step(rand(250, 900), ms);
            st.activeMs = (st.activeMs || 0) + ms;
            if (Math.random() < 1 / 8) {
              note("reading pause");
              await sleep(rand(10_000, 25_000));
            } else await sleep(skewed(2_000, 7_000));
          } else {
            note("waiting for you to scroll");
            await sleep(3_000); // you scroll; this only counts and watches the stop conditions
          }
          const after = count();
          noNew = after > n ? 0 : noNew + 1;
          await save({ captured: after, activeMs: st.activeMs });
          errors = 0;
        } catch (err) {
          if (String(err && err.message) === "stopped") throw err;
          console.warn("[HireLoop] search runner step failed", err);
          if (++errors >= 3) {
            await save({ status: "paused", pauseReason: `The runner hit an error: ${err && err.message}. Press Resume to retry.` });
            errors = 0;
          }
          await sleep(2_000);
        }
      }
    } catch (err) {
      if (String(err && err.message) !== "stopped") console.warn("[HireLoop] search runner", err);
    } finally {
      looping = false;
    }
  }

  // ---------- you take over ----------

  function onUserInput(e) {
    if (!e.isTrusted || !st || stopped || st.phase !== "scrolling" || !st.autoScroll || st.status === "paused") return;
    save({ status: "paused", pauseReason: "You used the page. Press Resume in the HireLoop popup to go on." });
    report("paused", { reason: `you used the page (${e.type})` });
  }
  for (const t of ["wheel", "touchstart", "keydown", "mousedown"]) window.addEventListener(t, onUserInput, { capture: true, passive: true });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !(KEY in changes)) return;
    const next = changes[KEY].newValue;
    if (!next) {
      stopped = true; // Stop pressed in the popup (it reports the end)
      return;
    }
    if (!st || next.run !== st.run) return;
    const resumed = st.status === "paused" && next.status === "running";
    st = { ...st, status: next.status, pauseReason: next.pauseReason };
    if (resumed && st.phase !== "waiting" && !U.matches(location, st.queries[st.index])) {
      // You had left the search page: go back to it.
      save({ phase: "loading", navTries: 0 }).then(() => location.assign(U.url(st.queries[st.index], st.datePosted)));
    }
  });

  // ---------- auto start (preferences: search.auto_start) ----------

  async function maybeAutoStart() {
    if (haltReason() || !loggedIn()) return;
    await new Promise((r) => setTimeout(r, rand(20_000, 40_000))); // let the page settle; don't jump at login
    if (away() || !loggedIn()) return;
    send({ type: "hl:search:auto" }); // the background checks auto_start and every limit
  }

  // ---------- page load ----------

  async function main() {
    const who = await send({ type: "hl:search:whoami" });
    myTab = who && who.tabId;
    st = (await chrome.storage.local.get(KEY))[KEY] || null;
    if (!st || st.tabId !== myTab) {
      st = null;
      if (window.top === window) maybeAutoStart();
      return;
    }
    const halt = haltReason();
    if (halt) return end("halted", halt);
    if (st.phase === "waiting") return betweenQueries().catch(() => {});

    const q = st.queries[st.index];
    if (!U.matches(location, q)) {
      if (st.phase === "loading" && (st.navTries || 0) < 2) {
        await save({ navTries: (st.navTries || 0) + 1 });
        location.assign(U.url(q, st.datePosted));
      } else if (st.status !== "paused") {
        await save({ status: "paused", pauseReason: "You left the search page. Press Resume to go back to it." });
        report("paused", { reason: "left the search page" });
      }
      return;
    }
    if (st.phase === "loading") await save({ phase: "scrolling", status: "running", queryStartedAt: Date.now(), activeMs: 0, captured: 0, navTries: 0 });
    scrollQuery();
  }

  main().catch((err) => console.warn("[HireLoop] search runner", err));
})();
