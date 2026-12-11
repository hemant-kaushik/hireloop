// 041: which country a job is in, and the Japan facts shown on it (Japanese level, visa, apply from abroad).
// Plain code (no LLM), so it works on posts already stored and costs nothing.

export const COUNTRIES = ["india", "japan"] as const;
export type Country = (typeof COUNTRIES)[number];
export const COUNTRY_LABEL: Record<Country, string> = { india: "India", japan: "Japan" };

/** 032 / 033 / 040: posts fetched from job boards and job sites (not LinkedIn captures). */
export const JOB_BOARD_SOURCES = ["greenhouse", "lever", "ashby", "serpapi", "naukri", "indeed", "wellfound", "instahyre", "japandev", "tokyodev"];
const JAPAN_SITES = ["japandev", "tokyodev"];

export const INDIA_CITIES =
  /\b(Bangalore|Bengaluru|Mumbai|Pune|Hyderabad|Chennai|Delhi|Noida|Gurgaon|Gurugram|Kolkata|Ahmedabad|Jaipur|Indore|Chandigarh|Mohali|Kochi|Lucknow|Bhopal|Nagpur|Coimbatore|Surat|Visakhapatnam|Thiruvananthapuram|India)\b/i;
const JAPAN_PLACES =
  /\b(Japan|Tokyo|Osaka|Kyoto|Yokohama|Nagoya|Fukuoka|Sapporo|Kobe|Sendai|Hiroshima|Kawasaki|Saitama|Chiba|Shibuya|Shinjuku|Minato[- ]ku|Okinawa|Naha)\b|日本|東京|大阪|京都|横浜|名古屋|福岡|札幌/i;

/** The header of a job-board post: title, company, location and detail lines, before the first blank line. */
export const headerOf = (text: string): string => text.split(/\n\s*\n/)[0];

/**
 * Japan Dev / TokyoDev → Japan. Other job boards → Japan when their Location line names Japan or a Japanese city.
 * LinkedIn posts → Japan when the text names Japan and no Indian city. Everything else → India.
 */
export function countryOf(post: { source?: string | null; text: string }): Country {
  const source = post.source ?? "";
  if (JAPAN_SITES.includes(source)) return "japan";
  if (JOB_BOARD_SOURCES.includes(source)) {
    const head = headerOf(post.text);
    const loc = head.match(/^Location:\s*(.+)$/m)?.[1] ?? head;
    return JAPAN_PLACES.test(loc) ? "japan" : "india";
  }
  return JAPAN_PLACES.test(post.text) && !INDIA_CITIES.test(post.text) ? "japan" : "india";
}

// ---------- facts shown on Japan jobs (never used to drop a job) ----------

const headerLine = (text: string, label: string): string | null =>
  headerOf(text).match(new RegExp(`^${label}:\\s*(.+?)\\s*$`, "mi"))?.[1] ?? null;

const JLPT = /\bJLPT\s*(N[1-5])\b|\b(N[1-5])\s*(?:level\s*)?(?:Japanese|JLPT|or (?:above|higher|better)|以上)|日本語能力試験\s*(N[1-5])/i;
const LEVEL_BEFORE = /\b(native|fluent|business|conversational|basic|daily)[- ](?:level\s+)?Japanese\b/i;
const LEVEL_AFTER = /\bJapanese\s*(?:language\s*)?(?:\(|:|-|–)?\s*(native|fluent|business|conversational|basic)(?:[- ]level)?\b/i;
const NOT_REQUIRED = /\b(?:no|not)\s+Japanese\s+(?:is\s+)?(?:required|necessary|needed)\b|\bJapanese\s+(?:language\s+)?(?:skills?\s+)?(?:is\s+|are\s+)?not\s+(?:required|necessary|needed)\b/i;
const A_PLUS = /\bJapanese\s+(?:language\s+)?(?:skills?\s+)?(?:is\s+|are\s+)?(?:a\s+)?(?:plus|bonus|nice[- ]to[- ]have|preferred)\b/i;

/** The Japanese level a job asks for: "N2", "business", "not required", "a plus"… or null when not stated. */
export function japaneseLevel(text: string): string | null {
  const line = headerLine(text, "Japanese");
  if (line) return line.toLowerCase();
  const n = text.match(JLPT);
  if (n) return (n[1] ?? n[2] ?? n[3]).toUpperCase();
  if (NOT_REQUIRED.test(text)) return "not required";
  const w = text.match(LEVEL_BEFORE) ?? text.match(LEVEL_AFTER);
  if (w) return w[1].toLowerCase() === "daily" ? "conversational" : w[1].toLowerCase();
  if (A_PLUS.test(text)) return "a plus";
  return null;
}

const VISA_NO =
  /\b(?:no|not|unable to|cannot|can't|can ?not|don't|do not|does not|doesn't|will not|won't)\s+(?:currently\s+)?(?:provide\s+|offer\s+|support\s+)?(?:any\s+)?(?:work\s+)?visa\s+sponsorship\b|\b(?:unable to|cannot|can't|do not|don't|does not|doesn't|will not|won't|not able to)\s+sponsor\b|\bvisa\s+sponsorship\s*(?:is\s+)?(?::\s*)?(?:not\s+(?:available|provided|offered)|unavailable)\b/i;
const VISA_YES =
  /\bvisa\s+sponsorship\s*(?:is\s+)?(?::\s*)?(?:available|provided|offered|yes)\b|\b(?:we|will|can|happy to)\s+sponsor\s+(?:your\s+|a\s+)?(?:work\s+)?visas?\b|\bsponsors?\s+(?:work\s+)?visas?\b|\bvisa\s+(?:support|sponsorship)\s+(?:for|to)\b|\bprovides?\s+(?:work\s+)?visa\s+sponsorship\b|ビザ(?:取得)?サポート/i;

/** Visa sponsorship: "yes" | "no" | null (not stated). */
export function visaSponsorship(text: string): "yes" | "no" | null {
  const line = headerLine(text, "Visa sponsorship");
  if (line) return /^(no|false)/i.test(line) ? "no" : /^(yes|true)/i.test(line) ? "yes" : null;
  if (VISA_NO.test(text)) return "no";
  if (VISA_YES.test(text)) return "yes";
  return null;
}

const RESIDENTS = [
  /\bmust\s+(?:already|currently)\s+(?:be\s+)?(?:live|living|reside|residing|located|based|resident)\s+in\s+Japan\b/i,
  /\b(?:applicants?|candidates?)\s+(?:who\s+are\s+)?(?:currently|already)\s+(?:living\s+|residing\s+|located\s+|based\s+)?in\s+Japan\b/i,
  /\bonly\s+(?:accept(?:ing)?|consider(?:ing)?)\s+(?:applicants?|candidates?|applications)\s+(?:from\s+(?:people|those)\s+)?(?:currently\s+)?(?:living\s+|residing\s+|located\s+|based\s+)?in\s+Japan\b/i,
  /\b(?:applicants?|candidates?)\s+(?:living|residing|located|based)\s+in\s+Japan\s+only\b/i,
  /\b(?:residents?\s+of|resident\s+in)\s+Japan\s+only\b|\bJapan\s+residents\s+only\b/i,
  /\bno\s+overseas\s+(?:applicants?|candidates?|applications)\b/i,
  /\b(?:unable|not able)\s+to\s+(?:consider|accept)\s+(?:applicants?|candidates?|applications)\s+(?:from\s+|who\s+(?:are|live)\s+)?(?:outside(?:\s+of)?\s+Japan|overseas|abroad)\b/i,
  /日本(?:国内)?在住/,
];

/** Words showing the job needs you to already live in Japan, or null. Japan Dev's "Apply from abroad: yes" wins. */
export function residentsOnly(text: string): string | null {
  const line = headerLine(text, "Apply from abroad");
  if (line) return /^no\b/i.test(line) ? "can't apply from abroad" : null;
  for (const re of RESIDENTS) {
    const m = text.match(re);
    if (m) return m[0].slice(0, 60);
  }
  return null;
}

export type JapanFacts = { japanese: string | null; visa: "yes" | "no" | null; abroad: "yes" | "no" | null };

/** What the Posts page shows on a Japan job. */
export function japanFacts(text: string): JapanFacts {
  const line = headerLine(text, "Apply from abroad");
  const abroad = line ? (/^no\b/i.test(line) ? "no" : /^yes\b/i.test(line) ? "yes" : null) : residentsOnly(text) ? "no" : null;
  return { japanese: japaneseLevel(text), visa: visaSponsorship(text), abroad };
}
