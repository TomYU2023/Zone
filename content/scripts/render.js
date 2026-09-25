/* Bounded DOM observation in Zotero's normal browser; no website clicks. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./core.js"));
  else root.ZoneRender = factory(root.ZoneCore);
})(globalThis, function (C) {
  "use strict";
  async function render(platform, url, job, { timeout = 12000, source = "manual", pollInterval = 250, waitForAccess = false } = {}) {
    job.check();
    const browser = platform.createBrowser();
    const limit = Math.min(12000, Math.max(1, timeout));
    const deadline = Date.now() + limit;
    let timer, stopped = false, destroyed = false, latest, latestError, rejectStop;
    const previousCancel = job.cancelRequest;
    const destroy = () => { if (!destroyed) { destroyed = true; browser.destroy(); } };
    const stop = new Promise((resolve, reject) => {
      rejectStop = reject;
      timer = setTimeout(() => {
        stopped = true; destroy();
        if (latest) resolve(latest);
        else if (latestError) reject(latestError);
        else reject(new C.FetchError("timeout", "等待网页加载超时"));
      }, limit);
    });
    const cancel = () => { stopped = true; destroy(); rejectStop(new C.FetchError("cancelled", "已取消")); };
    job.cancelRequest = cancel;
    const work = async () => {
      if (!await browser.load(url)) throw new C.FetchError("network", "Zotero 网页加载未成功");
      while (!stopped) {
        job.check();
        try {
          latest = await platform.snapshot(browser, Math.max(1, deadline - Date.now()));
          latestError = undefined;
          job.check();
          if (stopped) break;
          const issue = C.pageProblem(latest.doc, latest.url);
          if (issue) {
            if (!(waitForAccess && issue === "access")) return latest;
          } else if (latest.directPDFURL || C.pdfLinks(latest.doc, latest.url, source).length) return latest;
        } catch (error) {
          job.check();
          if (stopped) break;
          if (waitForAccess && error.code === "access") { latest = undefined; latestError = error; }
          else if (!["page_loading", "page_changed"].includes(error.code)) throw error;
        }
        await new Promise(resolve => setTimeout(resolve, pollInterval));
      }
      // After a stop, only the stop promise may decide the result.
      return await stop;
    };
    try { return await Promise.race([work(), stop]); }
    finally {
      stopped = true; clearTimeout(timer); destroy();
      if (job.cancelRequest === cancel) job.cancelRequest = previousCancel;
    }
  }
  return { render };
});
