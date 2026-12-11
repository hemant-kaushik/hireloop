// 041 country preferences: each job's country, Japan facts (shown, never filtering), residents-only drop,
// "Outside your countries", Japan / India filters and minimum salary, the ?country= switch on Posts, the startup
// backfill, and the Setup form writing the japan: block. Made-up companies and jobs, fake LLM: nothing leaves this machine.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";

const { DUMMY_PREFS, cleanup, profileDir, writeProfile, useFakeModel } = await import("./helpers.ts");
const JAPAN = {
  roles: [], locations: ["tokyo", "remote"], accept_exp_range: [0, 6], must_have_any: [], avoid: [], min_score: 0, min_salary_jpy: 6000000, drop_residents_only: true,
};
const PREFS = { ...DUMMY_PREFS, countries: ["india", "japan"], min_salary_lpa: 10, japan: JAPAN };
writeProfile(PREFS);

const { createApp } = await import("../src/app.ts");
const { db } = await import("../src/db/index.ts");
const { countryOf, japanFacts, residentsOnly, japaneseLevel, visaSponsorship } = await import("../src/lib/country.ts");
const { prefilter } = await import("../src/process/prefilter.ts");
const { applyRules } = await import("../src/process/rules.ts");
const { prefsFor, validatePreferences } = await import("../src/lib/profile.ts");
const { yearlyAmount } = await import("../src/lib/salary.ts");
const { ingestJobs, ingestPosts } = await import("../src/capture/ingest.ts");
const { jobText } = await import("../src/fetch/boards.ts");
const { startProcessing, runState, reapplyRules, backfillCountries } = await import("../src/process/process.ts");
const { setProvidersForTest, resetGatewayState } = await import("../src/llm/gateway.ts");
type Provider = import("../src/llm/providers.ts").Provider;
type Extraction = import("../src/process/extract-prompt.ts").Extraction;

let base = "";
let close: () => void;
before(async () => {
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
after(() => {
  close();
  cleanup();
});
const api = async (method: string, p: string, body?: unknown) => {
  const res = await fetch(`${base}/api${p}`, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};

// ---------- synthetic jobs ----------

const jdText = (o: { location?: string; details?: string[]; description?: string } = {}) =>
  jobText({
    title: "Backend Engineer", company: "Sakura Labs", location: o.location ?? "Tokyo, Japan", applyUrl: "https://japan-dev.com/jobs/sakura-labs/backend-engineer-ab12",
    details: o.details ?? ["Salary: ¥7,000,000 – ¥10,000,000 a year", "Japanese: not required", "Visa sponsorship: yes", "Apply from abroad: yes"],
    description: o.description ?? "Build Node.js APIs. Visa sponsorship available. Candidates must currently live in Japan? Not needed.",
  });
const sjob = (key: string, source: string, text: string, location: string | null, company = "Sakura Labs") => ({
  key, source: source as any, board: source, company, title: "Backend Engineer", location, url: `https://example.com/${key}`,
  applyUrl: null, publishedAt: null, postedLabel: null, text,
});
const role = (o: Partial<Extraction["roles"][number]> = {}): Extraction["roles"][number] => ({
  title: "Backend Engineer", company: "Sakura Labs", exp_min: 2, exp_max: 5, location: "Tokyo", work_mode: "hybrid", employment_type: "full-time",
  tech_stack: ["Node.js"], nice_to_have: [], apply_url: null, email_refs: [], ...o,
});
const ext = (r: Extraction["roles"][number]): Extraction => ({
  is_job_post: true, is_job_seeker: false, company: "Sakura Labs", apply_url: null, summary: null,
  apply: { instructions: null, subject_format: null, details_requested: [] }, roles: [r],
});
const prefs = validatePreferences(PREFS).prefs!;

// ---------- pure parts ----------

test("country of a job: Japan sites, job-board Location lines, LinkedIn text", () => {
  assert.equal(countryOf({ source: "japandev", text: "Backend\n\nanything" }), "japan");
  assert.equal(countryOf({ source: "tokyodev", text: "Backend\n\nanything" }), "japan");
  assert.equal(countryOf({ source: "greenhouse", text: "Backend\nCompany: X\nLocation: Osaka, Japan\n\nWe work with India teams." }), "japan");
  assert.equal(countryOf({ source: "greenhouse", text: "Backend\nCompany: X\nLocation: Bengaluru\n\nOur HQ is in Tokyo." }), "india", "only the Location line counts");
  assert.equal(countryOf({ source: "serpapi", text: "Backend\nCompany: X\nLocation: 東京都\n\nx" }), "japan");
  assert.equal(countryOf({ source: "feed", text: "We're hiring a Node dev in Tokyo, visa support" }), "japan");
  assert.equal(countryOf({ source: "feed", text: "Hiring in Noida; our client is in Japan" }), "india", "an Indian city wins on LinkedIn");
  assert.equal(countryOf({ source: "feed", text: "Hiring Node devs, Pune" }), "india");
  assert.equal(countryOf({ source: null, text: "" }), "india");
});

test("Japan facts: Japanese level, visa, apply from abroad (Japan Dev lines first, then the text)", () => {
  assert.deepEqual(japanFacts(jdText()), { japanese: "not required", visa: "yes", abroad: "yes" });
  assert.deepEqual(japanFacts(jdText({ details: ["Japanese: business", "Visa sponsorship: no", "Apply from abroad: no (must already live in Japan)"] })), {
    japanese: "business", visa: "no", abroad: "no",
  });
  assert.equal(japaneseLevel("Requirements: JLPT N2 or above"), "N2");
  assert.equal(japaneseLevel("N1 level Japanese is required"), "N1");
  assert.equal(japaneseLevel("Business level Japanese"), "business");
  assert.equal(japaneseLevel("Japanese: fluent"), "fluent");
  assert.equal(japaneseLevel("No Japanese required!"), "not required");
  assert.equal(japaneseLevel("Japanese is a plus"), "a plus");
  assert.equal(japaneseLevel("Node.js, TypeScript"), null);
  assert.equal(visaSponsorship("We sponsor work visas for the right people"), "yes");
  assert.equal(visaSponsorship("Visa sponsorship is available"), "yes");
  assert.equal(visaSponsorship("We are unable to sponsor visas at this time"), "no");
  assert.equal(visaSponsorship("We do not provide visa sponsorship"), "no");
  assert.equal(visaSponsorship("Great team"), null);
  assert.equal(japanFacts("Great team").abroad, null);
});

test("residents only: Japan Dev's 'Apply from abroad: no' and plain wording; 'yes' wins over the text", () => {
  assert.equal(residentsOnly(jdText({ details: ["Apply from abroad: no (must already live in Japan)"] })), "can't apply from abroad");
  assert.equal(residentsOnly(jdText({ description: "Candidates must currently live in Japan." })), null, "Apply from abroad: yes wins");
  const plain = (d: string) => residentsOnly(`Backend\nCompany: X\nLocation: Tokyo\n\n${d}`);
  assert.ok(plain("You must already reside in Japan with a valid visa."));
  assert.ok(plain("We only accept applicants currently living in Japan."));
  assert.ok(plain("Candidates residing in Japan only."));
  assert.ok(plain("No overseas applicants, please."));
  assert.ok(plain("応募資格: 日本在住の方"));
  assert.equal(plain("We help you relocate to Japan."), null);
  assert.equal(plain("The office is based in Japan."), null);
});

test("prefilter: Japan jobs follow your countries; residents-only dropped unless turned off; India rules unchanged", () => {
  const p = { block_authors: [], disable_rules: [], countries: ["india", "japan"] as const, japan: { drop_residents_only: true } };
  const japanJob = { author: "Sakura Labs", text: jdText(), source: "japandev" };
  assert.deepEqual(prefilter(japanJob, p), { pass: true }, "the visa line and Japan location don't make it 'Outside India'");
  const notWanted = prefilter(japanJob, { ...p, countries: ["india"] });
  assert.deepEqual(notWanted.pass ? null : [notWanted.rule, notWanted.reason], ["non_india", "Outside your countries (Japan)"]);
  assert.equal(prefilter(japanJob, { ...p, countries: ["india"], disable_rules: ["non_india"] }).pass, true, "switching the rule off keeps it");
  assert.deepEqual(prefilter(japanJob, { ...p, countries: undefined } as any).pass, false, "missing countries = India only");

  const resident = { ...japanJob, text: jdText({ details: ["Apply from abroad: no (must already live in Japan)"] }) };
  const r = prefilter(resident, p);
  assert.deepEqual(r.pass ? null : [r.rule, r.reason], ["residents_only", "Must already live in Japan (can't apply from abroad)"]);
  assert.equal(prefilter(resident, { ...p, japan: { drop_residents_only: false } }).pass, true);

  const linkedinJapan = { author: "HR", text: "We're hiring a Node developer in Tokyo. Must be based in Tokyo. Visa sponsorship provided." };
  assert.equal(prefilter(linkedinJapan, p).pass, true, "local_only doesn't apply to Japan jobs");
  const us = prefilter({ author: "HR", text: "We're hiring Node devs in Austin, Texas. H1B welcome." }, p);
  assert.equal(us.pass ? null : us.rule, "non_india");
  const indiaOnlyJapan = prefilter({ author: "HR", text: "We're hiring Node devs in Noida" }, { ...p, countries: ["japan"] });
  assert.equal(indiaOnlyJapan.pass ? null : indiaOnlyJapan.reason, "Outside your countries (India)");
});

test("rules: a Japan job uses the Japan section; Japanese level and visa never drop a job; minimum salary per currency", () => {
  const run = (text: string, r: ReturnType<typeof role>, country: "india" | "japan") =>
    applyRules({ text, extraction: ext(r), prefs: prefsFor(prefs, country), skills: [], emails: [] });
  // Tokyo isn't in the India locations, but it is in Japan's; 2–5 yrs is inside Japan's [0, 6].
  assert.equal(run(jdText(), role(), "japan").status, "no_email");
  assert.equal(run(jdText(), role(), "india").status, "filtered_out", "the same job checked as India fails on location");
  assert.equal(run(jdText(), role({ location: "Osaka" }), "japan").status, "filtered_out");
  assert.equal(run(jdText(), role({ exp_min: 7, exp_max: null }), "japan").status, "filtered_out");
  // Japan's roles fall back to the India roles when empty.
  assert.deepEqual(prefsFor(prefs, "japan").roles, prefs.roles);
  // Japanese level / visa = shown only.
  const hard = jdText({ details: ["Salary: ¥8,000,000 a year", "Japanese: native", "Visa sponsorship: no", "Apply from abroad: yes"] });
  assert.equal(run(hard, role(), "japan").status, "no_email");
  // Minimum salary: ¥6,000,000 for Japan, 10 LPA for India; no stated salary = kept.
  const low = run(jdText({ details: ["Salary: ¥4,000,000 – ¥5,500,000 a year"] }), role(), "japan");
  assert.equal(low.status, "filtered_out");
  assert.match(low.filterReasons.join(" "), /Salary up to ¥5,500,000: below your minimum of ¥6,000,000/);
  assert.equal(run(jdText({ details: [] }), role(), "japan").status, "no_email");
  const india = (t: string) => run(t, role({ location: "Noida" }), "india");
  assert.match(india("Hiring Node dev, Noida. CTC: 6-8 LPA").filterReasons.join(" "), /Salary up to 8 LPA: below your minimum of 10 LPA/);
  assert.equal(india("Hiring Node dev, Noida. CTC: 12-18 LPA").status, "no_email");
  assert.equal(india("Hiring Node dev, Noida. Stipend ₹30,000 per month").status, "no_email", "monthly pay isn't compared");
  assert.equal(yearlyAmount("Salary: $90,000 - $120,000", "INR"), null);
});

test("preferences: countries and japan: parsed, with readable errors and warnings", () => {
  const v = validatePreferences({ ...DUMMY_PREFS });
  assert.deepEqual(v.prefs!.countries, ["india"]);
  assert.equal(v.prefs!.japan.drop_residents_only, true);
  assert.deepEqual(v.prefs!.japan.accept_exp_range, DUMMY_PREFS.accept_exp_range, "missing japan range = your India range");
  const bad = validatePreferences({ ...DUMMY_PREFS, countries: ["india", "usa"], japan: { min_salary_jpy: "lots", drop_residents_only: "yes", foo: 1 } });
  assert.match(bad.errors.join(" "), /`countries`: unknown usa/);
  assert.match(bad.errors.join(" "), /`japan.min_salary_jpy` must be a number/);
  assert.match(bad.errors.join(" "), /`japan.drop_residents_only` must be true or false/);
  assert.match(bad.warnings.join(" "), /Unknown key `japan.foo`/);
  const warn = validatePreferences({ ...DUMMY_PREFS, sources: { japandev: true } });
  assert.match(warn.warnings.join(" "), /Japan Dev is on but `countries` has no japan/);
});

// ---------- whole pipeline + Posts switch ----------

const fakeLlm: Provider = {
  name: "fake", model: "fake-1", rpm: 60_000, configured: () => true, listModels: async () => [],
  async call({ prompt }) {
    const tokyo = /Tokyo/.test(prompt);
    return JSON.stringify({
      is_job_post: true, is_job_seeker: false, company: "Sakura Labs", apply_url: null, summary: "x",
      roles: [{ title: "Backend Engineer", exp_min: 2, exp_max: 4, location: tokyo ? "Tokyo" : "Noida", tech_stack: ["Node.js"], email_refs: [] }],
    });
  },
};
const statusOf = (key: string) => db.prepare("SELECT status, country, reject_reason FROM posts WHERE urn = ?").get(key) as { status: string; country: string; reject_reason: string | null };

test("pipeline: country stored at ingest and processing; Posts ?country= narrows tabs and counts; badges only on Japan jobs", async () => {
  resetGatewayState();
  await useFakeModel(fakeLlm);
  ingestJobs([
    sjob("jd:sakura-labs-backend-ab12", "japandev", jdText(), "Tokyo, Japan"),
    sjob("jd:fuji-backend-cd34", "japandev", jdText({ details: ["Japanese: business", "Apply from abroad: no (must already live in Japan)"] }), "Tokyo, Japan", "Fuji Systems"),
  ]);
  ingestPosts([{ key: "ck:indiacountry0000000000", author: "HR", text: "We're hiring a Node.js developer, 2-4 yrs, Noida. CTC 12-15 LPA. Apply via the link" }]);
  assert.equal(statusOf("jd:sakura-labs-backend-ab12").country, "japan", "set at ingest");
  assert.equal(statusOf("ck:indiacountry0000000000").country, "india");

  startProcessing();
  for (let i = 0; i < 300 && runState().running; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(statusOf("jd:sakura-labs-backend-ab12").status, "no_email");
  assert.deepEqual([statusOf("jd:fuji-backend-cd34").status, statusOf("jd:fuji-backend-cd34").reject_reason], ["rejected_prefilter", "Must already live in Japan (can't apply from abroad)"]);
  assert.equal(statusOf("ck:indiacountry0000000000").status, "no_email");
  const ev = db.prepare("SELECT e.data FROM events e JOIN posts p ON p.id = e.post_id WHERE p.urn = ? AND e.type = 'no_email'").get("jd:sakura-labs-backend-ab12") as { data: string };
  assert.equal(JSON.parse(ev.data).country, "japan", "the decision event says which country's filters were used");

  const all = (await api("GET", "/posts?status=to_approve")).body;
  assert.equal(all.views.to_approve, 2);
  assert.deepEqual(all.country_counts, { india: 1, japan: 2 });
  const jp = (await api("GET", "/posts?status=to_approve&country=japan")).body;
  assert.deepEqual(jp.posts.map((p: any) => p.urn), ["jd:sakura-labs-backend-ab12"]);
  assert.equal(jp.views.to_approve, 1);
  assert.equal(jp.counts.no_email, 1);
  assert.equal(jp.counts.filtered_out, 1);
  assert.deepEqual(jp.posts[0].japan, { japanese: "not required", visa: "yes", abroad: "yes" });
  const in_ = (await api("GET", "/posts?status=no_email&country=india")).body;
  assert.deepEqual(in_.posts.map((p: any) => [p.urn, p.japan]), [["ck:indiacountry0000000000", null]]);
  assert.equal((await api("GET", "/posts?country=usa")).body.country, null, "an unknown country = All");

  // Turning the residents rule off and re-applying brings the Fuji job back (it never reached the LLM, so it waits for Process).
  writeProfile({ ...PREFS, japan: { ...JAPAN, drop_residents_only: false } });
  reapplyRules();
  assert.equal(statusOf("jd:fuji-backend-cd34").status, "new");
  writeProfile(PREFS);
});

test("startup backfill: posts stored before 041 get their country once", () => {
  db.exec("UPDATE posts SET country = NULL");
  assert.equal(backfillCountries(), 3);
  assert.equal(statusOf("jd:sakura-labs-backend-ab12").country, "japan");
  assert.equal(statusOf("ck:indiacountry0000000000").country, "india");
  assert.equal(backfillCountries(), 0);
});

// ---------- Setup form ----------

test("Setup form: ticking Japan writes countries and a commented japan: block; comments elsewhere kept", async () => {
  const file = path.join(profileDir, "preferences.yaml");
  writeFileSync(
    file,
    `# my notes\nroles: [backend, node] # what I do\nmy_experience_years: 2\naccept_exp_range: [1, 4]\nlocations: [noida, remote]\nmust_have_any: [node]\navoid: []\n\n# Email limits\nsend:\n  daily_cap: 10\n`,
  );
  const got = (await api("GET", "/settings/preferences")).body;
  assert.deepEqual(got.values.countries, ["india"]);
  assert.deepEqual(got.values.japan.accept_exp_range, [1, 4], "the form starts Japan's range from India's");
  assert.equal(got.values.japan.drop_residents_only, true);
  // Saving without touching Japan adds nothing.
  await api("PUT", "/settings/preferences", { values: got.values });
  assert.doesNotMatch(readFileSync(file, "utf8"), /japan|countries|min_salary/);

  const values = {
    ...got.values, countries: ["india", "japan"], min_salary_lpa: 12,
    japan: { ...got.values.japan, locations: ["tokyo", "osaka"], min_salary_jpy: 6500000, drop_residents_only: false },
  };
  const r = await api("PUT", "/settings/preferences", { values });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const out = readFileSync(file, "utf8");
  assert.match(out, /^# my notes\nroles: \[backend, node\] # what I do/);
  assert.match(out, /^countries: \[india, japan\]$/m);
  assert.match(out, /^min_salary_lpa: 12$/m);
  assert.match(out, /# Job filters for Japan jobs \(041\)[^\n]*\n# Empty roles[^\n]*\njapan:\n  locations: \[tokyo, osaka\]\n  min_salary_jpy: 6500000\n  drop_residents_only: false\n/);
  assert.ok(out.indexOf("japan:") < out.indexOf("# Email limits"), "the japan block goes above send:");
  assert.match(out, /# Email limits\nsend:\n  daily_cap: 10/);
  const back = (await api("GET", "/settings/preferences")).body;
  assert.equal(back.check.state, "ok", JSON.stringify(back.check));
  assert.deepEqual(back.values.japan.locations, ["tokyo", "osaka"]);
  // A second save edits the block in place.
  await api("PUT", "/settings/preferences", { values: { ...back.values, japan: { ...back.values.japan, avoid: ["sales"], drop_residents_only: true } } });
  const out2 = readFileSync(file, "utf8");
  assert.match(out2, /japan:\n  locations: \[tokyo, osaka\]\n  min_salary_jpy: 6500000\n  drop_residents_only: true\n  avoid: \[sales\]\n/);
  assert.equal((await api("GET", "/settings/preferences")).body.check.state, "ok");
});
