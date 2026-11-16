// Groups drop reasons into short categories (used by `npm run replay` and the Stats page).

/** "Needs 6+ yrs; you accept 2–4 yrs" → "Experience out of range" (so reasons group into a short list). */
export function reasonCategory(reason: string): string {
  const r = reason.trim();
  const rules: [RegExp, string][] = [
    [/^None of \d+ roles fit/, "Job list: no role fits"],
    [/^Needs .* you accept/, "Experience out of range"],
    [/^Location .* not in your locations/, "Location not in your list"],
    [/\(avoid list\)$/, "Avoid list"],
    [/doesn't match your roles$/, "Role doesn't match"],
    [/^None of your must-have skills/, "No must-have skill"],
    [/^Internship role$/, "Internship role"],
    [/^Author matches block list/, "Blocked author"],
    [/^Posted .* ago \(older than \d+ days\)$/, "Posted too long ago"],
  ];
  for (const [re, label] of rules) if (re.test(r)) return label;
  return r.replace(/\s*\(.*\)\s*$/, ""); // pre-filter reasons: "Internship/stipend (Interns)" → "Internship/stipend"
}
