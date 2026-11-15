// SYNTHETIC posts only (no real people or companies). Each covers one pre-filter rule, rules check or edge case.
// `llm` is what the fake LLM replies; null = the post must never reach the LLM (dropped by the free pre-filter);
// "fail" = the provider errors. Expectations assume DUMMY_PREFS from helpers.ts:
//   roles full stack/backend/node/mern/software engineer · 2 yrs, accept 1–4 · noida/gurgaon/bangalore/remote ·
//   must-have node/react/python · avoid unpaid/sales · block "Ocean IT".

export type Synthetic = {
  id: string; // also written into the text as [S:id] so the fake LLM can find its reply
  author: string;
  text: string;
  llm: Record<string, unknown> | "fail" | null;
  expect: { status: string; reason?: RegExp };
};

const role = (o: Record<string, unknown> = {}) => ({
  title: "Node.js Developer", company: "Acme", exp_min: 2, exp_max: 4, location: "Noida", work_mode: "onsite",
  employment_type: "full-time", tech_stack: ["Node.js", "React", "PostgreSQL"], apply_url: null, email_refs: [], ...o,
});
const job = (roles: Record<string, unknown>[], o: Record<string, unknown> = {}) => ({
  is_job_post: true, is_job_seeker: false, company: "Acme", apply_url: null, summary: "Synthetic role", roles, ...o,
});
const one = (o: Record<string, unknown> = {}) => job([role(o)]);

const raw: Omit<Synthetic, "text">[] & { body: string }[] = [
  // ---------- pre-filter (free, no LLM) ----------
  { id: "01", author: "Ocean IT Solutions", body: "We're hiring Node devs in Noida, mail hr@ocean.example", llm: null, expect: { status: "blocked", reason: /block list/ } },
  { id: "02", author: "Dev A", body: "Great talks at the JS meetup today, thanks everyone", llm: null, expect: { status: "rejected_prefilter", reason: /No hiring signal/ } },
  { id: "03", author: "HR B", body: "Walk-in interview for Node developers this Saturday, Noida. We are hiring!", llm: null, expect: { status: "rejected_prefilter", reason: /F2F/ } },
  { id: "04", author: "HR C", body: "We're hiring React devs in Dubai, mail hr@acme.example", llm: null, expect: { status: "rejected_prefilter", reason: /Non-India.*Dubai/ } },
  { id: "05", author: "HR D", body: "Hiring a Node developer for our Noida office. Local candidates only.", llm: null, expect: { status: "rejected_prefilter", reason: /Local candidates only/ } },
  { id: "06", author: "HR E", body: "We're hiring interns for our React team, stipend 10k per month", llm: null, expect: { status: "rejected_prefilter", reason: /Internship/ } },
  { id: "07", author: "Dev F", body: "Open to work! I'm actively looking for my next job as a frontend dev. Referrals appreciated.", llm: null, expect: { status: "rejected_prefilter", reason: /Job seeker/ } },
  { id: "08", author: "HR G", body: "Hiring a Node developer, 3 LPA, Noida", llm: null, expect: { status: "rejected_prefilter", reason: /Low salary/ } },
  { id: "09", author: "HR H", body: "We are a staffing agency hiring Node devs for our clients", llm: null, expect: { status: "rejected_prefilter", reason: /Staffing/ } },

  // ---------- pre-filter exceptions: these continue to the LLM ----------
  { id: "10", author: "HR I", body: "We're hiring remote React devs (remote India). Our HQ is in London. jobs@acme.example",
    llm: one({ title: "Full Stack Developer (React)", location: "Remote (India)", work_mode: "remote" }), expect: { status: "matched", reason: /Remote/ } },
  { id: "11", author: "HR J", body: "We’re hiring a Node.js developer, 2–4 yrs, Noida. careers@acme.example", // curly apostrophe
    llm: one(), expect: { status: "matched", reason: /Experience fits/ } },
  { id: "12", author: "Recruiter K", body: "Looking for a new opportunity? Here are today's openings: Node.js Developer at Acme, Noida, 2-4 yrs. hr@acme.example",
    llm: one(), expect: { status: "matched" } },
  { id: "13", author: "Recruiter L", body: "Openings today\n1️⃣ Full Stack Developer – Noida – 2-4 yrs\n2️⃣ QA Intern – Pune\n3️⃣ Senior Java Lead – Noida – 8+ yrs\nhr@acme.example",
    llm: job([
      role({ title: "Full Stack Developer" }),
      role({ title: "QA Intern", employment_type: "internship", location: "Pune", exp_min: null, exp_max: null, tech_stack: [] }),
      role({ title: "Senior Java Lead", exp_min: 8, exp_max: null, tech_stack: ["Java"] }),
    ], { company: null }),
    expect: { status: "matched", reason: /Fits 1 of 3 roles/ } },

  // ---------- LLM classification ----------
  { id: "14", author: "HR M", body: "Hiring tips: how we interview candidates at our company", llm: { is_job_post: false, is_job_seeker: false },
    expect: { status: "not_job", reason: /Not a job post/ } },
  { id: "15", author: "Dev N", body: "Please refer me, looking for a backend developer role in Noida", llm: { is_job_post: false, is_job_seeker: true },
    expect: { status: "not_job", reason: /looking for a job/ } },

  // ---------- rules on a single role ----------
  { id: "16", author: "HR O", body: "We're hiring a Node.js developer. 2-4 yrs. Noida. jobs@acme.example", llm: one(), expect: { status: "matched", reason: /Stack: Node\.js, React, PostgreSQL \(3\/3\)/ } },
  { id: "17", author: "HR P", body: "We're hiring a Node.js developer. 2-4 yrs. Noida. Apply via the job link", llm: one(), expect: { status: "no_email", reason: /apply manually/ } },
  { id: "18", author: "HR Q", body: "We're hiring a Node.js developer, 6-10 yrs, Noida. jobs@acme.example", llm: one({ exp_min: 6, exp_max: 10 }), expect: { status: "filtered_out", reason: /Needs 6–10 yrs/ } },
  { id: "19", author: "HR R", body: "We're hiring a Node.js developer, 3+ yrs, Noida. jobs@acme.example", llm: one({ exp_min: 3, exp_max: null }), expect: { status: "matched", reason: /overlaps your range: 3\+ yrs/ } },
  { id: "20", author: "HR S", body: "We're hiring a Node.js developer in Noida. jobs@acme.example", llm: one({ exp_min: null, exp_max: null }), expect: { status: "matched", reason: /Experience not stated/ } },
  { id: "21", author: "HR T", body: "We're hiring a Node.js developer, 2-4 yrs, Chennai. jobs@acme.example", llm: one({ location: "Chennai" }), expect: { status: "filtered_out", reason: /Location "Chennai"/ } },
  { id: "22", author: "HR U", body: "We're hiring a Node.js developer, 2-4 yrs. jobs@acme.example", llm: one({ location: null, work_mode: null }), expect: { status: "matched", reason: /Location not stated/ } },
  { id: "23", author: "HR V", body: "We're hiring a Node.js developer, 2-4 yrs, PAN India. jobs@acme.example", llm: one({ location: "PAN India" }), expect: { status: "matched", reason: /PAN India/ } },
  { id: "24", author: "HR W", body: "We're hiring a remote Node.js developer, 2-4 yrs. jobs@acme.example", llm: one({ location: null, work_mode: "remote" }), expect: { status: "matched", reason: /Remote/ } },
  { id: "25", author: "HR X", body: "We're hiring a Node.js developer who will also help our sales team. jobs@acme.example", llm: one(), expect: { status: "filtered_out", reason: /"sales" \(avoid list\)/ } },
  { id: "26", author: "HR Y", body: "We're hiring a Node.js developer with Salesforce exposure. jobs@acme.example", llm: one(), expect: { status: "matched" } },
  { id: "27", author: "HR Z", body: "We're hiring a Data Analyst, 2-4 yrs, Noida. jobs@acme.example", llm: one({ title: "Data Analyst", tech_stack: ["Excel", "SQL"] }), expect: { status: "filtered_out", reason: /doesn't match your roles/ } },
  { id: "28", author: "HR AA", body: "We're hiring a Java backend developer, Spring Boot, Noida. jobs@acme.example", llm: one({ title: "Java Backend Developer", tech_stack: ["Java", "Spring Boot"] }), expect: { status: "filtered_out", reason: /None of your must-have skills/ } },

  // ---------- job lists ----------
  { id: "29", author: "Recruiter AB", body: "Openings\n• Data Analyst – Noida\n• Sales Manager – Noida\n• Java Lead – Pune\nhr@acme.example",
    llm: job([role({ title: "Data Analyst", tech_stack: ["SQL"] }), role({ title: "Sales Manager", tech_stack: [] }), role({ title: "Java Lead", tech_stack: ["Java"], location: "Pune" })], { company: null }),
    expect: { status: "filtered_out", reason: /None of 3 roles fit/ } },
  { id: "30", author: "Recruiter AC", body: "Hiring now:\n1. Full Stack Developer, Noida – mail fs@alpha.example\n2. Node.js Developer, Gurgaon – mail node@beta.example\n3. QA Engineer, Noida – mail qa@gamma.example",
    llm: job([
      role({ title: "Full Stack Developer", company: "Alpha", email_refs: [1] }),
      role({ title: "Node.js Developer", company: "Beta", location: "Gurgaon", email_refs: [2] }),
      role({ title: "QA Engineer", company: "Gamma", tech_stack: ["Selenium"], email_refs: [3] }),
    ], { company: null }),
    expect: { status: "matched", reason: /Fits 2 of 3 roles/ } },
  { id: "31", author: "Recruiter AD", body: "Hiring now:\n1. Full Stack Developer, Noida – apply on our site\n2. Data Analyst, Noida – mail da@delta.example\n3. Designer, Noida – mail ds@delta.example",
    llm: job([role({ title: "Full Stack Developer" }), role({ title: "Data Analyst", tech_stack: ["SQL"], email_refs: [1] }), role({ title: "Designer", tech_stack: ["Figma"], email_refs: [2] })], { company: null }),
    expect: { status: "no_email", reason: /No email for this role: apply manually/ } },
  { id: "32", author: "Curator AE", body: "New roles this week\n• Lead – Public Relations — Gurugram\n• Sales Executive — Noida\n• MERN Stack Developer — Noida\n• QA Tester (Intern) — Kochi\nhr@curated.example",
    llm: job([
      role({ title: "MERN Stack Developer", tech_stack: ["MongoDB", "Express", "React", "Node.js"], exp_min: null, exp_max: null }),
      role({ title: "Lead – Public Relations", location: "Gurugram", tech_stack: [], exp_min: null, exp_max: null }),
      role({ title: "Sales Executive", tech_stack: [], exp_min: null, exp_max: null }),
      role({ title: "QA Tester (Intern)", location: "Kochi", tech_stack: [], exp_min: null, exp_max: null }),
    ], { company: null }),
    expect: { status: "matched", reason: /Fits 1 of 4 roles/ } },

  // ---------- robustness ----------
  { id: "33", author: "HR AF", body: "We're hiring a Node.js developer, 2-4 yrs, Noida. jobs@acme.example", // pre-010 flat reply
    llm: { is_job_post: true, title: "Node.js Developer", other_titles: [], exp_min: 2, exp_max: 4, location: "Noida", tech_stack: ["Node.js"] },
    expect: { status: "matched", reason: /Stack: Node\.js \(1\/1\)/ } },
  { id: "34", author: "HR AG", body: "We're hiring a Node.js developer, Noida. jobs@acme.example", llm: "fail", expect: { status: "error", reason: /HTTP 503/ } },
] as never;

export const SYNTHETIC: Synthetic[] = (raw as unknown as (Omit<Synthetic, "text"> & { body: string })[]).map(({ body, ...s }) => ({
  ...s,
  text: `[S:${s.id}] ${body}`,
}));
