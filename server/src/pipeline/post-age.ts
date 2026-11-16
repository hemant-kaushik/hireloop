// Post age from LinkedIn's relative label (015). The label is relative to when the extension saw the post
// ("3d" = posted about 3 days before capture), so decisions don't change on their own as days pass.

/** "now", "5m", "19h", "3d", "1w", "2mo", "1yr" → whole days (a lower bound: "1w" is 7–13 days); null if unknown. */
export function ageDays(label: string | null | undefined): number | null {
  if (!label) return null;
  const t = label.trim().toLowerCase();
  if (/^(just )?now\b/.test(t)) return 0;
  const m = t.match(/^(\d+)\s?(mo|yr|y|w|d|h|m|s)\b/);
  if (!m) return null;
  const n = Number(m[1]);
  const per: Record<string, number> = { s: 0, m: 0, h: 0, d: 1, w: 7, mo: 30, y: 365, yr: 365 };
  return n * per[m[2]];
}

/** Reason if the post is too old for `maxDays` (kept when the label is missing or unreadable). */
export function tooOld(label: string | null | undefined, maxDays: number | null): string | null {
  if (!maxDays) return null;
  const days = ageDays(label);
  if (days === null || days < maxDays) return null;
  return `Posted ${label!.trim()} ago (older than ${maxDays} days)`;
}
