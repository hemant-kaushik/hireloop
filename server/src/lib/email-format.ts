// Bold in emails (021). Templates and drafts mark bold as **text**. The sender sends two parts:
// plain text (markers removed) and HTML (<strong>, clickable links, line breaks). No other markdown.

const BOLD = /\*\*(?=\S)([^*\n]*?\S)\*\*/g;
const URL = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g;

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Removes **bold** markers that pair up on one line; anything else is left as written. */
export function toPlainText(body: string): string {
  return body.replace(BOLD, "$1");
}

/** True if the text has at least one **bold** pair. */
export const hasBold = (s: string): boolean => new RegExp(BOLD.source).test(s);

/** Drops all ** markers if they don't pair up (for LLM output, so a stray "**" never reaches an email). */
export function balanceBold(s: string): string {
  const pairs = (s.match(BOLD) ?? []).length * 2;
  const total = (s.match(/\*\*/g) ?? []).length;
  return pairs === total ? s : s.replace(/\*\*/g, "");
}

/** The HTML part: escaped text, **x** → <strong>, links → <a>, newlines → <br>. Styled like a plain Gmail message. */
export function toHtml(body: string): string {
  const html = escapeHtml(body)
    .replace(BOLD, "<strong>$1</strong>")
    .replace(URL, (u) => `<a href="${u}">${u}</a>`)
    .replace(/\n/g, "<br>\n");
  return `<div style="font-family: Arial, Helvetica, sans-serif; font-size: 14px; line-height: 1.5; color: #222;">\n${html}\n</div>`;
}
