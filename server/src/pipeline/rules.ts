// Stage 3: your preferences.yaml rules + score. Pure functions (no DB, no LLM), so
// "Re-apply rules" after editing preferences.yaml is instant and free.
//
// 010: every role in the post is checked on its own; the post is kept if any role fits.
// In a job list the post text belongs to every role, so text fallbacks (role / location / skills /
// avoid words found anywhere in the post) are used only for single-role posts.

import { canonical, findTerms, hasTerm } from "../lib/match.js";
import type { CountryPrefs, Preferences } from "../lib/profile.js";
import { formatAmount, yearlyAmount } from "../lib/salary.js";
import type { Extraction, Role } from "./extract-prompt.js";

/** Score weights (sum 100). Not-stated fields get half of their weight. */
export const WEIGHTS = { stack: 50, role: 20, experience: 20, location: 10 } as const;
/** Reasons listed for a job list where no role fits (the rest are summarized as "…and N more"). */
const MAX_LISTED = 5;

export type RulesInput = {
  text: string;
  extraction: Extraction;
  prefs: Pick<Preferences, "roles" | "my_experience_years" | "accept_exp_range" | "locations" | "must_have_any" | "avoid"> &
    Partial<Pick<Preferences, "disable_rules" | "min_score">> & Partial<Pick<CountryPrefs, "min_salary">>;
  skills: string[]; // from profile.md "## Skills" (local only)
  emails: string[]; // from the server regex over the post text, numbered [EMAIL1]… in the prompt
  phones?: string[]; // 022: HR phone numbers in the post (never sent to the LLM)
};

export type RoleResult = {
  fit: boolean;
  score: number | null;
  match_reasons: string[];
  filter_reasons: string[];
  emails: string[];
};

export type RulesOutcome = {
  // phone (022): fits and has an HR phone; contract (025): fits but is a contract / freelance job
  status: "not_job" | "filtered_out" | "matched" | "no_email" | "phone" | "contract";
  score: number | null;
  matchReasons: string[];
  filterReasons: string[];
  best: number | null; // index into extraction.roles
  roleResults: RoleResult[];
};

const fmtRange = (a: number | null, b: number | null) =>
  a !== null && b !== null ? (a === b ? `${a} yrs` : `${a}–${b} yrs`) : a !== null ? `${a}+ yrs` : `up to ${b} yrs`;

const SPREAD_LOCATION = /\b(pan[- ]india|anywhere in india|multiple (locations|cities)|across india)\b/i;
const INTERN_TITLE = /\b(interns?|internships?|trainees?|apprentices?)\b/i;
/** 025: a contract / freelance job. Bare "contract" isn't enough ("smart contracts" is a skill). */
const CONTRACT_TEXT = new RegExp(
  [
    "contract(ual)?[- ]?(basis|based|role|roles|position|positions|job|jobs|opening|openings|hire|hiring|employment|engagement|duration|period|assignment|project)",
    "on[- ]contract", "contractual", "c2h", "contract[- ]to[- ]hire", "freelanc(e|er|ers|ing)",
    "\\d+\\s*(\\+|-|–|to)?\\s*\\d*\\s*months?'?\\s+(contract|c2h)", "contract\\s+(of|for)\\s+\\d+\\s*(months?|weeks?)",
    "(job|employment|engagement|position)\\s*type\\s*[:\\-–]\\s*contract", "third[- ]party payroll",
  ].map((p) => `\\b${p}\\b`).join("|"),
  "i",
);
const CONTRACT_TITLE = /\b(contract(ual)?|freelanc\w*|c2h)\b/i;
const isContract = (r: Role, text: string) =>
  r.employment_type === "contract" || r.employment_type === "freelance" ||
  (CONTRACT_TITLE.test(r.title ?? "") && !/smart contract/i.test(r.title ?? "")) || CONTRACT_TEXT.test(text);

const EMPTY_ROLE: Role = {
  title: null, company: null, exp_min: null, exp_max: null, location: null, work_mode: null,
  employment_type: null, tech_stack: [], nice_to_have: [], apply_url: null, email_refs: [],
};

/** Checks one role. `text` is the post text for a single-role post, "" for a job list. */
function evalRole(r: Role, text: string, multi: boolean, input: RulesInput): Omit<RoleResult, "emails"> {
  const { prefs, skills } = input;
  const filter: string[] = [];
  const reasons: string[] = [];
  let score = 0;
  const title = r.title ?? "";

  // ---- internship role (pre-filter rule `internship`, applied per role) ----
  if (!prefs.disable_rules?.includes("internship") && (r.employment_type === "internship" || INTERN_TITLE.test(title))) {
    filter.push("Internship role");
  }

  // ---- avoid list ----
  const avoided = findTerms(`${title}\n${r.tech_stack.join(", ")}\n${text}`, prefs.avoid);
  if (avoided.length) filter.push(`Mentions ${avoided.map((a) => `"${a}"`).join(", ")} (avoid list)`);

  // ---- role ----
  const roleInTitle = findTerms(title, prefs.roles);
  const roleInText = roleInTitle.length || !text ? [] : findTerms(text, prefs.roles);
  if (roleInTitle.length) {
    score += WEIGHTS.role;
    reasons.push(`Role matches: ${roleInTitle.join(", ")}`);
  } else if (roleInText.length) {
    score += WEIGHTS.role / 2;
    reasons.push(`Role mentioned in text: ${roleInText.join(", ")}`);
  } else {
    filter.push(`Role ${r.title ? `"${r.title}"` : "(none stated)"} doesn't match your roles`);
  }

  // ---- experience ----
  // 023: the MINIMUM the role asks for must be inside accept_exp_range. With [2, 4], "1+" / "0–2" / "1–3" are
  // junior roles and are dropped; "2–5" and "3+" are kept; "5+" is too senior. No minimum stated = 0.
  const [accMin, accMax] = prefs.accept_exp_range;
  if (r.exp_min === null && r.exp_max === null) {
    score += WEIGHTS.experience / 2;
    reasons.push("Experience not stated");
  } else {
    const lo = r.exp_min ?? 0;
    const hi = r.exp_max ?? Infinity;
    const label = fmtRange(r.exp_min, r.exp_max);
    if (lo < accMin) {
      filter.push(`Asks for ${label}: below your minimum of ${accMin} yrs`);
    } else if (lo > accMax) {
      filter.push(`Needs ${label}; you accept ${accMin}–${accMax} yrs`);
    } else {
      const mine = prefs.my_experience_years;
      if (lo <= mine && mine <= hi) {
        score += WEIGHTS.experience;
        reasons.push(`Experience fits: ${label}`);
      } else {
        score += WEIGHTS.experience * 0.75;
        reasons.push(`Experience in your range: ${label}`);
      }
    }
  }

  // ---- location ----
  const loc = r.location ?? "";
  const remote = r.work_mode === "remote" || hasTerm(loc, "remote");
  const wantsRemote = prefs.locations.some((l) => canonical(l) === "remote");
  const cityPrefs = prefs.locations.filter((l) => canonical(l) !== "remote");
  const cityHits = findTerms(loc || text, cityPrefs);
  if (cityHits.length && (loc || !remote)) {
    score += WEIGHTS.location;
    reasons.push(`Location: ${cityHits.join(", ")}`);
  } else if (remote && wantsRemote) {
    score += WEIGHTS.location;
    reasons.push("Remote");
  } else if (!loc && !remote) {
    score += WEIGHTS.location / 2;
    reasons.push("Location not stated");
  } else if (SPREAD_LOCATION.test(loc)) {
    score += WEIGHTS.location / 2;
    reasons.push(`Location: ${loc}`);
  } else if (prefs.locations.length === 0) {
    score += WEIGHTS.location / 2;
  } else {
    filter.push(`Location "${loc || "remote"}" not in your locations`);
  }

  // ---- must-have ----
  // A list role with no stack of its own can't be checked: it passes as "stack not stated".
  if (prefs.must_have_any.length && !(multi && r.tech_stack.length === 0)) {
    const found = findTerms(`${r.tech_stack.join(", ")}\n${title}\n${text}`, prefs.must_have_any);
    if (!found.length) filter.push(`None of your must-have skills (${prefs.must_have_any.join(", ")})`);
  }

  // ---- stack overlap ----
  const mySkills = [...new Set([...prefs.must_have_any, ...skills])];
  if (r.tech_stack.length === 0) {
    score += WEIGHTS.stack / 2;
    reasons.push("Tech stack not stated");
  } else {
    const matched = r.tech_stack.filter((t) =>
      mySkills.some((k) => canonical(k) === canonical(t) || hasTerm(k, t) || hasTerm(t, k)),
    );
    score += WEIGHTS.stack * (matched.length / r.tech_stack.length);
    reasons.unshift(
      matched.length
        ? `Stack: ${matched.join(", ")} (${matched.length}/${r.tech_stack.length})`
        : `Stack: no overlap with your skills (0/${r.tech_stack.length})`,
    );
  }

  // ---- minimum salary (041): only a yearly salary the post states, in your currency; single-role posts only ----
  if (prefs.min_salary && text) {
    const pay = yearlyAmount(text, prefs.min_salary.currency);
    if (pay !== null && pay < prefs.min_salary.amount) {
      const c = prefs.min_salary.currency;
      filter.push(`Salary up to ${formatAmount(pay, c)}: below your minimum of ${formatAmount(prefs.min_salary.amount, c)}`);
    }
  }

  // ---- minimum score (025) ----
  const minScore = prefs.min_score ?? 0;
  if (!filter.length && minScore > 0 && Math.round(score) < minScore) {
    filter.push(`Score ${Math.round(score)}: below your minimum score of ${minScore}`);
  }

  const fit = filter.length === 0;
  return { fit, score: fit ? Math.round(score) : null, match_reasons: reasons, filter_reasons: filter };
}

export function applyRules(input: RulesInput): RulesOutcome {
  const { text, extraction: e, emails } = input;
  if (!e.is_job_post) {
    return {
      status: "not_job",
      score: null,
      matchReasons: [],
      filterReasons: [e.is_job_seeker ? "Author is looking for a job (not hiring)" : "Not a job post"],
      best: null,
      roleResults: [],
    };
  }

  const roles = e.roles.length ? e.roles : [EMPTY_ROLE];
  const multi = roles.length > 1;
  // If no role points at a specific email, every email in the post applies to every role.
  const anyRefs = roles.some((r) => r.email_refs.length);
  const results: RoleResult[] = roles.map((r) => ({
    ...evalRole(r, multi ? "" : text, multi, input),
    emails: anyRefs ? r.email_refs.map((n) => emails[n - 1]).filter((x): x is string => !!x) : emails,
  }));

  const fits = results.map((r, i) => ({ r, i })).filter((x) => x.r.fit);
  if (!fits.length) {
    const filterReasons = multi
      ? [
          `None of ${roles.length} roles fit`,
          ...results.slice(0, MAX_LISTED).map((r, i) => `${roles[i].title ?? "Untitled role"}: ${r.filter_reasons.join("; ")}`),
          ...(roles.length > MAX_LISTED ? [`…and ${roles.length - MAX_LISTED} more`] : []),
        ]
      : results[0].filter_reasons;
    return { status: "filtered_out", score: null, matchReasons: multi ? [] : results[0].match_reasons, filterReasons, best: null, roleResults: results };
  }

  // Best role: the highest score among fitting roles that have an email (so it can be emailed), else among all fits.
  const pool = fits.some((x) => x.r.emails.length) ? fits.filter((x) => x.r.emails.length) : fits;
  const best = pool.reduce((a, b) => ((b.r.score ?? 0) > (a.r.score ?? 0) ? b : a));
  const hasEmail = best.r.emails.length > 0;
  const hasPhone = (input.phones ?? []).length > 0;
  // The whole post text counts for contract words even in a job list ("all roles are on contract basis").
  const contract = !input.prefs.disable_rules?.includes("contract") && isContract(roles[best.i], text);
  const matchReasons = [
    ...(contract ? ["Contract job"] : []),
    ...best.r.match_reasons,
    ...(multi ? [`Fits ${fits.length} of ${roles.length} roles`] : []),
    ...(hasPhone
      ? [hasEmail ? "HR phone + email: call and email" : "HR phone, no email: call"]
      : hasEmail ? [] : [emails.length ? "No email for this role: apply manually" : "No email in the post: apply manually"]),
  ];
  return {
    // 025: contract jobs get their own tab first. 022: then a phone wins (call; email too if there is one). Then email → matched.
    status: contract ? "contract" : hasPhone ? "phone" : hasEmail ? "matched" : "no_email",
    score: best.r.score,
    matchReasons,
    filterReasons: [],
    best: best.i,
    roleResults: results,
  };
}
