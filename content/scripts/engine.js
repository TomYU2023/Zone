(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./core.js"));
  else root.ZoneEngine = factory(root.ZoneCore);
})(globalThis, function (C) {
  "use strict";
  class Engine {
    constructor(env) { this.env = env; this.cooldowns = new Map(); }
    async process(item, job) {
      const env = this.env;
      const settings = env.settings();
      const meta = env.metadata(item);
      const attempts = [];
      const manual = [];
      const tried = new Set();
      const doi = C.itemDOI(meta);
      const check = async () => {
        job.check();
        if (!env.canEdit(item)) throw new C.FetchError("read_only", "条目或附件库不可写");
        const state = await env.attachmentState(item);
        job.check();
        return state;
      };
      const existing = await check();
      if (existing) return { status: existing, attempts, manual };
      let currentSource = "";
      const record = (source, url, error, { phase = "page", pageURL, responseInfo, pageInfo } = {}) => {
        const code = C.classify(error, job.cancelled);
        if (code === "cancelled") throw new C.FetchError("cancelled", "已取消");
        attempts.push({ source, url: C.httpURL(error.url) || url, requestedURL: url, pageURL, phase: code === "import_failed" ? "import" : phase,
          status: code, message: error.message || code, httpStatus: error.status,
          responseInfo: error.responseInfo || responseInfo, pageInfo: error.pageInfo || pageInfo,
          fileCheck: error.fileCheck, errorName: String(error.name || "Error").replace(/[^\w.-]/g, "").slice(0, 80) });
        if (["access", "mismatch", "no_pdf_link"].includes(code)) manual.push({ source, url: pageURL || url });
        if (url && (code === "rate_limited" || code === "timeout" || code === "network")) {
          this.cooldowns.set(new URL(url).host, Date.now() + (code === "rate_limited" ? C.retryDelay(error.retryAfter) : 60000));
        }
      };
      const load = async (url, referrer, policy, context = "request") => {
        job.check();
        url = C.httpURL(url);
        if (!url) throw new C.FetchError("invalid_url", "下载链接无效");
        if ((this.cooldowns.get(new URL(url).host) || 0) > Date.now()) throw new C.FetchError("cooldown", "该站点暂时冷却，稍后可重试");
        const key = context + "\n" + url + "\n" + (referrer || "");
        if (tried.has(key)) throw new C.FetchError("already_tried", "本次已在相同页面上下文中尝试该地址");
        tried.add(key);
        env.progress(item, currentSource, url);
        return env.load(url, job, { referrer, policy, timeout: settings.timeout * 1000 });
      };
      const commit = async (resource, source, match) => {
        try {
          const now = await check();
          if (now) return { status: now, attempts, manual };
          // Once the native attachment commit starts it is allowed to finish.
          // Reporting success here is correct even when cancellation arrives during commit.
          const attachment = await env.importPDF(resource, item, job);
          if (attachment?.zoneSkip) return { status: attachment.zoneSkip, attempts, manual };
          if (!attachment || !attachment.id) throw new C.FetchError("import_failed", "Zotero 未返回已保存的附件");
          return { status: "downloaded", attachmentID: attachment.id, source, url: resource.url, match, attempts, manual };
        } finally { await resource.dispose(); }
      };
      const fromURL = async (url, source, { explicit = true, referrer, match = "source_link", loadedResource, context = "request" } = {}) => {
        currentSource = source;
        let phase = context === "source_browser" ? "browser" : loadedResource?.rendered ? "render" : "page", pageURL, responseInfo, pageInfo;
        try {
          let resource = loadedResource || await load(url, referrer);
          pageURL = resource.url;
          responseInfo = resource.responseInfo;
          if (resource.pdf) {
            if (!explicit) { await resource.dispose(); throw new C.FetchError("mismatch", "搜索结果直接返回 PDF，缺少条目匹配信息"); }
            return await commit(resource, source, match);
          }
          job.check();
          let pageMeta;
          const inspect = () => {
            pageURL = resource.url; responseInfo = resource.responseInfo;
            const links = C.pdfLinks(resource.doc, resource.url, source);
            if (resource.directPDFURL && !links.includes(resource.directPDFURL)) links.unshift(resource.directPDFURL);
            pageInfo = C.pageInfo(resource.doc, links.length, resource.rendered === true);
            const issue = C.pageProblem(resource.doc, resource.url);
            if (issue) throw new C.FetchError(issue, issue === "access" ? "需要在浏览器完成登录或验证" : "页面未提供全文");
            pageMeta = C.metadataFromDocument(resource.doc);
            if (!C.matchesPaper(meta, pageMeta, explicit)) throw new C.FetchError("mismatch", "页面信息与条目不匹配或不足以确认");
            return links;
          };
          phase = context === "source_browser" ? "browser" : resource.rendered ? "render" : "parse";
          let links = inspect();
          if (!links.length && !resource.rendered && ["scihub", "manual"].includes(source) && env.renderPage) {
            phase = "render"; pageInfo = undefined; responseInfo = undefined;
            const originalPolicy = resource.policy;
            resource = await env.renderPage(resource.url, job, { timeout: settings.timeout * 1000, source });
            resource.policy ||= originalPolicy;
            links = inspect();
          }
          if (!links.length && ["builtin", "oa"].includes(source)) {
            const translated = await env.translate(resource.doc, job);
            if (translated?.url && C.httpURL(translated.url)) links.push(translated.url);
          }
          for (const link of links) {
            try {
              const pdf = await load(link, resource.downloadReferrer || resource.url, resource.policy, context);
              if (!pdf.pdf) throw new C.FetchError(C.pageProblem(pdf.doc, pdf.url) || "invalid_pdf", "下载链接返回网页，未保存为附件",
                { url: pdf.url, responseInfo: pdf.responseInfo, pageInfo: C.pageInfo(pdf.doc, C.pdfLinks(pdf.doc, pdf.url, source).length) });
              return await commit(pdf, source, pageMeta.doi ? "doi" : !explicit ? "title_author_year" : match);
            } catch (error) { record(source, link, error, { phase: "pdf", pageURL: resource.url }); }
          }
          if (!links.length) throw new C.FetchError("no_pdf_link", "页面已加载，但未识别到可下载的 PDF 链接");
        } catch (error) { record(source, url, error, { phase, pageURL, responseInfo, pageInfo }); }
        return null;
      };
      if (meta.manualURL) {
        const result = await fromURL(meta.manualURL, "manual", { loadedResource: meta.manualResource });
        if (result) return result;
      }
      if (settings.builtin) {
        if (doi) {
          currentSource = "oa";
          let locations = [];
          try { locations = await env.openAccess(doi, job, settings.timeout * 1000); }
          catch (error) { record("oa", env.oaURL, error, { phase: "lookup" }); }
          for (const location of locations.slice(0, 5)) {
            for (const url of new Set([location.url, location.pageURL].filter(Boolean))) {
              const result = await fromURL(url, "oa", { match: "doi_resolver" });
              if (result) return result;
            }
          }
        }
        const builtin = [meta.url, ...(doi ? ["https://doi.org/" + doi] : [])];
        for (const url of builtin.filter(x => C.httpURL(x) && !C.researchGateURL(x))) {
          const result = await fromURL(url, "builtin");
          if (result) return result;
        }
      }
      if (settings.scihub && doi) {
        for (const mirror of settings.mirrors) {
          const result = await fromURL(C.mirrorURL(mirror, doi), "scihub", { match: "doi_query" });
          if (result) return result;
        }
        // The same visible source window as the results button, once per item.
        // Continue this job with its loaded DOM; starting another queue would deadlock.
        const candidate = attempts.find(x => x.source === "scihub"
          && ["access", "no_pdf_link", "invalid_pdf"].includes(x.status)
          && (this.cooldowns.get(new URL(x.pageURL || x.requestedURL).host) || 0) <= Date.now());
        if (candidate && env.browseSource) {
          const url = candidate.pageURL || candidate.requestedURL;
          let session, result;
          currentSource = "scihub";
          try {
            job.check();
            session = await env.browseSource(item, url, job, { timeout: settings.timeout * 1000, source: "scihub" });
            result = await fromURL(url, "scihub", { loadedResource: session.resource, context: "source_browser", match: "doi_query" });
            if (result) return { ...result, browserFallback: { url, status: result.status } };
          } catch (error) { record("scihub", url, error, { phase: "browser" }); }
          finally { session?.finish(result); }
        }
      }
      if (settings.researchgate) {
        const explicitURLs = [meta.url, ...(meta.linkURLs || [])].filter(C.researchGateURL);
        for (const url of new Set(explicitURLs)) {
          const result = await fromURL(url, "researchgate");
          if (result) return result;
        }
        if (doi || meta.title) {
          const searchURL = C.researchGateSearch(meta);
          manual.push({ source: "researchgate", url: searchURL });
          currentSource = "researchgate";
          try {
            const search = await load(searchURL);
            if (search.pdf) { await search.dispose(); throw new C.FetchError("mismatch", "搜索页返回了意外文件"); }
            const issue = C.pageProblem(search.doc, search.url);
            if (issue) throw new C.FetchError(issue, "ResearchGate 需要在浏览器中处理");
            // An exact DOI search can redirect straight to the publication page.
            // Reuse the loaded page and apply the same metadata checks as any candidate.
            if (C.researchGateURL(search.url) && /^\/publication\/\d+(?:_|\/|$)/.test(new URL(search.url).pathname)) {
              const result = await fromURL(search.url, "researchgate", { explicit: false, loadedResource: search });
              if (result) return result;
            }
            const candidates = C.researchGateResults(search.doc, search.url);
            candidates.sort((a, b) => Number(C.normalizeTitle(b.title) === C.normalizeTitle(meta.title)) - Number(C.normalizeTitle(a.title) === C.normalizeTitle(meta.title)));
            for (const candidate of candidates.slice(0, 3)) {
              const result = await fromURL(candidate.url, "researchgate", { explicit: false });
              if (result) return result;
            }
            if (!candidates.length) throw new C.FetchError("not_found", "ResearchGate 未返回可确认的论文页面");
          } catch (error) { record("researchgate", searchURL, error, { phase: "search" }); }
        }
      }
      job.check();
      const status = C.failureStatus(attempts, !doi && !meta.url && !meta.title ? "missing_metadata" : "not_found");
      return { status, attempts, manual: [...new Map(manual.map(x => [x.url, x])).values()] };
    }
  }
  return { Engine };
});
