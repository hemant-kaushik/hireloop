// 035: the salary a post states, read from its text by plain code (free, works on posts already stored).
// Conservative on purpose: showing nothing is better than showing a number that isn't the pay.

const NUM = String.raw`\d[\d,]*(?:\.\d+)?`;
const DASH = String.raw`\s*(?:-|–|—|to)\s*`;
const CUR = String.raw`(?:₹|\$|€|£|¥|\bINR\b|\bRs\.?)`;
const PER = String.raw`(?:\s*(?:per|\/|a)\s*(?:annum|year|yr|month|mo|hour|hr)\b|\s*p\.?a\.?(?![a-z]))`;
const LAKH = String.raw`(?:LPA\b|(?:lacs?|lakhs?)${PER})`;

/** "Salary: …" / "CTC - …" at the start of a line. "Current CTC" and "Expected CTC" start with another word. */
const LABELLED = /^[^\p{L}\p{N}\n]*(?:salary|ctc|package|compensation|stipend|pay)(?:\s+(?:range|budget|offered))?\s*\**\s*[:\-–—]\s*\**\s*(.+)$/gimu;
const AMOUNTS = [
  // 12-18 LPA · up to 20 LPA · 14-20 Lacs PA
  new RegExp(String.raw`(?:up\s?to\s+)?(?:${CUR}\s?)?${NUM}(?:\s?L)?(?:${DASH}(?:${CUR}\s?)?${NUM})?\s*\+?\s*${LAKH}`, "i"),
  // $120,000 - $150,000 · ₹8L–12L ("$5M" style funding figures don't match)
  new RegExp(String.raw`${CUR}\s?${NUM}\s?(?:[kKL](?![a-z]))?${DASH}(?:${CUR}\s?)?${NUM}(?![\d.,]*\s?(?:[mMbB]\b|million|billion|cr))\s?(?:[kKL](?![a-z]))?(?:${PER})?`),
  // ₹50,000 per month
  new RegExp(String.raw`${CUR}\s?${NUM}\s?(?:[kKL](?![a-z]))?${PER}`, "i"),
];
/** The candidate's own numbers, asked for by the post. */
const ASKED = /\b(current|expected|present|last drawn)\b[^\n]{0,25}$/i;
const NOTHING = /not (?:disclosed|mentioned|specified)|undisclosed|confidential/i;

// Google Jobs sometimes loses the dash ("10L14L a year"): put it back.
const tidy = (s: string) => s.replace(/(\d[LK])(?=₹?\d)/g, "$1–").replace(/\*+/g, "").replace(/\s+/g, " ").replace(/[\s.,;|]+$/, "").trim().slice(0, 60);

export function salaryFrom(text: string): string | null {
  for (const m of text.matchAll(LABELLED)) {
    const value = tidy(m[1].split("|")[0]);
    if (/\d/.test(value) && !NOTHING.test(value)) return value;
  }
  for (const re of AMOUNTS) {
    for (const m of text.matchAll(new RegExp(re.source, `${re.flags}g`))) {
      if (!ASKED.test(text.slice(Math.max(0, m.index - 40), m.index))) return tidy(m[0]);
    }
  }
  return null;
}

// ---------- 041: the stated yearly pay as a number, for the minimum-salary check ----------

export type Currency = "INR" | "JPY";
const MONTHLY = /(?:per|\/|a)\s*(?:month|mo|hour|hr|day)\b|\bmonthly\b|\bhourly\b|月給|月収|時給|日給/i;
const INR = /₹|\bINR\b|\bRs\.?|\bLPA\b|\blakhs?\b|\blacs?\b|\d\s?L\b/i;
const JPY = /¥|￥|\bJPY\b|\byen\b|円|万/i;
const MAN_EN = /(\d[\d,]*(?:\.\d+)?)\s*万(?:円)?(?:\s*(?:-|–|—|〜|～|~|to)\s*(\d[\d,]*(?:\.\d+)?)\s*万)?/;

/** Each number in a salary text, scaled by its unit (L / lakh = 100,000; k = 1,000; M = 1,000,000; 万 = 10,000). */
function amounts(s: string, lakhs: boolean): number[] {
  const out: number[] = [];
  for (const m of s.matchAll(/(\d[\d,]*(?:\.\d+)?)\s?(lakhs?|lacs?|L(?![a-z])|LPA|k(?![a-z])|K(?![a-z])|M(?![a-z])|million|万)?/gi)) {
    const n = Number(m[1].replace(/,/g, ""));
    if (!Number.isFinite(n)) continue;
    const unit = (m[2] ?? "").toLowerCase();
    const scale = unit.startsWith("l") ? 1e5 : unit === "k" ? 1e3 : unit === "m" || unit === "million" ? 1e6 : unit === "万" ? 1e4 : lakhs && n < 1000 ? 1e5 : 1;
    out.push(n * scale);
  }
  return out;
}

/**
 * The top of the yearly salary a post states, in rupees or yen, or null when there is none, it isn't yearly, or it's
 * in another currency. Conservative: null means "don't check", never "too low".
 */
export function yearlyAmount(text: string, currency: Currency): number | null {
  let s = salaryFrom(text);
  if (currency === "JPY" && (!s || !JPY.test(s))) s = text.match(MAN_EN)?.[0] ?? s;
  if (!s || MONTHLY.test(s)) return null;
  if (currency === "INR") {
    if (!INR.test(s) || JPY.test(s) || /[$€£]/.test(s)) return null;
    const lakhs = /\bLPA\b|lakh|lac|\d\s?L\b/i.test(s);
    const nums = amounts(s, lakhs).filter((n) => n >= 50_000); // "2-4 yrs" style stray numbers stay out
    return nums.length ? Math.max(...nums) : null;
  }
  if (!JPY.test(s) || /₹|\$|€|£|\bINR\b/.test(s)) return null;
  const nums = amounts(s, false).filter((n) => n >= 500_000);
  return nums.length ? Math.max(...nums) : null;
}

/** "18 LPA" / "¥6,000,000", for filter reasons. */
export const formatAmount = (n: number, currency: Currency): string =>
  currency === "INR" ? `${Number((n / 1e5).toFixed(1))} LPA` : `¥${Math.round(n).toLocaleString("en-US")}`;
