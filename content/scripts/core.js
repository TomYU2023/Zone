/* Zone: pure parsing and queue logic, shared by Zotero and Node tests. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZoneCore = api;
})(globalThis, function () {
  "use strict";

  class FetchError extends Error {
    constructor(code, message, details = {}) {
      super(message);
      this.name = "ZoneFetchError";
      this.code = code;
      Object.assign(this, details);
    }
  }

  function httpURL(value, base) {
    try {
      const url = new URL(value, base);
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
      url.hash = "";
      return url.href;
    } catch { return null; }
  }

  function normalizeDOI(value) {
    let text = String(value || "").trim();
    // Decode only URLs. Percent signs can be part of a literal DOI suffix.
    if (/^https?:\/\//i.test(text)) {
      try { text = decodeURIComponent(text); } catch { /* Leave malformed escapes intact. */ }
    }
    const match = text.match(/\b10\.\d{4,9}\/[^\s"?#]+/i);
    if (!match) return "";
    let doi = match[0].replace(/[.,;]+$/, "");
    for (const [open, close] of [["(", ")"], ["[", "]"], ["<", ">"]]) {
      while (doi.endsWith(close) && doi.split(close).length > doi.split(open).length) doi = doi.slice(0, -1);
    }
    return doi;
  }

  function itemDOI(meta) {
    return normalizeDOI(meta.doi)
      || normalizeDOI(String(meta.extra || "").match(/^\s*DOI:\s*(.+)$/im)?.[1])
      || (/^https?:\/\/(?:dx\.)?doi\.org\//i.test(meta.url || "") ? normalizeDOI(meta.url) : "");
  }

  function parseMirrors(value) {
    const values = String(value || "").split(/\r?\n|[,，；、]|;(?=\s*https?:\/\/)|\s+(?=https?:\/\/)/).map(x => x.trim()).filter(Boolean);
    const urls = [];
    for (let value of values) {
      if (!value.includes("{doi}")) value = value.replace(/\/+$/, "") + "/{doi}";
      const probe = httpURL(value.replaceAll("{doi}", "ZONE_DOI"));
      if (!probe || (value.match(/\{doi\}/g) || []).length !== 1
          || new URL(probe).host.toLowerCase().includes("zone_doi") || value.includes("#")
          || /\{(?!doi\})/.test(value)) {
        throw new FetchError("config", "镜像地址无效：" + value);
      }
      if (!urls.includes(value)) urls.push(value);
    }
    if (urls.length > 12) throw new FetchError("config", "镜像最多 12 个，请优先保留可访问的地址。");
    return urls;
  }

  function mirrorURL(template, doi) {
    const marker = template.indexOf("{doi}");
    const query = template.indexOf("?");
    let encoded = encodeURIComponent(doi);
    if (query < 0 || marker < query) encoded = encoded.replace(/%2F/gi, "/");
    const value = httpURL(template.replace("{doi}", encoded));
    if (!value) throw new FetchError("config", "镜像地址无效");
    return value;
  }

  function normalizeTitle(text) {
    return String(text || "").replace(/<\/?(?:i|b|sub|sup)>/g, "")
      .normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "")
      .replace(/[^\p{L}\p{N}]/gu, "");
  }

  function metadataFromDocument(doc) {
    const read = (keys) => {
      const results = [];
      for (const node of doc.querySelectorAll("meta[name], meta[property]")) {
        const key = (node.getAttribute("name") || node.getAttribute("property") || "").toLowerCase();
        if (keys.includes(key) && node.getAttribute("content")) results.push(node.getAttribute("content"));
      }
      return results;
    };
    return {
      doi: normalizeDOI(read(["citation_doi", "dc.identifier", "dc.identifier.doi", "prism.doi"]).find(x => normalizeDOI(x))),
      title: read(["citation_title", "dc.title", "og:title"])[0] || doc.querySelector("h1")?.textContent || "",
      authors: read(["citation_author", "dc.creator"]),
      year: (read(["citation_publication_date", "citation_date", "dc.date", "prism.publicationdate"])[0] || "").match(/\b(?:19|20)\d{2}\b/)?.[0] || ""
    };
  }

  function matchesPaper(target, candidate, explicit = false) {
    const doi = itemDOI(target);
    if (doi && candidate.doi) return doi.toLowerCase() === candidate.doi.toLowerCase();
    if (explicit) return true;
    const title = normalizeTitle(target.title);
    if (title.length < 16 || title !== normalizeTitle(candidate.title)) return false;
    const surname = normalizeTitle(target.firstAuthor);
    return !!(surname && target.year && target.year === candidate.year
      && candidate.authors.some(author => {
        const words = String(author).normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "")
          .match(/[\p{L}\p{N}]+/gu) || [];
        // Match complete name parts: Li must not match Oliver, or Smith match Smithson.
        for (let start = 0; start < words.length; start++) {
          for (let end = start + 1; end <= Math.min(words.length, start + 4); end++) {
            if (words.slice(start, end).join("") === surname) return true;
          }
        }
        return false;
      }));
  }

  function navigationURL(handler) {
    const text = String(handler || "").trim();
    const start = text.match(/^(?:(?:window|document)\.)?location(?:\.href)?\s*=\s*|^(?:(?:window|document)\.)?location\.(?:assign|replace)\(\s*|^window\.open\(\s*/);
    if (!start) return null;
    const rest = text.slice(start[0].length);
    const literal = rest.match(/^("(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*')/);
    if (!literal) return null;
    const end = rest.slice(literal[0].length).trim();
    const assignment = start[0].includes("=");
    if (assignment ? !/^(?:;\s*)?(?:return\s+false\s*;?)?$/.test(end)
      : !/^(?:,\s*(?:"_(?:blank|self)"|'_(?:blank|self)')\s*)?\)\s*;?\s*(?:return\s+false\s*;?)?$/.test(end)) return null;
    // Read only a literal URL. Never execute onclick code or evaluate expressions.
    const value = literal[0].slice(1, -1);
    let decoded = "";
    for (let i = 0; i < value.length; i++) {
      if (value[i] !== "\\") { decoded += value[i]; continue; }
      const escape = value[++i];
      if (["\\", "/", "'", '"'].includes(escape)) decoded += escape;
      else if (escape === "x" || escape === "u") {
        const length = escape === "x" ? 2 : 4;
        const hex = value.slice(i + 1, i + length + 1);
        if (hex.length !== length || !/^[0-9a-f]+$/i.test(hex)) return null;
        decoded += String.fromCharCode(parseInt(hex, 16)); i += length;
      } else return null;
    }
    return decoded;
  }

  function viewerPDFURL(raw, base) {
    const value = httpURL(raw, base);
    if (!value) return null;
    const url = new URL(value);
    if (!/\/(?:viewer|pdf[-_]?viewer)\.html?$/i.test(url.pathname)) return null;
    const file = url.searchParams.get("file");
    return file ? httpURL(file, value) : null;
  }

  function pdfLinks(doc, base, source) {
    const values = [];
    const pageURL = httpURL(base);
    const baseHref = doc.querySelector("base[href]")?.getAttribute("href");
    base = (baseHref && httpURL(baseHref, base)) || base;
    const add = (raw) => {
      if (!raw || /^(?:#|javascript:)/i.test(String(raw).trim())) return;
      const url = viewerPDFURL(raw, base) || httpURL(raw, base);
      if (url && url !== pageURL && !values.includes(url)) values.push(url);
    };
    const downloadLabel = node => /^(?:(?:download|save)(?:\s+(?:full[- ]text|pdf|file))?|pdf|下载(?:全文|PDF)?|保存(?:PDF)?|скачать|сохранить)$/i
      .test((node.textContent || node.getAttribute("value") || node.getAttribute("aria-label") || "").replace(/[⇣↓⬇⤓]/g, "").trim());
    for (const node of doc.querySelectorAll("meta[name], meta[property]")) {
      if ((node.getAttribute("name") || node.getAttribute("property") || "").toLowerCase() === "citation_pdf_url") add(node.getAttribute("content"));
    }
    for (const node of doc.querySelectorAll("#pdf, #article, #pdf iframe, #article iframe, embed[type='application/pdf'], object[type='application/pdf']")) {
      for (const attr of ["src", "data", "href", "data-src", "data-pdf-url", "data-pdf"]) add(node.getAttribute(attr));
    }
    for (const node of doc.querySelectorAll("iframe[src], iframe[data-src], embed[src], object[data], [data-pdf-url], [data-pdf]")) {
      const raw = node.getAttribute("data-pdf-url") || node.getAttribute("data-pdf") || node.getAttribute("src") || node.getAttribute("data") || node.getAttribute("data-src");
      if (/\.pdf(?:[?#]|$)/i.test(raw || "") || viewerPDFURL(raw, base)) add(raw);
    }
    for (const node of doc.querySelectorAll("object[type='application/pdf'] param[name='src'], object[type='application/pdf'] param[name='filename']")) add(node.getAttribute("value"));
    for (const node of doc.querySelectorAll("a[href], link[href]")) {
      const href = node.getAttribute("href");
      if (node.getAttribute("type") === "application/pdf" || node.getAttribute("download") !== null
          || /\.pdf(?:[?#]|$)/i.test(href)
          || downloadLabel(node)) add(href);
    }
    for (const node of doc.querySelectorAll("button[onclick], a[onclick], input[onclick], [data-pdf-url], [data-pdf]")) {
      const raw = node.getAttribute("data-pdf-url") || node.getAttribute("data-pdf") || navigationURL(node.getAttribute("onclick"));
      if (raw && (downloadLabel(node) || /\.pdf(?:[?#]|$)/i.test(raw) || viewerPDFURL(raw, base))) add(raw);
    }
    return values.slice(0, 6);
  }

  function researchGateURL(value) {
    const url = httpURL(value);
    if (!url) return false;
    const { hostname } = new URL(url);
    return hostname === "researchgate.net" || hostname.endsWith(".researchgate.net");
  }

  function researchGateSearch(meta) {
    return "https://www.researchgate.net/search/publication?q=" + encodeURIComponent(itemDOI(meta) || meta.title || "");
  }

  function researchGateResults(doc, base) {
    const results = [];
    for (const node of doc.querySelectorAll("a[href]")) {
      const url = httpURL(node.getAttribute("href"), base);
      if (!url || !researchGateURL(url) || !/\/publication\/\d+(?:_|$|\/)/.test(new URL(url).pathname)) continue;
      const id = url.match(/\/publication\/(\d+)/)[1];
      if (!results.some(x => x.id === id)) results.push({ id, url, title: node.textContent || "" });
    }
    return results;
  }

  function pageProblem(doc, url) {
    const title = doc.title || "";
    const text = (doc.body?.textContent || "").slice(0, 16000);
    if (/captcha|challenge|\/login(?:[/?]|$)|temporarily-unavailable/i.test(url)
        || /just a moment|access denied|verify (?:you|your)|security check|robot check|captcha/i.test(title)
        || doc.querySelector("form[action*='captcha'], iframe[src*='captcha'], input[type='password']")) {
      return "access";
    }
    // Wiley's ePDF link can lead to an access-options page with HTTP 200.
    // Its visible denial panel is not a PDF selector failure.
    const accessPanel = doc.querySelector("#accessDenialLayout");
    if (accessPanel && /get access to the full version|purchase instant access/i.test(accessPanel.textContent || "")) return "access";
    if (/please try to search again using doi|статья не найдена в базе/i.test(text)
        || /很遗憾[，,]?以下论文尚未收录在我的数据库中/.test(text.replace(/\s+/g, ""))) return "not_found";
    return null;
  }

  function validPDF(head, tail, size) {
    // Reject HTML with a misleading MIME type and obviously truncated downloads.
    // This is a file-signature check, not a full PDF parser or paper identity check.
    return size >= 100 && /%PDF-\d\.\d/.test(head.slice(0, 1024))
      && !/^\s*(?:<!doctype html|<html)/i.test(head) && /%%EOF[\s\0]*$/.test(tail);
  }

  function pageInfo(doc, detectedPDFLinks, rendered = false) {
    // Structural diagnostics only: no page text, scripts, form values or cookies.
    const count = selector => doc.querySelectorAll(selector).length;
    return { detectedPDFLinks, pdfContainers: count("#pdf, #article"),
      frames: count("iframe, embed, object"), links: count("a[href], link[href]"),
      forms: count("form"), scripts: count("script"), renderedDOM: rendered, scriptsExecuted: rendered ? undefined : false };
  }

  function failureStatus(attempts, fallback = "not_found") {
    const statuses = new Set(attempts.map(x => x.status).filter(x => !["already_tried", "cooldown"].includes(x)));
    for (const critical of ["import_failed", "read_only"]) if (statuses.has(critical)) return critical;
    if (statuses.size > 1) return "multiple_failures";
    return [...statuses][0] || (attempts.some(x => x.status === "cooldown") ? "cooldown" : fallback);
  }

  function retryDelay(value, now = Date.now()) {
    const seconds = /^\d+$/.test(String(value || "")) ? Number(value) * 1000 : Date.parse(value) - now;
    return Math.min(24 * 3600 * 1000, Math.max(60000, Number.isFinite(seconds) ? seconds : 60000));
  }

  function classify(error, cancelled = false) {
    if (cancelled || error?.code === "cancelled") return "cancelled";
    if (error?.code) return error.code;
    if (error?.status === 401 || error?.status === 403) return "access";
    if (error?.status === 429 || error?.status === 503) return "rate_limited";
    if (error?.status === 404 || error?.status === 410) return "not_found";
    if (/timeout/i.test(error?.name || "") || /timed? ?out|timeout/i.test(error?.message || "")) return "timeout";
    return "network";
  }

  class Job {
    constructor() { this.cancelled = false; this.cancelRequest = null; }
    check() { if (this.cancelled) throw new FetchError("cancelled", "已取消"); }
    cancel() { this.cancelled = true; this.cancelRequest?.(); }
  }

  class Queue {
    constructor(process, onChange = () => {}) {
      this.process = process;
      this.onChange = onChange;
      this.running = false;
      this.pending = [];
      this.seen = new Set();
      this.results = [];
    }
    add(items) {
      if (this.running && this.job.cancelled) return this.completion;
      if (!this.running) {
        this.job = new Job(); this.seen.clear(); this.results = []; this.pending = [];
      }
      for (const item of items) {
        if (item?.id && !this.seen.has(item.id)) { this.seen.add(item.id); this.pending.push(item); }
      }
      if (!this.running) {
        this.running = true;
        // Publish completion before process() can trigger another add().
        this.completion = Promise.resolve().then(() => this.drain());
      }
      this.onChange(this);
      return this.completion;
    }
    async drain() {
      try {
        while (this.pending.length) {
          const item = this.pending.shift();
          this.current = item;
          let result;
          if (this.job.cancelled) result = { status: "cancelled" };
          else {
            try { result = await this.process(item, this.job); }
            catch (error) { result = { status: classify(error, this.job.cancelled), message: error.message }; }
          }
          this.results.push({ itemID: item.id, title: item.getDisplayTitle?.() || "", ...result });
          this.onChange(this);
        }
      } finally {
        this.current = null; this.running = false; this.onChange(this);
      }
      return this.results;
    }
    cancel() { this.job?.cancel(); this.onChange(this); }
  }

  function selectedCollection(pane, libraryID) {
    if (!pane || ("collectionsView" in pane && !pane.collectionsView)) return null;
    const selected = typeof pane?.getSelectedCollections === "function"
      ? pane.getSelectedCollections() : [pane?.getSelectedCollection?.()];
    return selected?.find(collection => collection && !collection.deleted &&
      (libraryID == null || collection.libraryID === libraryID)) || null;
  }

  return { selectedCollection, FetchError, httpURL, normalizeDOI, itemDOI, parseMirrors, mirrorURL, normalizeTitle,
    metadataFromDocument, matchesPaper, navigationURL, viewerPDFURL, pdfLinks, researchGateURL, researchGateSearch,
    researchGateResults, pageProblem, pageInfo, validPDF, failureStatus, retryDelay, classify, Job, Queue };
});
