// ALL LinkedIn DOM selectors live in this file (CLAUDE.md rule). When LinkedIn changes its
// HTML, this is the only file to fix. Each list is tried in order; the first match wins.
//
// LinkedIn serves two DOM generations:
//  - "sdui": new server-driven UI (seen 2026). Hashed class names, no data-urn, no permalinks.
//    Only stable hooks are used: role, data-testid, componentkey, aria-label, href.
//  - "classic": older feed markup with data-urn="urn:li:activity:…" and update-components-* classes.
//
// Never rely on hashed class names like "c127c4d1": they change on every LinkedIn deploy.

globalThis.HL_SELECTORS = {
  // ---- finding posts ----
  // sdui: the container's componentkey prefix changes between LinkedIn releases
  // ("expanded<hash>…" in April 2026, "update-card-focus<hash>…" in November 2026),
  // but it always ends in "FeedType_…". Match on that instead of the prefix.
  postRoots: [
    '[role="listitem"][componentkey*="FeedType_"]', // sdui (any prefix)
    '[role="listitem"][componentkey^="update-card-focus"]', // sdui, Nov 2026
    '[role="listitem"][componentkey^="expanded"]', // sdui, Apr 2026
    '[data-urn^="urn:li:activity:"]', // classic
    '[data-id^="urn:li:activity:"]',
    '[data-urn^="urn:li:ugcPost:"]',
  ],
  // Backup when no root matches: climb from a text box to its post container.
  textBoxForRootBackup: '[data-testid="expandable-text-box"]',
  rootBackupAncestor: '[role="listitem"], [componentkey*="FeedType_"], article',

  // ---- post id ----
  // sdui: componentkey="<any-prefix><hash>FeedType_MAIN_FEED" → <hash>. The hash is 43 chars
  // of base64url and identifies the post; the same hash also appears on an inner element as a
  // bare componentkey="<hash>" (backup).
  sduiKeyAttr: "componentkey",
  // Tried after the exact inner-element match (parse.js), in this order:
  sduiKeyPatterns: [
    /^(?:expanded|update-card-focus)([A-Za-z0-9_-]{16,128}?)(?:FeedType_.*)?$/, // known prefixes
    /([A-Za-z0-9_-]{43})FeedType_/, // unknown prefix: the 43 chars before FeedType_
  ],
  sduiInnerKeyPattern: /^[A-Za-z0-9_-]{43}$/,
  // classic: attributes that hold a URN, then any link/attr containing one
  urnAttrs: ["data-urn", "data-id"],
  urnPattern: /urn:li:(activity|ugcPost|share):\d{5,25}/,

  // ---- post text ----
  text: [
    '[data-testid="expandable-text-box"]', // sdui
    ".update-components-text", // classic
    ".feed-shared-inline-show-more-text",
    ".feed-shared-update-v2__description",
    '[dir="ltr"].break-words',
  ],
  // Elements inside the text box that are UI, not post text ("…more" toggle).
  textNoise: [
    '[data-testid="expandable-text-button"]',
    ".feed-shared-inline-show-more-text__see-more-less-toggle",
    "button",
  ],
  // Lines in the author header that are not the headline.
  authorLineNoise: /^(?:[•·]|(?:Verified|Premium|Following|Follow|Promoted|Sponsored|\d+(?:st|nd|rd|th)\+?)\b)/i,
  // Present while the post text is collapsed behind "…more".
  moreButton: [
    '[data-testid="expandable-text-button"]',
    ".feed-shared-inline-show-more-text__see-more-less-toggle",
  ],

  // ---- author ----
  // sdui: the profile/company link whose <p> lines start with the author name. Its header
  // (the link plus siblings, up to but excluding the post text) holds the lines
  // name, "• 3rd+", headline, "19h •". Apr 2026: all inside the link; Nov 2026: headline
  // and time are siblings of the link.
  authorMetaLink: 'a[href*="/in/"], a[href*="/company/"], a[href*="/school/"]',
  classicAuthorName: [
    ".update-components-actor__title span[aria-hidden='true']",
    ".update-components-actor__name span[aria-hidden='true']",
    ".update-components-actor__title",
    ".update-components-actor__name",
  ],
  classicAuthorHeadline: [
    ".update-components-actor__description span[aria-hidden='true']",
    ".update-components-actor__description",
  ],
  classicAuthorLink: [
    "a.update-components-actor__meta-link",
    ".update-components-actor__container a[href*='/in/']",
    ".update-components-actor__container a[href*='/company/']",
  ],
  classicPostedLabel: [
    ".update-components-actor__sub-description span[aria-hidden='true']",
    ".update-components-actor__sub-description",
  ],
  // Accessible labels that carry the author name: "View Abhijit Kadam’s profile"
  authorLabelAttrs: ["alt", "aria-label"],
  authorLabelPattern: /^View\s+(.+?)[’'`]s\s+(profile|page)/i,
  followButton: 'button[aria-label^="Follow "]',

  // ---- extras ----
  jobLink: 'a[href*="/jobs/view/"]',
  // Promoted posts are skipped.
  promoted: ['[aria-label="Why am I seeing this ad?"]', 'a[href*="/ad/"]'],
  promotedText: /^(Promoted|Sponsored)\b/m,

  // Relative time labels: 19h, 3d, 2w, 1mo, 1yr, 5m, now
  postedLabelPattern: /^(\d+\s?(s|m|h|d|w|mo|y|yr)|now|just now)\b/i,
  // ---- auto search runner (027) ----
  // Pages that mean "stop now": security checks, captchas, login walls. Matched on the URL path first,
  // then on the page structure. Never on body text: a post can say "unusual activity" too.
  haltPaths: [/^\/checkpoint\//, /^\/authwall/, /^\/uas\//, /^\/login/, /^\/signup/, /^\/security\//, /^\/error/],
  haltElements: [
    'iframe[src*="captcha"]',
    'iframe[title*="captcha" i]',
    "#captcha-internal",
    'form[action*="/checkpoint/"]',
    'form[action*="/uas/"]',
  ],
  // Signs you're logged in (for auto_start): the top navigation's links.
  loggedIn: ['a[href*="/mynetwork/"]', 'a[href*="/messaging/"]', "#global-nav"],
  // End of a search: the "Show more results" button (never clicked) or the empty-results message.
  // Matched on the text of buttons and headings only.
  endButtonText: /^\s*(show more results|see more results|load more)\s*$/i,
  noResultsText: /^\s*no results found\s*$/i,
  endTextHosts: "button, h1, h2, h3",
};

// ---- 033: job sites (Naukri, Indeed, Wellfound, Instahyre) ----
// Read from saved pages on 2026-11-27. A job page's schema.org JobPosting JSON-LD is read first wherever the site
// publishes one (Naukri, Wellfound): it's a standard, so it survives redesigns. Selectors below are for search lists,
// for sites without JSON-LD, and as backups. Hashed classes (Naukri's styles_x__AbC12) are only matched by their
// readable part ([class*="jd-header-title"]); the hash changes on every deploy.
globalThis.HL_JOB_SELECTORS = {
  jsonLd: 'script[type="application/ld+json"]',
  hosts: {
    naukri: /(^|\.)naukri\.com$/i,
    indeed: /(^|\.)indeed\.com$/i,
    wellfound: /(^|\.)wellfound\.com$/i,
    instahyre: /(^|\.)instahyre\.com$/i,
    tokyodev: /(^|\.)tokyodev\.com$/i, // 040
  },

  naukri: {
    // search list: one card per job, keyed by data-job-id
    card: ".srp-jobtuple-wrapper[data-job-id], [data-job-id].cust-job-tuple",
    cardId: "data-job-id",
    cardTitle: "a.title",
    cardCompany: "a.comp-name, .comp-name",
    cardExperience: ".expwdth, .exp-wrap",
    cardLocation: ".locWdth, .loc-wrap",
    cardSalary: ".sal-wrap span, .salary",
    cardSnippet: ".job-desc",
    cardSkills: "ul.tags-gt li",
    cardPosted: ".job-post-day",
    // job page backups (JSON-LD first)
    jobIdFromUrl: /-(\d{9,14})(?:[?#/]|$)/,
    pageTitle: '[class*="jd-header-title"]',
    pageCompany: '[class*="jd-header-comp-name"] a, [class*="jd-header-comp-name"]',
    pageExperience: '[class*="jhc__exp__"]', // not jhc__exp-salary-container (which also holds the salary)
    pageLocation: '[class*="jhc__location"]',
    pageSalary: '[class*="jhc__salary__"]',
    pageDescription: '[class*="job-desc-container"]',
    pageSkills: '[class*="key-skill"] a, [class*="key-skill"] span',
    pagePosted: '[class*="jhc__stat"]',
  },

  indeed: {
    // search list: the job title link carries the job key
    cardLink: "a[data-jk]",
    cardId: "data-jk",
    card: ".cardOutline, .job_seen_beacon, li",
    cardTitle: '[id^="jobTitle-"], span[title]',
    cardCompany: '[data-testid="company-name"]',
    cardLocation: '[data-testid="text-location"]',
    cardSalary: '[data-testid*="salary-snippet"]',
    cardSnippet: '[data-testid="belowJobSnippet"]',
    cardPosted: '[data-testid="myJobsStateDate"], .date',
    // job page, and the open job's panel on the search page
    jobKeyParams: ["jk", "vjk"],
    pageTitle: '[data-testid="vj-job-title"], [data-testid="jobsearch-JobInfoHeader-title"], h1',
    pageMeta: '[data-testid="company-info-metadata"], [data-testid="jobsearch-CompanyInfoContainer"]',
    pageCompany: '[data-testid="company-info-metadata"] a[aria-label], [data-testid="inlineHeader-companyName"]',
    pageSummary: '[data-testid="structured-job-summary"]',
    pageDescription: ".simple-job-description-html, #jobDescriptionText",
    selectedCard: 'a[data-jk][aria-pressed="true"]',
  },

  wellfound: {
    // search list: a company block (startup-header) followed by one row per job
    jobLink: 'a[href*="/jobs/"]',
    jobIdFromHref: /\/jobs\/(\d{3,12})-/,
    companyBlockHeader: '[data-testid="startup-header"]',
    companyName: "h2",
    rowDetail: "span.text-xs, span.pl-1", // salary • location • experience lines, "1 week ago"
    // job page: JSON-LD (identifier.value = the same id)
    pageDescription: '[class*="description"], main',
  },

  instahyre: {
    // search list
    card: ".employer-block",
    cardHeading: ".employer-job-name h2, h2.company-name", // "Company - Title"
    cardLocation: ".chip-location, .employer-chips-location",
    cardSkills: 'ul[id^="job-skills-"] li',
    cardNote: ".note-short, .employer-notes",
    // the job's pop-up on the opportunities page
    modal: ".right-section-modal",
    modalTitle: ".profile-info h1",
    modalCompany: ".profile-info .company-name",
    modalLocation: ".job-locations .location-span",
    modalExperience: ".job-locations .experience",
    modalDescription: "#job-description .profile-content, #job-description",
    modalSkills: "#job-skills-description li",
  },

  // 040: TokyoDev (tokyodev.com). The server can't read it (Cloudflare check), so only pages you open are read.
  // Job page: JSON-LD JobPosting first; the selectors below are backups. Not yet checked against a saved page: if
  // TokyoDev jobs don't show up, save a job page and the job list into test/pages/ and fix these.
  tokyodev: {
    // /companies/<company>/jobs/<job>, optionally under /ja/
    jobPath: /^(?:\/[a-z]{2})?\/companies\/([a-z0-9-]+)\/jobs\/([a-z0-9-]+)\/?$/i,
    jobLink: 'a[href*="/companies/"][href*="/jobs/"]',
    companyLink: 'a[href*="/companies/"]:not([href*="/jobs/"])',
    pageTitle: "main h1, h1",
    pageCompany: 'main a[href*="/companies/"]:not([href*="/jobs/"]), header a[href*="/companies/"]:not([href*="/jobs/"])',
    pageDescription: "main article, article, main",
  },
};
