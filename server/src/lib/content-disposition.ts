// 049: a Content-Disposition header that works for file names like 履歴書_Taro_Yamada.pdf: an ASCII fallback plus the
// UTF-8 name (RFC 6266 / 5987). A header value with raw non-ASCII characters is refused by Node.

/** The Japanese document names in Latin letters, so the two PDFs keep different ASCII names. */
const ROMAJI: [RegExp, string][] = [[/職務経歴書/g, "Shokumu_Keirekisho"], [/履歴書/g, "Rirekisho"]];

export function contentDisposition(type: "inline" | "attachment", filename: string): string {
  const ascii = ROMAJI.reduce((s, [re, to]) => s.replace(re, to), filename)
    .replace(/[^\x20-\x7e]+/g, "_").replace(/["\\]/g, "_").replace(/^_+/, "") || "file.pdf";
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}
