// Auto search runner (027): the LinkedIn Posts-search address for a query. Shared by background.js and runner.js.
// /search/results/content/ is LinkedIn's own "Posts" filter, so opening this URL needs no click. It's the same
// address LinkedIn builds when you type a search and pick Posts, newest first.

globalThis.HL_SEARCH = {
  url(query, datePosted) {
    const p = new URLSearchParams({ keywords: query, origin: "FACETED_SEARCH", sortBy: '"date_posted"' });
    if (datePosted) p.set("datePosted", `"${datePosted}"`);
    return `https://www.linkedin.com/search/results/content/?${p.toString()}`;
  },
  /** True when `loc` is the Posts search for `query` (any extra filters LinkedIn adds are fine). */
  matches(loc, query) {
    if (!/^\/search\/results\/content\/?$/.test(loc.pathname)) return false;
    const kw = new URLSearchParams(loc.search).get("keywords") || "";
    return kw.replace(/\s+/g, " ").trim().toLowerCase() === String(query).replace(/\s+/g, " ").trim().toLowerCase();
  },
};
