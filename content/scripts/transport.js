/* Credential-aware streaming transport. No browser cookie copying or global HTTP patch. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./core.js"));
  else root.ZoneTransport = factory(root.ZoneCore);
})(globalThis, function (C) {
  "use strict";
  const policies = new Set(["no-referrer", "no-referrer-when-downgrade", "origin", "origin-when-cross-origin",
    "same-origin", "strict-origin", "strict-origin-when-cross-origin", "unsafe-url"]);
  function referrerPolicy(value) {
    return String(value || "").split(/[,\s]+/).filter(x => policies.has(x)).pop() || "";
  }
  async function download(platform, url, file, job, { referrer, policy, timeout = 20000, maxBytes = 100 * 1024 * 1024 } = {}) {
    job.check();
    const controller = new platform.AbortController();
    let timer, reason, reader, response, complete = false;
    const abort = error => { reason ||= error; controller.abort(); };
    const cancel = () => abort(new C.FetchError("cancelled", "已取消"));
    const arm = () => {
      clearTimeout(timer);
      if (timeout) timer = setTimeout(() => abort(new C.FetchError("timeout", "连接或文件传输超时")), timeout);
    };
    job.cancelRequest = cancel;
    const from = C.httpURL(referrer);
    try {
      arm();
      // Referer is a forbidden fetch header. Use the referrer option instead.
      // Zotero's privileged fetch defaults do not preserve website cookies.
      response = await platform.fetch(url, {
        signal: controller.signal, credentials: "include", cache: "no-store",
        referrer: from || "", referrerPolicy: from ? referrerPolicy(policy) || "no-referrer-when-downgrade" : "no-referrer"
      });
      job.check();
      if (response.status < 200 || response.status >= 300) return response;
      const length = Number(response.headers.get("Content-Length")) || 0;
      if (length > maxBytes) throw new C.FetchError("too_large", "文件超过 100 MB");
      if (!response.body) throw new C.FetchError("invalid_pdf", "服务器返回了空内容");
      reader = response.body.getReader();
      await platform.io.write(file, new Uint8Array());
      let bytes = 0;
      while (true) {
        arm();
        const { done, value } = await reader.read();
        job.check();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > maxBytes) throw new C.FetchError("too_large", "文件超过 100 MB");
        await platform.io.write(file, value, { mode: "append" });
      }
      complete = true;
      return response;
    } catch (error) {
      job.check();
      throw reason || error;
    } finally {
      clearTimeout(timer);
      if (job.cancelRequest === cancel) job.cancelRequest = null;
      if (!complete) {
        if (reader) await reader.cancel().catch(() => {});
        else await response?.body?.cancel().catch(() => {});
        await platform.io.remove(file, { ignoreAbsent: true });
      }
      reader?.releaseLock();
    }
  }
  return { download, referrerPolicy };
});
