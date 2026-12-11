// 033: reads jobs from Naukri, Indeed, Wellfound and Instahyre pages you open (040: and TokyoDev). Pure DOM reading, no side effects,
// so it can be tested on saved pages (test/jobsites.test.html). Selectors come from selectors.js (HL_JOB_SELECTORS).
//
// HL_JOBS.parse(document, location) → { site, jobs: [...] }. One job:
//   { site, key, title, company, location, experience, salary, skills[], postedText, postedAt, url, applyUrl,
//     description, partial }
// partial = read from a search list (snippet only); the job's own page gives the full description.

(() => {
  const S = globalThis.HL_JOB_SELECTORS;

  const clean = (s) =>
    (s || "")
      .replace(/[​-‍⁠﻿]/g, "")
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t ]+/g, " ")
      .replace(/ *\n */g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  const oneLine = (s) => clean(s).replace(/\s*\n\s*/g, " ").trim();

  /** Readable text of an element: block elements and <br> become line breaks, list items get "- ". */
  function textOf(el) {
    if (!el) return "";
    const c = el.cloneNode(true);
    c.querySelectorAll("script, style, svg, button").forEach((n) => n.remove());
    c.querySelectorAll("br").forEach((br) => br.replaceWith("\n"));
    c.querySelectorAll("li").forEach((li) => li.prepend("- "));
    c.querySelectorAll("p, li, div, h1, h2, h3, h4, h5, h6, tr, ul, ol, section").forEach((b) => b.append("\n"));
    return clean(c.textContent);
  }
  /** HTML from JSON-LD → text, parsed inertly (DOMParser runs no scripts and loads no images). */
  const htmlText = (html) => (html ? textOf(new DOMParser().parseFromString(String(html), "text/html").body) : "");

  /** First match, trying each comma-separated selector IN ORDER (querySelector("a, b") returns whichever comes first
   *  in the page, so a broad backup like "h1" could win over the precise selector before it). */
  const q = (root, sel) => {
    if (!root || !sel) return null;
    for (const part of sel.split(/,(?![^[]*\])/)) {
      const el = root.querySelector(part.trim());
      if (el) return el;
    }
    return null;
  };
  const qa = (root, sel) => (sel ? [...root.querySelectorAll(sel)] : []);
  const lineOf = (root, sel) => oneLine(q(root, sel)?.textContent);
  const abs = (href, base) => {
    try {
      const u = new URL(href, base);
      return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
    } catch {
      return null;
    }
  };
  const noQuery = (url) => {
    try {
      const u = new URL(url);
      u.search = "";
      u.hash = "";
      return u.toString();
    } catch {
      return null;
    }
  };

  /** Stable short hash (FNV-1a, 32 bit) for sites whose pages show no job id. */
  function fnv(s) {
    let h = 0x811c9dc5;
    for (const ch of s) {
      h ^= ch.codePointAt(0);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, "0");
  }
  const norm = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

  function siteOf(loc) {
    const host = (loc && loc.hostname) || "";
    return Object.keys(S.hosts).find((k) => S.hosts[k].test(host)) || null;
  }

  // ---------- JSON-LD (schema.org JobPosting) ----------

  function jobPostings(doc) {
    const out = [];
    for (const s of qa(doc, S.jsonLd)) {
      let j;
      try {
        j = JSON.parse(s.textContent);
      } catch {
        continue;
      }
      const all = [j, ...(Array.isArray(j) ? j : []), ...((j && j["@graph"]) || [])].flat();
      for (const x of all) if (x && (x["@type"] === "JobPosting" || (Array.isArray(x["@type"]) && x["@type"].includes("JobPosting")))) out.push(x);
    }
    return out;
  }

  const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
  function ldLocation(jp) {
    const places = arr(jp.jobLocation).map((p) => (p && p.address) || {});
    const names = places
      .map((a) => [arr(a.addressLocality)[0], arr(a.addressRegion)[0], a.addressCountry && typeof a.addressCountry === "object" ? a.addressCountry.name : a.addressCountry]
        .filter((x) => x && x !== "-")
        .filter((x, i, all) => all.indexOf(x) === i)
        .join(", "))
      .filter(Boolean);
    const remote = /TELECOMMUTE/i.test(String(jp.jobLocationType || "")) ? ["Remote"] : [];
    return [...new Set([...names, ...remote])].join(" / ") || null;
  }
  function ldSalary(jp) {
    const b = jp.baseSalary;
    if (!b || typeof b !== "object") return null;
    const v = b.value && typeof b.value === "object" ? b.value : { value: b.value };
    const amount = v.minValue && v.maxValue ? `${v.minValue}–${v.maxValue}` : v.value;
    if (!amount || /not disclosed/i.test(String(amount))) return null;
    return oneLine(`${b.currency || ""} ${amount} ${v.unitText || ""}`);
  }

  // ---------- Naukri ----------

  const naukri = {
    cards(doc, loc) {
      const N = S.naukri;
      return qa(doc, N.card).flatMap((card) => {
        const id = card.getAttribute(N.cardId);
        const a = q(card, N.cardTitle);
        const title = oneLine(a?.getAttribute("title") || a?.textContent);
        const company = oneLine(q(card, N.cardCompany)?.getAttribute("title") || q(card, N.cardCompany)?.textContent);
        if (!id || !title || !company) return [];
        return [{
          site: "naukri", key: `nk:${id}`, title, company, partial: true,
          location: lineOf(card, N.cardLocation) || null,
          experience: lineOf(card, N.cardExperience) || null,
          salary: lineOf(card, N.cardSalary) || null,
          skills: qa(card, N.cardSkills).map((li) => oneLine(li.textContent)).filter(Boolean),
          postedText: lineOf(card, N.cardPosted) || null, postedAt: null,
          url: abs(a?.getAttribute("href"), loc.href), applyUrl: null,
          description: textOf(q(card, N.cardSnippet)),
        }];
      });
    },
    detail(doc, loc) {
      const N = S.naukri;
      const jp = jobPostings(doc)[0];
      const idFromUrl = (N.jobIdFromUrl.exec(loc.pathname) || [])[1];
      const id = String((jp && jp.identifier && jp.identifier.value) || idFromUrl || "");
      const title = oneLine((jp && jp.title) || lineOf(doc, N.pageTitle));
      const company = oneLine((jp && jp.hiringOrganization && jp.hiringOrganization.name) || lineOf(doc, N.pageCompany));
      const description = (jp && htmlText(jp.description)) || textOf(q(doc, N.pageDescription));
      if (!id || !title || !company || !description) return [];
      return [{
        site: "naukri", key: `nk:${id}`, title, company, partial: false,
        location: (jp && ldLocation(jp)) || lineOf(doc, N.pageLocation) || null,
        experience: lineOf(doc, N.pageExperience) || null,
        salary: [lineOf(doc, N.pageSalary), jp && ldSalary(jp)].find((s) => s && !/not disclosed/i.test(s)) || null,
        skills: jp && Array.isArray(jp.skills) ? jp.skills.map(oneLine).filter(Boolean) : qa(doc, N.pageSkills).map((e) => oneLine(e.textContent)).filter(Boolean),
        postedText: null, postedAt: (jp && jp.datePosted) || null,
        url: noQuery(loc.href), applyUrl: null, description,
      }];
    },
  };

  // ---------- Indeed ----------

  const indeedUrl = (jk, loc) => `https://${S.hosts.indeed.test(loc.hostname) ? loc.hostname : "in.indeed.com"}/viewjob?jk=${encodeURIComponent(jk)}`;
  const indeed = {
    cards(doc, loc) {
      const I = S.indeed;
      const seen = new Set();
      return qa(doc, I.cardLink).flatMap((a) => {
        const jk = a.getAttribute(I.cardId);
        if (!jk || seen.has(jk)) return [];
        seen.add(jk);
        const card = a.closest(I.card) || a.parentElement;
        const title = oneLine(q(a, I.cardTitle)?.getAttribute("title") || q(a, I.cardTitle)?.textContent || a.textContent);
        const company = lineOf(card, I.cardCompany);
        if (!title || !company) return [];
        return [{
          site: "indeed", key: `in:${jk}`, title, company, partial: true,
          location: lineOf(card, I.cardLocation) || null, experience: null,
          salary: lineOf(card, I.cardSalary) || null, skills: [],
          postedText: lineOf(card, I.cardPosted) || null, postedAt: null,
          url: indeedUrl(jk, loc), applyUrl: null,
          description: textOf(q(card, I.cardSnippet)),
        }];
      });
    },
    detail(doc, loc) {
      const I = S.indeed;
      const params = new URLSearchParams(loc.search);
      const jk = I.jobKeyParams.map((p) => params.get(p)).find(Boolean) || q(doc, I.selectedCard)?.getAttribute(I.cardId);
      const title = lineOf(doc, I.pageTitle);
      const description = textOf(q(doc, I.pageDescription));
      if (!jk || !title || !description) return [];
      const meta = q(doc, I.pageMeta);
      const companyEl = q(doc, I.pageCompany);
      const company = oneLine((companyEl?.getAttribute("aria-label") || companyEl?.textContent || "").replace(/\s*\(opens in a new tab\)\s*$/i, ""));
      if (!company) return [];
      // The header lines are: company, "·", rating, location. The location is the last line that isn't one of the others.
      const lines = textOf(meta).split("\n").map(oneLine).filter((l) => l && l !== company && l !== "·" && !/^\d(\.\d)?$/.test(l) && !/out of 5/i.test(l));
      const summary = textOf(q(doc, I.pageSummary)).split("\n").map(oneLine).filter((l) => l && !/^job details$/i.test(l) && !/not provided/i.test(l));
      return [{
        site: "indeed", key: `in:${jk}`, title, company, partial: false,
        location: lines[lines.length - 1] || null, experience: null,
        salary: summary.find((l) => /₹|\$|€|per (month|year|annum|hour)|lpa/i.test(l)) || null,
        skills: [], postedText: null, postedAt: null, url: indeedUrl(jk, loc), applyUrl: null,
        description: summary.length ? `${summary.join("\n")}\n\n${description}` : description,
      }];
    },
  };

  // ---------- Wellfound ----------

  const wellfound = {
    cards(doc, loc) {
      const W = S.wellfound;
      const seen = new Set();
      return qa(doc, W.jobLink).flatMap((a) => {
        const id = (W.jobIdFromHref.exec(a.getAttribute("href") || "") || [])[1];
        const title = oneLine(a.textContent);
        if (!id || !title || seen.has(id)) return [];
        seen.add(id);
        // The job's row: climb while the parent still holds only this one job link.
        let row = a;
        for (let i = 0; i < 6 && row.parentElement && qa(row.parentElement, W.jobLink).filter((x) => W.jobIdFromHref.test(x.getAttribute("href") || "")).length === 1; i++) row = row.parentElement;
        // The company: the closest block above the row that has a startup header.
        let block = row.parentElement;
        while (block && !q(block, W.companyBlockHeader)) block = block.parentElement;
        const company = block ? lineOf(q(block, W.companyBlockHeader), W.companyName) : "";
        if (!company) return [];
        const bits = [...new Set(qa(row, W.rowDetail).map((s) => oneLine(s.textContent)).filter(Boolean))];
        const isSalary = (b) => /₹|\$|€|£|equity/i.test(b);
        const isPosted = (b) => /\bago$|^today$|^yesterday$|^just now$/i.test(b);
        const isExp = (b) => /\bexp\b|\byears?\b/i.test(b);
        // "In office • Noida", or just "Noida" / "Delhi+1" (+N = more locations)
        const where = bits.find((b) => /•/.test(b) && !isSalary(b)) || bits.find((b) => !isSalary(b) && !isPosted(b) && !isExp(b) && !/^\+\d+$/.test(b) && !/^(full|part)[- ]time$|^contract$|^internship$/i.test(b));
        return [{
          site: "wellfound", key: `wf:${id}`, title, company, partial: true,
          location: where ? oneLine(where.split("•").pop()).replace(/\s*\+\d+$/, "") : null,
          experience: bits.find(isExp) || null,
          salary: bits.find(isSalary) || null,
          skills: [], postedText: bits.find(isPosted) || null, postedAt: null,
          url: abs(a.getAttribute("href"), loc.href), applyUrl: null,
          description: [where && /•/.test(where) ? `Work: ${oneLine(where.split("•")[0])}` : null, ...bits.filter((b) => b !== where)].filter(Boolean).join("\n"),
        }];
      });
    },
    detail(doc, loc) {
      const W = S.wellfound;
      const jp = jobPostings(doc)[0];
      if (!jp) return [];
      const id = String((jp.identifier && jp.identifier.value) || (W.jobIdFromHref.exec(loc.pathname) || [])[1] || "");
      const title = oneLine(jp.title);
      const company = oneLine(jp.hiringOrganization && jp.hiringOrganization.name);
      const description = htmlText(jp.description);
      if (!id || !title || !company || !description) return [];
      return [{
        site: "wellfound", key: `wf:${id}`, title, company, partial: false,
        location: ldLocation(jp), experience: null, salary: ldSalary(jp), skills: [],
        postedText: null, postedAt: jp.datePosted || null,
        url: noQuery(loc.href), applyUrl: null,
        description: jp.employmentType ? `Type: ${arr(jp.employmentType).join(", ")}\n\n${description}` : description,
      }];
    },
  };

  // ---------- Instahyre ----------

  const ihKey = (company, title, location) => `ih:${fnv(`${norm(company)}|${norm(title)}|${norm((location || "").split(/[,/]/)[0])}`)}`;
  const IH_URL = "https://www.instahyre.com/candidate/opportunities/";
  const instahyre = {
    cards(doc) {
      const H = S.instahyre;
      return qa(doc, H.card).flatMap((card) => {
        const heading = lineOf(card, H.cardHeading);
        const cut = heading.indexOf(" - ");
        if (cut < 1) return [];
        const company = heading.slice(0, cut).trim();
        const title = heading.slice(cut + 3).trim();
        const location = lineOf(card, H.cardLocation) || null;
        if (!company || !title) return [];
        const skills = qa(card, H.cardSkills).map((li) => oneLine(li.textContent)).filter(Boolean);
        return [{
          site: "instahyre", key: ihKey(company, title, location), title, company, partial: true, location,
          experience: null, salary: null, skills, postedText: null, postedAt: null, url: IH_URL, applyUrl: null,
          description: lineOf(card, H.cardNote),
        }];
      });
    },
    detail(doc) {
      const H = S.instahyre;
      return qa(doc, H.modal).flatMap((m) => {
        const title = lineOf(m, H.modalTitle);
        const company = lineOf(m, H.modalCompany);
        const location = lineOf(m, H.modalLocation) || null;
        const description = textOf(q(m, H.modalDescription)).replace(/^Job Description\n+/i, "");
        if (!title || !company || !description) return [];
        return [{
          site: "instahyre", key: ihKey(company, title, location), title, company, partial: false, location,
          experience: lineOf(m, H.modalExperience) || null, salary: null,
          skills: qa(m, H.modalSkills).map((li) => oneLine(li.textContent)).filter(Boolean),
          postedText: null, postedAt: null, url: IH_URL, applyUrl: null, description,
        }];
      });
    },
  };

  // ---------- TokyoDev (040) ----------

  const tdKey = (company, job) => `td:${fnv(`${company.toLowerCase()}/${job.toLowerCase()}`)}`;
  const titleCase = (slug) => slug.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  /** { company, job, url } from a job link on tokyodev.com, else null. */
  function tdPath(href, base) {
    const url = abs(href, base);
    if (!url) return null;
    const u = new URL(url);
    if (!S.hosts.tokyodev.test(u.hostname)) return null;
    const m = S.tokyodev.jobPath.exec(u.pathname);
    return m ? { company: m[1], job: m[2], url: `${u.origin}${u.pathname.replace(/\/$/, "")}` } : null;
  }
  /** The text of a company link that points to /companies/<slug>. */
  function tdCompanyName(root, slug) {
    const a = qa(root, S.tokyodev.companyLink).find((x) => new RegExp(`/companies/${slug}/?$`, "i").test(x.getAttribute("href") || ""));
    return a ? oneLine(a.textContent) : "";
  }
  const tokyodev = {
    cards(doc, loc) {
      const T = S.tokyodev;
      if (tdPath(loc.href, loc.href)) return []; // on a job page the links are "other jobs", not a list you searched
      const seen = new Set();
      return qa(doc, T.jobLink).flatMap((a) => {
        const p = tdPath(a.getAttribute("href"), loc.href);
        const title = oneLine(a.textContent);
        if (!p || !title || title.length > 150 || seen.has(p.url)) return [];
        seen.add(p.url);
        // The job's card: climb while the parent still holds only this one job.
        let card = a;
        for (let i = 0; i < 6 && card.parentElement && new Set(qa(card.parentElement, T.jobLink).map((x) => (tdPath(x.getAttribute("href"), loc.href) || {}).url)).size === 1; i++) card = card.parentElement;
        let block = card;
        let company = "";
        for (let i = 0; i < 4 && block && !company; i++, block = block.parentElement) company = tdCompanyName(block, p.company);
        const rest = textOf(card).split("\n").map(oneLine).filter((l) => l && l !== title && l !== company);
        return [{
          site: "tokyodev", key: tdKey(p.company, p.job), title, company: company || titleCase(p.company), partial: true,
          location: null, experience: null, salary: rest.find((l) => /¥|円|jpy|\bm\b.*year/i.test(l)) || null,
          skills: [], postedText: null, postedAt: null, url: p.url, applyUrl: null, description: rest.join("\n"),
        }];
      });
    },
    detail(doc, loc) {
      const T = S.tokyodev;
      const p = tdPath(loc.href, loc.href);
      if (!p) return [];
      const jp = jobPostings(doc)[0];
      const title = oneLine(jp && jp.title) || lineOf(doc, T.pageTitle);
      const company = oneLine(jp && jp.hiringOrganization && jp.hiringOrganization.name) || tdCompanyName(doc, p.company) || lineOf(doc, T.pageCompany) || titleCase(p.company);
      const description = (jp && htmlText(jp.description)) || textOf(q(doc, T.pageDescription));
      if (!title || !company || !description) return [];
      const facts = jp && jp.employmentType ? [`Type: ${arr(jp.employmentType).join(", ")}`] : [];
      return [{
        site: "tokyodev", key: tdKey(p.company, p.job), title, company, partial: false,
        location: (jp && ldLocation(jp)) || null, experience: null, salary: (jp && ldSalary(jp)) || null, skills: [],
        postedText: null, postedAt: (jp && jp.datePosted) || null, url: p.url, applyUrl: null,
        description: facts.length ? `${facts.join("\n")}\n\n${description}` : description,
      }];
    },
  };

  const SITES = { naukri, indeed, wellfound, instahyre, tokyodev };

  /** Every job on the page: the full job (page or open panel) wins over its own search card. */
  function parse(doc = globalThis.document, loc = globalThis.location) {
    const site = siteOf(loc);
    if (!site) return { site: null, jobs: [] };
    const p = SITES[site];
    const byKey = new Map();
    for (const j of [...p.cards(doc, loc), ...p.detail(doc, loc)]) {
      const prev = byKey.get(j.key);
      if (!prev || j.description.length > prev.description.length) byKey.set(j.key, prev ? { ...prev, ...j, skills: j.skills.length ? j.skills : prev.skills } : j);
    }
    return { site, jobs: [...byKey.values()] };
  }

  globalThis.HL_JOBS = { parse, siteOf, jobPostings, textOf, fnv };
})();
