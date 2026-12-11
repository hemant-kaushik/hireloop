// 040 Japan sources: Japan Dev (sitemap → new fitting job pages → JobPosting + page data), TokyoDev jobs from the
// extension, Google Jobs in Japan (gl=jp), the `sources.japandev` setting.
// Synthetic pages and a fake fetch only (made-up companies and jobs): nothing leaves this machine.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";

process.env.JAPANDEV_DELAY_MS = "0";
const { DUMMY_PREFS, cleanup, profileDir, writeProfile } = await import("./helpers.ts");
const PREFS = { ...DUMMY_PREFS, roles: ["backend", "full stack", "node"], locations: ["bangalore", "remote"] };
writeProfile(PREFS);

const { createApp } = await import("../src/app.ts");
const { db } = await import("../src/db/index.ts");
const { parseSitemap, slugTitle, jobSlug, readNuxtData, parseJapanDevJob, JAPANDEV_SITEMAP } = await import("../src/sources/japandev.ts");
const { googleCountry } = await import("../src/sources/serpapi.ts");
const { setFetchForTest } = await import("../src/sources/http.ts");
const { fetchAll } = await import("../src/sources/index.ts");
const { cleanSiteJob } = await import("../src/routes/ingest.ts");
const { validatePreferences } = await import("../src/lib/profile.ts");

const NOW = Date.parse("2026-12-09T03:00:00Z");

// ---------- synthetic Japan Dev pages ----------

/** Writes a value the way Nuxt's devalue does: one flat array, objects and arrays hold indexes. */
function devalue(root: unknown): string {
  const out: unknown[] = [["ShallowReactive", 1]];
  const add = (v: unknown): number => {
    const i = out.length;
    if (Array.isArray(v)) {
      out.push(null);
      out[i] = v.map(add);
    } else if (v && typeof v === "object") {
      out.push(null);
      out[i] = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, add(x)]));
    } else out.push(v);
    return i;
  };
  add(root);
  return JSON.stringify(out);
}

const JD = "https://japan-dev.com/jobs";
const URLS = {
  fit: `${JD}/sakura-labs/sakura-labs-backend-engineer-node-js-ab12cd`,
  sales: `${JD}/sakura-labs/sakura-labs-account-executive-zz99yy`,
  broken: `${JD}/fuji-tech/fuji-tech-full-stack-engineer-q1w2e3`,
  bare: `${JD}/kumo-inc/kumo-inc-backend-developer-r5t6y7`,
};

function jobPage(o: { slug: string; title: string; company: string; ld?: Record<string, unknown>; nuxt?: Record<string, unknown> | null }) {
  const ld = {
    "@context": "https://schema.org/", "@type": "JobPosting", title: o.title,
    description: "<p><strong>About us</strong></p><ul><li>Node.js and PostgreSQL</li><li>3+ years</li></ul>",
    datePosted: "2026-12-01", employmentType: "FULL_TIME",
    hiringOrganization: { "@type": "Organization", name: o.company },
    jobLocation: { "@type": "Place", address: { "@type": "PostalAddress", addressLocality: "Tokyo", addressRegion: "Tokyo", addressCountry: "JP" } },
    baseSalary: { "@type": "MonetaryAmount", currency: "JPY", value: { "@type": "QuantitativeValue", minValue: 7000000, maxValue: 9000000, unitText: "YEAR" } },
    ...o.ld,
  };
  const nuxt = o.nuxt === null ? "" : `<script type="application/json" data-nuxt-data="nuxt-app" id="__NUXT_DATA__">${devalue({
    data: {
      "options:asyncdata:x": {
        id: "77", title: o.title, slug: o.slug, location: "Tokyo", salary_min: 9000000, salary_max: 15000000,
        japanese_level_enum: "japanese_level_business_level", english_level_enum: "english_level_fluent",
        sponsors_visas: "sponsors_visas_yes", candidate_location: "candidate_location_anywhere", remote_level: "remote_level_partial",
        employment_type: "employment_type_full_time", seniority_level: "seniority_level_mid_level", is_japanese_only: false,
        application_url: null, application_email: "sakura@japan-dev.example", published_at: "2026-12-05T10:00:00.000Z",
        company: { name: o.company, slug: "x" },
        ...o.nuxt,
      },
      // A job page lists its own job again, shorter, among "featured jobs": the full record wins.
      "featured-jobs:en": [{ slug: "other-job", title: "Other", japanese_level_enum: "japanese_level_native" }, { slug: o.slug, title: o.title, japanese_level_enum: "japanese_level_native" }],
    },
  })}</script>`;
  return `<!doctype html><html><head><script type="application/ld+json">${JSON.stringify({ "@type": "WebSite", name: "Japan Dev" })}</script>
<script type="application/ld+json">${JSON.stringify(ld)}</script></head><body><h1>${o.title}</h1>${nuxt}</body></html>`;
}

const PAGES: Record<string, string> = {
  [URLS.fit]: jobPage({ slug: "sakura-labs-backend-engineer-node-js-ab12cd", title: "Backend Engineer (Node.js)", company: "Sakura Labs" }),
  [URLS.sales]: jobPage({ slug: "sakura-labs-account-executive-zz99yy", title: "Account Executive", company: "Sakura Labs" }),
  [URLS.bare]: jobPage({
    slug: "kumo-inc-backend-developer-r5t6y7", title: "Backend Developer", company: "Kumo Inc", nuxt: null,
    ld: { applicantLocationRequirements: [{ "@type": "Country", name: "JP" }] },
  }),
};
const SITEMAP = `<?xml version="1.0"?><urlset>
  <url><loc>https://japan-dev.com/</loc></url>
  <url><loc>https://japan-dev.com/jobs</loc></url>
  <url><loc>https://japan-dev.com/jobs/sakura-labs</loc></url>
  ${Object.values(URLS).map((u) => `<url>\n  <loc>${u}</loc>\n  <lastmod>2026-12-01</lastmod>\n</url>`).join("\n")}
  <url><loc>${URLS.fit}</loc></url>
</urlset>`;

const calls: string[] = [];
setFetchForTest(async (url) => {
  calls.push(url);
  if (url === JAPANDEV_SITEMAP) return new Response(SITEMAP, { status: 200 });
  if (PAGES[url]) return new Response(PAGES[url], { status: 200 });
  return new Response("server error", { status: 500 });
});

let base = "";
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
before(async () => {
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.close();
  setFetchForTest(null);
  cleanup();
});
async function call(method: string, url: string, body?: unknown) {
  const res = await fetch(base + url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

// ---------- parsers ----------

test("sitemap: only job pages, once each; the link's title words without company and id", () => {
  assert.deepEqual(parseSitemap(SITEMAP), Object.values(URLS));
  assert.equal(jobSlug(URLS.fit), "sakura-labs-backend-engineer-node-js-ab12cd");
  assert.equal(slugTitle(URLS.fit), "backend engineer node js");
  assert.equal(slugTitle(URLS.sales), "account executive");
  assert.equal(slugTitle("https://japan-dev.com/jobs/dinii/dinii-senior-software-engineer-q41fc0"), "senior software engineer");
  assert.equal(slugTitle("https://example.com/jobs/a/b"), "");
});

test("Nuxt page data: wrappers, dates and shared objects are resolved; other formats give null", () => {
  const shared = { name: "Kumo" };
  const v = readNuxtData(devalue({ a: shared, b: [shared, 3], when: "x" })) as Record<string, any>;
  assert.deepEqual(v, { a: { name: "Kumo" }, b: [{ name: "Kumo" }, 3], when: "x" });
  assert.deepEqual(readNuxtData(JSON.stringify([{ d: 1 }, ["Date", "2026-12-01T00:00:00Z"]])), { d: "2026-12-01T00:00:00Z" });
  const cyclic = readNuxtData(JSON.stringify([{ self: 0 }])) as Record<string, unknown>;
  assert.equal(cyclic.self, cyclic, "a cycle doesn't loop");
  assert.equal(readNuxtData("not json"), null);
  assert.equal(readNuxtData("{}"), null);
});

test("job page: JobPosting + page data → header lines with Japanese level, visa, apply from abroad, yen salary", () => {
  const j = parseJapanDevJob(URLS.fit, PAGES[URLS.fit], NOW)!;
  assert.equal(j.key, "jd:sakura-labs-backend-engineer-node-js-ab12cd");
  assert.deepEqual([j.source, j.company, j.title, j.location, j.url, j.applyUrl, j.postedLabel], [
    "japandev", "Sakura Labs", "Backend Engineer (Node.js)", "Tokyo, Japan", URLS.fit, URLS.fit, "3d",
  ]);
  const head = j.text.split("\n\n")[0];
  for (const line of [
    "Location: Tokyo, Japan", "Salary: ¥9,000,000–¥15,000,000 a year", "Japanese: business", "English: fluent",
    "Visa sponsorship: yes", "Apply from abroad: yes", "Remote: partly", "Type: full time", "Level: mid",
    "Apply by email: sakura@japan-dev.example",
  ]) assert.ok(head.includes(line), `missing "${line}" in:\n${head}`);
  assert.ok(!head.includes("Japanese-only"));
  assert.match(j.text, /- Node\.js and PostgreSQL/);
});

test("job page without page data: the JobPosting alone, Japan-only applicants, salary from baseSalary", () => {
  const j = parseJapanDevJob(URLS.bare, PAGES[URLS.bare], NOW)!;
  const head = j.text.split("\n\n")[0];
  assert.ok(head.includes("Salary: ¥7,000,000–¥9,000,000 a year"));
  assert.ok(head.includes("Apply from abroad: no (must already live in Japan)"));
  assert.ok(!/Japanese:|Visa sponsorship:/.test(head), "not guessed when Japan Dev's data is missing");
  assert.equal(j.location, "Tokyo, Japan");
  assert.equal(parseJapanDevJob(URLS.bare, "<html><h1>Gone</h1></html>"), null);
  assert.equal(parseJapanDevJob("https://example.com/x", PAGES[URLS.bare]), null);
});

test("Google Jobs: a location in Japan asks Google for Japan's results", () => {
  assert.equal(googleCountry("Tokyo, Japan"), "jp");
  assert.equal(googleCountry("Osaka"), "jp");
  assert.equal(googleCountry("Bengaluru, India"), null);
  assert.equal(googleCountry(null), null);
});

// ---------- settings and fetching ----------

test("preferences: sources.japandev is true / false, anything else warns", () => {
  const ok = validatePreferences({ ...PREFS, sources: { japandev: true } });
  assert.equal(ok.prefs!.sources.japandev, true);
  assert.equal(validatePreferences({ ...PREFS }).prefs!.sources.japandev, false);
  const bad = validatePreferences({ ...PREFS, sources: { japandev: "yes" } });
  assert.equal(bad.prefs!.sources.japandev, false);
  assert.ok(bad.warnings.some((w) => w.includes("sources.japandev")));
});

test("Setup saves the Japan Dev checkbox as a YAML boolean", async () => {
  const r = await call("PUT", "/api/sources/settings", { sources: { japandev: true } });
  assert.equal(r.body.ok, true);
  assert.match(readFileSync(path.join(profileDir, "preferences.yaml"), "utf8"), /japandev: true/);
  const st = await call("GET", "/api/sources/status");
  assert.equal(st.body.mine.japandev, true);
  assert.deepEqual(st.body.targets, [{ source: "japandev", target: "japan-dev.com" }]);
});

test("fetch: only new jobs whose link fits are downloaded; a failed page doesn't stop the rest; refetch downloads nothing", async () => {
  writeProfile({ ...PREFS, sources: { japandev: true } });
  process.env.JAPANDEV_MAX_JOBS = "1";
  const first = await fetchAll("manual", NOW);
  const r1 = first.results[0];
  assert.equal(r1.found, 4, "every job in the sitemap");
  assert.equal(r1.new_jobs, 1, "the cap: one page this time");
  assert.match(r1.error!, /2 more new job\(s\) next fetch/);
  assert.ok(!calls.includes(URLS.sales), "the sales job's link doesn't fit: never downloaded");

  delete process.env.JAPANDEV_MAX_JOBS;
  const second = await fetchAll("manual", NOW + 60_000);
  const r2 = second.results[0];
  assert.equal(r2.new_jobs, 1, "the bare job");
  assert.match(r2.error!, /1 page\(s\) failed: .*HTTP 500/);
  assert.equal(calls.filter((u) => u === URLS.fit).length, 1, "a stored job isn't downloaded again");

  const rows = db.prepare("SELECT urn, source, author, url, job_url, posted_label FROM posts ORDER BY id").all() as Record<string, string>[];
  assert.deepEqual(rows.map((x) => [x.urn, x.source, x.author]), [
    ["jd:sakura-labs-backend-engineer-node-js-ab12cd", "japandev", "Sakura Labs"],
    ["jd:kumo-inc-backend-developer-r5t6y7", "japandev", "Kumo Inc"],
  ]);
  const ev = db.prepare("SELECT data FROM events WHERE type = 'source_fetch_done' ORDER BY id DESC LIMIT 1").get() as { data: string };
  assert.equal(JSON.parse(ev.data).source, "japandev");

  const before = calls.length;
  const third = await fetchAll("manual", NOW + 120_000);
  assert.equal(third.results[0].new_jobs, 0);
  assert.deepEqual(calls.slice(before), [JAPANDEV_SITEMAP, URLS.broken], "only the sitemap and the page that failed before");
});

// ---------- TokyoDev from the extension ----------

test("TokyoDev jobs from the extension: key and link checked, text built like the other sites", () => {
  const job = {
    site: "tokyodev", key: "td:0a1b2c3d", title: "Backend Engineer", company: "Kumo Inc", location: "Tokyo, Japan",
    salary: "JPY 8000000–11000000 YEAR", url: "https://www.tokyodev.com/companies/kumo/jobs/backend-engineer",
    description: "Type: FULL_TIME\n\nNo Japanese required. Visa sponsorship available.", partial: false,
  };
  const j = cleanSiteJob(job);
  assert.ok(typeof j !== "string", String(j));
  assert.equal(j.source, "tokyodev");
  assert.match(j.text, /^Backend Engineer\nCompany: Kumo Inc\nLocation: Tokyo, Japan\nSalary: JPY 8000000–11000000 YEAR/);
  assert.match(String(cleanSiteJob({ ...job, key: "td:kumo/backend" })), /bad key/);
  assert.match(String(cleanSiteJob({ ...job, url: "https://evil.example/companies/kumo/jobs/x" })), /must be on tokyodev/);
});
