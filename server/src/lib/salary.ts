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
