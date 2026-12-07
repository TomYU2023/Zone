/* global Zotero, Services, ChromeUtils, IOUtils, PathUtils, ZoneCore, ZoneEngine, ZoneSettings, ZoneHandoff, ZoneTransport, ZoneRender, ZoneUI, ZoneBibliometrics, ZoneResearchTools, ZoneMetadataTools, ZoneWorkflow */
"use strict";
var ZoneApp = class {
  constructor({ id, version, rootURI }) {
    this.id = id; this.version = version; this.rootURI = rootURI;
    this.alive = true; this.menuIDs = []; this.windows = new Set(); this.pendingAuto = new Map();
    this.manualURLs = new Map(); this.manualResources = new Map(); this.warnings = []; this.activity = "";
    this.settings = new ZoneSettings.Settings(Zotero.Prefs, message => this.warnings.push(message));
    this.C = ZoneCore;
    this.T = ZoneTransport;
    this.accessWindows = new Map(); this.pendingAccessJobs = new Set();
    this.importLocks = new Map();
    const { ZOTERO_CONFIG } = ChromeUtils.importESModule("resource://zotero/config.mjs");
    this.oaURL = ZOTERO_CONFIG.SERVICES_URL + "oa/search";
    this.engine = new ZoneEngine.Engine(this.environment());
    this.queue = new ZoneCore.Queue((item, job) => this.engine.process(item, job), () => this.changed());
    this.api = { fetchPDFs: items => this.fetch(items), cancel: () => this.cancel(), showResults: () => this.showResults() };
    this.hooks = { onPrefsEvent: (_type, { window }) => this.bindPreferences(window) };
  }

  async startup() {
    await Promise.all([Zotero.initializationPromise, Zotero.unlockPromise, Zotero.uiReadyPromise]);
    this.settings.migrate();
    this.paneID = await Zotero.PreferencePanes.register({ id: "zone-preferences", pluginID: this.id,
      label: "Zone", src: this.rootURI + "content/preferences.xhtml",
      image: this.rootURI + "content/icons/zone.svg" });
    try { await this.startMetrics(); } catch (error) { Zotero.logError(error); }
    this.research = new ZoneResearchTools.ResearchTools(this);
    this.referencePane = new ZoneReferencePane.ReferencePane(this);
    this.documentTranslation = new ZoneDocumentTranslation.DocumentTranslation(this);
    this.readerEnhancements = new ZoneReaderEnhancements.ReaderEnhancements(this);
    this.metadataTools = new ZoneMetadataTools.MetadataTools(this);
    this.workflow = new ZoneWorkflow.Workflow(this);
    this.libraryViews = new ZoneLibraryViews.LibraryViews(this);
    this.researchColumns = [];
    try {
      for (const column of this.research.columns()) {
        const key = await Zotero.ItemTreeManager.registerColumn(column);
        if (key) this.researchColumns.push(key);
      }
      this.research.start();
    } catch (error) { Zotero.logError(error); }
    this.workflow.start();
    this.readerEnhancements.start();
    for (const win of Zotero.getMainWindows()) {
      const views = win.ZoteroPane?.libraryViews;
      if (views) for (const view of views) this.libraryViews.attach(win, view);
      else this.libraryViews.attach(win);
    }
    try { this.referencePane.start(); } catch (error) { Zotero.logError(error); }
    this.registerMenus();
    this.observerID = Zotero.Notifier.registerObserver({ notify: (...args) => this.notify(...args) }, ["item", "collection"], "zone");
    Zotero.debug(`[Zone ${this.version}] ready on Zotero ${Zotero.version}`);
  }

  async shutdown() {
    this.alive = false;
    this.cancel();
    const automaticMetrics = this.metricsAuto?.pause();
    this.metricsController?.abort();
    await automaticMetrics;
    await this.metricsJob?.catch(() => {});
    await this.metricsWrite?.catch(() => {});
    this.research?.stop();
    this.workflow?.stop();
    this.readerEnhancements?.stop();
    this.referencePane?.stop();
    this.documentTranslation?.stop();
    this.libraryViews?.stop();
    for (const key of [...(this.metricColumns || []), ...(this.researchColumns || [])]) Zotero.ItemTreeManager.unregisterColumn(key);
    if (this.observerID) Zotero.Notifier.unregisterObserver(this.observerID);
    for (const id of this.menuIDs) Zotero.MenuManager.unregisterMenu(id);
    this.menuIDs = [];
    if (this.paneID) Zotero.PreferencePanes.unregister(this.paneID);
    for (const win of this.windows) { try { win.close(); } catch { /* Already closed. */ } }
    this.windows.clear();
    for (const win of this.accessWindows.values()) { try { win.close(); } catch { /* Already closed. */ } }
    this.accessWindows.clear();
    // Keep the sandbox alive until any attachment commit already in progress finishes.
    await this.queue.completion;
    await Promise.allSettled([...this.importLocks.values()]);
  }

  async startMetrics() {
    this.metricsPath = PathUtils.join(PathUtils.profileDir, "zone-bibliometrics.json");
    let data;
    try { data = await IOUtils.readJSON(this.metricsPath); }
    catch (error) { if (error.name !== "NotFoundError") Zotero.logError(error); }
    this.metrics = new ZoneBibliometrics.Metrics(data, async (url, signal) => {
      const win = Zotero.getMainWindow();
      const timeout = win.AbortSignal.timeout(12000);
      const response = await win.fetch(url.href, {
        credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store",
        signal: signal ? win.AbortSignal.any([signal, timeout]) : timeout,
      });
      // Pace each provider independently during multi-item refreshes.
      await new Promise(resolve => setTimeout(resolve, 350));
      if (response.status === 404 && url.hostname === "api.crossref.org") return null;
      if (!response.ok) {
        const retry = response.headers.get("Retry-After");
        const retryAfter = retry && (/^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now());
        throw Object.assign(new Error("指标服务请求失败"),
          { status:response.status, publicMessage:"HTTP " + response.status, retryAfter });
      }
      return response.json();
    });
    this.metricsAuto = new ZoneBibliometrics.AutoMetrics(this);
    this.metricColumns = [];
    for (const column of ZoneBibliometrics.columns(this.metrics, this.id, () => this.metricsAuto.schedule())) {
      const key = await Zotero.ItemTreeManager.registerColumn(column);
      if (!key) throw new Error("Zone 无法注册文献指标列：" + column.label);
      this.metricColumns.push(key);
    }
    this.metricsAuto.schedule();
  }

  saveMetrics() {
    const before = this.metricsWrite || Promise.resolve();
    this.metricsWrite = before.catch(() => {}).then(() => IOUtils.writeJSON(
      this.metricsPath, this.metrics.data, { tmpPath: this.metricsPath + ".tmp" }));
    return this.metricsWrite;
  }

  redrawItems(ids) {
    this.libraryViews?.updateCardMetrics();
    return Zotero.Notifier.trigger("refresh", "item", ids, {}, true);
  }

  async refreshVisibleMetrics(useSelection = false) {
    const pane = Zotero.getActiveZoteroPane();
    const collection = ZoneCore.selectedCollection(pane);
    const items = useSelection ? this.selectedItems() : (collection ? this.parentItems(await collection.getChildItems()) : []);
    return this.refreshMetrics(items);
  }

  async refreshMetrics(items) {
    items = this.parentItems(items).filter(item => !item.deleted);
    if (!items.length) throw new Error("请先选中文献或打开一个分类。");
    if (this.metricsJob) throw new Error("正在更新文献指标，请稍候。");
    const win = Zotero.getMainWindow();
    const controller = this.metricsController = new win.AbortController();
    const key = String(this.settings.get("easyScholarKey") || "").trim();
    const progress = new Zotero.ProgressWindow({ closeOnClick: false });
    progress.changeHeadline("Zone · 更新文献指标");
    const line = new progress.ItemProgress("journalArticle", "正在准备");
    progress.show();
    this.metricsJob = (async () => {
      await this.metricsAuto?.pause();
      const { journals, citations } = await this.metrics.update(items, key, controller.signal, ({ done, total }) => {
        line.setText(total ? `已完成 ${done} / ${total} 次查询` : "所选条目没有可查询的 DOI 或期刊名");
        line.setProgress(total ? Math.floor(done / total * 100) : 100);
      });
      if (!this.alive) return;
      let cacheNote = "";
      if (journals.updated || journals.missing || citations.updated || citations.missing) {
        try { await this.saveMetrics(); }
        catch { cacheNote = "\n本地缓存保存失败，本次结果仅保留到 Zotero 关闭。"; }
      }
      if (journals.updated || citations.updated) {
        const journalKey = item => ZoneBibliometrics.journalName(item).toLowerCase();
        const journalKeys = new Set(items.map(journalKey).filter(Boolean));
        // Journal results apply to every visible article from the same publication.
        const visible = Zotero.getActiveZoteroPane()?.itemsView?.getSortedItems() || [];
        const ids = new Set(items.map(item => item.id));
        if (journals.updated) for (const item of visible) {
          if (journalKeys.has(journalKey(item))) ids.add(item.id);
        }
        await this.redrawItems([...ids]);
      }
      line.setText("指标查询结束");
      line.setProgress(100);
      const summary = stats => `更新 ${stats.updated} 项，未查到 ${stats.missing} 项，查询失败 ${stats.errors} 项`
        + (stats.skipped ? `，未继续查询 ${stats.skipped} 项` : "") + (stats.issue ? `（${stats.issue}）` : "");
      if (this.alive) this.alert(
        (key ? "期刊标签：" + summary(journals) : "期刊标签：请先在 Zone 设置填写 EasyScholar 密钥。")
        + "\nCrossref 被引数：" + summary(citations) + cacheNote
      );
    })();
    try { await this.metricsJob; }
    finally {
      progress.startCloseTimer(1200);
      this.metricsJob = null;
      this.metricsController = null;
      this.metricsAuto?.resume();
    }
  }

  metadata(item) {
    const field = key => { try { return item.getField(key) || ""; } catch { return ""; } };
    const creators = item.getCreators();
    const linkURLs = [];
    for (const id of item.getAttachments()) {
      const attachment = Zotero.Items.get(id);
      if (attachment && !attachment.deleted) {
        const url = attachment.getField("url");
        if (url) linkURLs.push(url);
      }
    }
    const extra = field("extra");
    for (const match of extra.matchAll(/https?:\/\/[^\s<>"']+/g)) {
      if (this.C.researchGateURL(match[0])) linkURLs.push(match[0]);
    }
    return { doi: field("DOI"), title: field("title"), url: field("url"), extra, linkURLs,
      firstAuthor: creators[0]?.lastName || "", year: field("date").match(/\b(?:19|20)\d{2}\b/)?.[0] || "",
      manualURL: this.manualURLs.get(item.id), manualResource: this.manualResources.get(item.id) };
  }

  canEdit(item) {
    if (!item || item.deleted || !item.isRegularItem()) return false;
    const lib = Zotero.Libraries.get(item.libraryID);
    return !!(lib?.editable && lib.filesEditable);
  }

  async attachmentState(item) {
    let missing = false;
    for (const id of item.getAttachments()) {
      const attachment = Zotero.Items.get(id);
      if (!attachment || attachment.deleted || !attachment.isPDFAttachment()) continue;
      if (await attachment.fileExists()) return "exists";
      missing = true;
    }
    return missing ? "missing_local" : null;
  }

  environment() {
    return {
      oaURL: this.oaURL,
      settings: () => this.settings.read(), metadata: item => this.metadata(item),
      canEdit: item => this.canEdit(item), attachmentState: item => this.attachmentState(item),
      progress: (item, source, url) => {
        this.activity = `${this.sourceLabel(source)} · ${new URL(url).host} · ${item.getDisplayTitle()}`;
        this.changed();
      },
      load: (...args) => this.load(...args), openAccess: (...args) => this.openAccess(...args),
      renderPage: (...args) => this.renderPage(...args),
      browseSource: (...args) => this.browseSource(...args),
      translate: async (doc, job) => {
        job.check();
        // Translation is a metadata operation. Its late result cannot commit an attachment.
        let timer;
        try {
          const result = await Promise.race([
            Zotero.Utilities.Internal.getFileFromDocument(doc),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new this.C.FetchError("timeout", "网页解析超时")), 15000); })
          ]);
          job.check();
          return result;
        } finally { clearTimeout(timer); }
      },
      importPDF: (resource, item, job) => this.importPDF(resource, item, job)
    };
  }

  async importPDF(resource, item, job) {
    const previous = this.importLocks.get(item.id) || Promise.resolve();
    const task = previous.catch(() => {}).then(async () => {
        job.check();
        if (!this.alive || !this.canEdit(item)) throw new this.C.FetchError("read_only", "条目已删除或附件库不可写");
        const state = await this.attachmentState(item);
        if (state) return { zoneSkip: state };
        job.check();
        let name = Zotero.Attachments.getFileBaseNameFromItem(item) || "Full Text";
        name = Zotero.File.getValidFileName(name).slice(0, 150) + ".pdf";
        const file = PathUtils.join(resource.directory, name);
        await IOUtils.move(resource.file, file);
        job.check();
        this.activity = "正在保存附件 · " + item.getDisplayTitle(); this.changed();
        try {
          return await Zotero.Attachments.createURLAttachmentFromTemporaryStorageDirectory({
            directory: resource.directory, libraryID: item.libraryID, filename: name,
            url: resource.url, parentItemID: item.id, title: "PDF", contentType: "application/pdf"
          });
        } catch (error) { throw new this.C.FetchError("import_failed", "附件保存失败：" + error.message); }
    });
    this.importLocks.set(item.id, task);
    try { return await task; }
    finally { if (this.importLocks.get(item.id) === task) this.importLocks.delete(item.id); }
  }

  async openAccess(doi, job, timeout) {
    job.check();
    try {
      const xhr = await Zotero.HTTP.request("POST", this.oaURL, {
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ doi }), responseType: "json",
        timeout, errorDelayMax: 0, successCodes: false,
        cancellerReceiver: cancel => { job.cancelRequest = cancel; if (job.cancelled) cancel(); }
      });
      job.check();
      this.checkStatus(xhr.status, this.oaURL, xhr.getResponseHeader("Retry-After"));
      if (!Array.isArray(xhr.response)) throw new this.C.FetchError("network", "开放全文服务返回了无效数据");
      return xhr.response;
    } finally { job.cancelRequest = null; }
  }

  checkStatus(status, url, retryAfter, details = {}) {
    if (status >= 200 && status < 300) return;
    const error = Object.assign(new Error(`HTTP ${status}`), { status, url, retryAfter });
    throw new this.C.FetchError(this.C.classify(error), `HTTP ${status}`, { status, url, retryAfter, ...details });
  }

  async load(url, job, { referrer, policy, timeout }) {
    job.check();
    const directory = (await Zotero.Attachments.createTemporaryStorageDirectory()).path;
    const file = PathUtils.join(directory, "download.tmp");
    const dispose = () => IOUtils.remove(directory, { recursive: true, ignoreAbsent: true });
    let retained = false;
    try {
      const win = Zotero.getMainWindow();
      const response = await this.T.download({ fetch: win.fetch.bind(win), AbortController: win.AbortController, io: IOUtils },
        url, file, job, { referrer, policy, timeout });
      job.check();
      const finalURL = this.C.httpURL(response.url || url);
      if (!finalURL) throw new this.C.FetchError("invalid_url", "重定向目标无效");
      const responseInfo = { status: response.status,
        contentType: (response.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase().slice(0, 100) };
      this.checkStatus(response.status, finalURL, response.headers.get("Retry-After"), { responseInfo });
      const stat = await IOUtils.stat(file);
      responseInfo.bytes = stat.size;
      const head = await Zotero.File.getContentsAsync(file, null, 1024);
      if (/%PDF-\d\.\d/.test(head)) {
        const tailBytes = await IOUtils.read(file, { offset: Math.max(0, stat.size - 2048), maxBytes: 2048 });
        const tail = new TextDecoder("latin1").decode(tailBytes);
        if (!this.C.validPDF(head, tail, stat.size)) throw new this.C.FetchError("invalid_pdf", "下载内容未通过 PDF 文件检查", {
          url: finalURL, responseInfo, fileCheck: { hasPDFSignature: true, hasEndMarker: /%%EOF[\s\0]*$/.test(tail),
            startsWithHTML: /^\s*(?:<!doctype html|<html)/i.test(head), minimumSizeMet: stat.size >= 100 }
        });
        retained = true;
        return { pdf: true, directory, file, url: finalURL, responseInfo, dispose };
      }
      if (stat.size > 8 * 1024 * 1024) throw new this.C.FetchError("invalid_pdf", "返回内容不是 PDF，且网页体积异常", { url: finalURL, responseInfo });
      const text = await Zotero.File.getContentsAsync(file);
      const doc = new DOMParser().parseFromString(text, "text/html");
      // The built-in translator reads documentURI and .href, not only raw attributes.
      const wrapped = Zotero.HTTP.wrapDocument(doc, finalURL);
      const metaPolicy = doc.querySelector('meta[name="referrer"]')?.getAttribute("content");
      return { pdf: false, doc: wrapped, url: finalURL, responseInfo,
        policy: this.T.referrerPolicy(metaPolicy) || this.T.referrerPolicy(response.headers.get("Referrer-Policy")) };
    } finally {
      job.cancelRequest = null;
      if (!retained) await dispose();
    }
  }

  parentItems(items) {
    const parents = [];
    for (let item of items || []) {
      if (item?.parentItemID) item = Zotero.Items.get(item.parentItemID);
      if (item?.isRegularItem() && !parents.some(x => x.id === item.id)) parents.push(item);
    }
    return parents;
  }

  selectedItems(context) {
    const items = context?.items?.length ? context.items : Zotero.getActiveZoteroPane()?.getSelectedItems() || [];
    return this.parentItems(items);
  }

  fetchSelected(context) {
    const items = this.selectedItems(context);
    if (!items.length) { this.alert("请先在 Zotero 文献列表中选择条目。按住 Ctrl（Mac 为 ⌘）可多选，Shift 可连续选择。"); return Promise.resolve([]); }
    return this.fetch(items);
  }

  openPreferences() { return Zotero.Utilities.Internal.openPreferences(this.paneID); }

  async captureBrowser(browser, timeout = 5000) {
    const current = browser.browsingContext?.currentWindowGlobal;
    const url = this.C.httpURL(browser.currentURI?.spec);
    if (!current || !url) throw new this.C.FetchError("page_loading", "来源网页仍在加载");
    const actor = current.getActor("PageData");
    let timer;
    try {
      const [html, channel] = await Promise.race([
        Promise.all([actor.sendQuery("documentHTML"), actor.sendQuery("channelInfo")]),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new this.C.FetchError("timeout", "读取来源网页超时")), timeout); })
      ]);
      // Fragment navigation alone does not change the document.
      if (browser.browsingContext?.currentWindowGlobal !== current || this.C.httpURL(browser.currentURI?.spec) !== url) {
        throw new this.C.FetchError("page_changed", "网页正在跳转");
      }
      const responseInfo = { status: channel?.responseStatus, mode: "rendered", htmlCharacters: html?.length || 0 };
      if (channel?.responseStatus >= 400) this.checkStatus(channel.responseStatus, url, undefined, { responseInfo });
      // Gecko may display its own error document while currentURI still contains
      // the requested HTTP URL and PageData has no surviving HTTP channel.
      const documentURI = current.documentURI?.spec || "";
      const errorPage = /^about:(neterror|certerror|httpsonlyerror|blocked)(?:[?#]|$)/.exec(documentURI);
      if (errorPage) {
        const code = (new URL(documentURI).searchParams.get("e") || "").replace(/[^\w.-]/g, "").slice(0, 80);
        responseInfo.browserError = { page: errorPage[1], code };
        throw new this.C.FetchError(errorPage[1] === "blocked" ? "access" : code === "netTimeout" ? "timeout" : "network",
          "Zotero 浏览器显示了访问错误页面", { url, responseInfo });
      }
      if (typeof html !== "string" || html.length > 8 * 1024 * 1024) {
        throw new this.C.FetchError("invalid_pdf", "网页内容无法解析或体积过大", { url, responseInfo });
      }
      const doc = new DOMParser().parseFromString(html, "text/html");
      return { pdf: false, rendered: true, doc: Zotero.HTTP.wrapDocument(doc, url), url, responseInfo,
        policy: this.T.referrerPolicy(doc.querySelector('meta[name="referrer"]')?.getAttribute("content")),
        directPDFURL: /\.pdf$/i.test(new URL(url).pathname) ? url : undefined };
    } finally { clearTimeout(timer); }
  }

  async renderPage(url, job, options) {
    const { HiddenBrowser } = ChromeUtils.importESModule("chrome://zotero/content/HiddenBrowser.mjs");
    this.activity = "正在等待网页加载并查找 PDF · " + new URL(url).host;
    this.changed();
    const resource = await ZoneRender.render({
      createBrowser: () => new HiddenBrowser({ allowJavaScript: true }),
      snapshot: (browser, timeout) => this.captureBrowser(browser, timeout)
    }, url, job, options);
    if (resource.directPDFURL) resource.downloadReferrer = url;
    return resource;
  }

  async captureReadyBrowser(browser, url) {
    const job = new this.C.Job();
    this.pendingAccessJobs.add(job);
    try {
      // Watch this existing browser; neither reload nor close the user's window.
      return await ZoneRender.render({
        createBrowser: () => ({ load: async () => true, destroy: () => {} }),
        snapshot: (_watcher, timeout) => this.captureBrowser(browser, timeout)
      }, url, job, { timeout: this.settings.read().timeout * 1000, source: "manual" });
    } finally { this.pendingAccessJobs.delete(job); }
  }

  async browseSource(item, url, job, options) {
    job.check();
    this.activity = "正在自动打开 Sci-Hub 来源网页并查找 PDF · " + item.getDisplayTitle();
    this.changed();
    const win = this.openAccessPage(item, url, { automatic: true });
    win.zoneAccessAutomaticBusy = true;
    const update = (message, busy) => {
      if (win.closed) return;
      win.zoneAccessAutomaticBusy = busy;
      const status = win.document.getElementById("zone-access-status");
      const button = win.document.getElementById("zone-access-retry");
      if (status) status.textContent = message;
      if (button) button.disabled = busy;
    };
    let missing = false;
    const finish = (result, error) => {
      if (win.closed) return;
      const success = ["downloaded", "exists"].includes(result?.status);
      update(success ? "PDF 已附到原条目。" : job.cancelled ? "自动获取已取消。"
        : missing || this.C.classify(error || {}) === "not_found" ? "此来源未收录这篇文献。可从上方直接前往科研通求助。"
        : "自动尝试已结束。可在此页面完成网站要求的操作，再点击继续下载。", false);
      if (win.zoneAccessAutomaticOwned && (success || job.cancelled || error?.code === "cancelled")) win.close();
    };
    try {
      const resource = await ZoneRender.render({
        // access.js loads the URL once. Observe that visible browser without reloading it.
        createBrowser: () => ({ load: async () => true, destroy: () => {} }),
        snapshot: (_watcher, timeout) => {
          if (win.closed) throw new this.C.FetchError("browser_closed", "来源窗口已关闭");
          if (!win.zoneAccessReady) throw new this.C.FetchError("page_loading", "来源窗口正在打开");
          update("正在自动读取页面并下载 PDF，无需点击继续按钮…", true);
          return this.captureBrowser(win.document.getElementById("zone-access-browser"), timeout);
        }
      }, url, job, { ...options, waitForAccess: true });
      missing = this.C.pageProblem(resource.doc, resource.url) === "not_found";
      if (resource.directPDFURL) resource.downloadReferrer = url;
      return { resource, finish };
    } catch (error) {
      finish(null, error);
      if (win.closed && !job.cancelled && error.code !== "cancelled") {
        throw new this.C.FetchError("browser_closed", "来源窗口已关闭");
      }
      throw error;
    }
  }

  openResearchGate(item) {
    const parent = this.parentItems([item])[0];
    if (!parent) throw new Error("请先选择一个文献条目。");
    const meta = this.metadata(parent);
    if (!this.C.itemDOI(meta) && !meta.title.trim()) throw new Error("该条目没有 DOI 或标题，请先补充文献信息。");
    const url = this.C.researchGateSearch(meta);
    Zotero.launchURL(url);
    return url;
  }

  openAbleSci(item) {
    if (Number.isSafeInteger(item)) item = Zotero.Items.get(item);
    const parent = this.parentItems([item])[0];
    if (!parent) throw new Error("请先选择一个文献条目。");
    const data = ZoneHandoff.requestData(this.metadata(parent));
    Zotero.Utilities.Internal.copyTextToClipboard(data.text);
    Zotero.launchURL(data.createURL);
    this.workflow?.markHelpOpened(parent.id);
    const toast = new Zotero.ProgressWindow({ closeOnClick:true });
    toast.changeHeadline("已复制" + data.label);
    toast.addDescription("已在默认浏览器打开科研通。登录后粘贴到求助表单。");
    toast.show();
    toast.startCloseTimer(4500);
    return data;
  }

  canOpenAbleSci(item) {
    return !!item?.isRegularItem() && !item.deleted && !!(ZoneBibliometrics.doiKey(item) || item.getField("title")?.trim());
  }

  openAccessPage(item, url, { automatic = false } = {}) {
    const parent = this.parentItems([item])[0];
    url = this.C.httpURL(url);
    if (!parent || !url) throw new Error("条目或来源网页无效。");
    const key = parent.id + ":" + url;
    const existing = this.accessWindows.get(key);
    // Keep at most one automatically opened window across a batch. Explicitly
    // opened windows belong to the user and are neither replaced nor auto-closed.
    if (automatic && this.automaticAccessWindow !== existing && this.automaticAccessWindow?.zoneAccessAutomaticOwned) {
      try { this.automaticAccessWindow.close(); } catch { /* Already closed. */ }
    }
    if (existing && !existing.closed) {
      if (!automatic) existing.zoneAccessAutomaticOwned = false;
      existing.focus(); return existing;
    }
    const win = Zotero.getMainWindow().openDialog("chrome://zone/content/access.xhtml", "", "chrome,centerscreen,resizable,width=1120,height=840",
      { app: this, itemID: parent.id, title: parent.getDisplayTitle(), url, canRequest: this.canOpenAbleSci(parent) });
    win.zoneAccessAutomaticOwned = automatic;
    if (automatic) this.automaticAccessWindow = win;
    this.accessWindows.set(key, win);
    win.addEventListener("load", () => win.addEventListener("unload", () => {
      if (this.accessWindows.get(key) === win) this.accessWindows.delete(key);
      if (this.automaticAccessWindow === win) this.automaticAccessWindow = null;
    }, { once: true }), { once: true });
    return win;
  }

  async retryAccess(itemID, url, browser) {
    if (this.queue.running) throw new Error("下载队列正在运行，请完成或取消后重试。");
    const item = Zotero.Items.get(itemID);
    if (!item || !this.C.httpURL(url)) throw new Error("条目或网页已不可用。");
    const resource = browser ? await this.captureReadyBrowser(browser, url) : undefined;
    if (this.queue.running) throw new Error("下载队列正在运行，请完成或取消后重试。");
    const previous = this.manualURLs.get(itemID), previousResource = this.manualResources.get(itemID);
    this.manualURLs.set(itemID, resource?.url || url);
    if (resource) {
      if (resource.directPDFURL) resource.downloadReferrer = url;
      this.manualResources.set(itemID, resource);
    } else this.manualResources.delete(itemID);
    try { return await this.fetch([item]); }
    finally {
      if (previous) this.manualURLs.set(itemID, previous);
      else this.manualURLs.delete(itemID);
      if (previousResource) this.manualResources.set(itemID, previousResource);
      else this.manualResources.delete(itemID);
    }
  }

  phaseLabel(phase) { return { page: "打开页面或直链", parse: "解析页面", render: "读取加载后的网页", browser: "自动在 Zotero 内打开来源", pdf: "下载 PDF", search: "搜索文献", lookup: "查询开放全文", import: "保存附件" }[phase] || "获取文献"; }

  diagnosis(result) {
    if (result.status === "multiple_failures") {
      const statuses = [...new Set((result.attempts || []).map(x => x.status)
        .filter(x => !["already_tried", "cooldown"].includes(x)))];
      return "不同来源遇到了不同问题：" + statuses.map(x => this.statusLabel(x)).join("；") + "。请展开尝试记录分别查看，不能统一判断为需要登录。";
    }
    const denied = result.attempts?.find(x => x.status === "access");
    if (result.status === "access" && denied) {
      if (denied.phase === "pdf") return "已经识别到 PDF 链接，但文件请求被拒绝或返回验证页面。可在 Zotero 内打开来源，完成登录或验证后继续下载。";
      return "访问来源时被拒绝，或遇到登录／安全验证页面。HTTP 403 本身不能确定具体原因，也不代表更换选择器或重新登录就能解决。可在 Zotero 内打开来源核对实际页面。";
    }
    if (result.status === "no_pdf_link") return "页面已打开，但没有识别到 PDF 链接。可能是页面结构变化、链接需网页脚本生成，或此页没有全文。";
    if (["network", "timeout"].includes(result.status)) return "请核对该电脑中 Zotero 与浏览器的代理、网络和站点访问情况。";
    return "";
  }

  diagnostics() {
    const redact = raw => {
      const value = this.C.httpURL(raw);
      if (!value) return raw ? "[无效地址]" : undefined;
      const url = new URL(value);
      for (const key of [...url.searchParams.keys()]) url.searchParams.set(key, "[省略]");
      return url.href;
    };
    let currentSettings;
    try {
      const settings = this.settings.read();
      currentSettings = { ...settings, mirrors: settings.mirrors.map(redact),
        mirrorDefaultsVersion: this.settings.get("mirrorDefaultsVersion") };
    } catch { currentSettings = { invalid: true }; }
    return {
      zoneVersion: this.version, zoteroVersion: Zotero.version,
      platform: Services.appinfo.OS, proxyMode: Services.prefs.getIntPref("network.proxy.type", 5),
      transport: "fetch-with-zotero-session", time: new Date().toISOString(), currentSettings,
      results: this.queue.results.map(result => ({ itemID: result.itemID, status: result.status,
        browserFallback: result.browserFallback ? { ...result.browserFallback, url: redact(result.browserFallback.url) } : undefined,
        doi: Zotero.Items.get(result.itemID) ? this.C.itemDOI(this.metadata(Zotero.Items.get(result.itemID))) : "",
        attempts: (result.attempts || []).map(({ source, phase, status, httpStatus, url, requestedURL, pageURL, responseInfo, pageInfo, fileCheck, errorName }) => ({
          source, phase, status, httpStatus, url: redact(url), requestedURL: redact(requestedURL), pageURL: redact(pageURL),
          responseInfo, pageInfo, fileCheck, errorName
        })) }))
    };
  }

  copyDiagnostics() { Zotero.Utilities.Internal.copyTextToClipboard(JSON.stringify(this.diagnostics(), null, 2)); }

  async fetch(items, { show = true, offerHelp = show } = {}) {
    if (!this.alive) return [];
    const parents = this.parentItems(items);
    if (!parents.length) return [];
    if (!this.queue.running) {
      this.activity = "";
      for (const win of this.windows) {
        if (win.closed) continue;
        win.zoneFilter = "all"; win.zoneSearch = ""; win.zoneResultSignature = undefined;
        win.zoneOpenDetails = new Map();
        const search = win.document.getElementById("zone-search");
        if (search) search.value = "";
      }
    }
    const completion = this.queue.add(parents);
    if (show) this.showResults();
    const rows = await completion;
    if (offerHelp) {
      try { this.workflow?.offerHelp(completion, rows, parents); } catch (error) { Zotero.logError(error); }
    }
    return rows;
  }

  cancel() {
    for (const job of this.pendingAccessJobs) job.cancel();
    for (const record of this.pendingAuto.values()) clearTimeout(record.timer);
    this.pendingAuto.clear();
    this.queue.cancel();
  }

  notify(event, type, ids, extraData = {}) {
    this.libraryViews?.onNotify(event, type);
    if (!this.alive) return;
    if (type === "collection") { this.workflow?.renderAllFavorites(); return; }
    if (type !== "item") return;
    if (event === "add" || event === "modify") this.metricsAuto?.schedule();
    if (event === "add") {
      this.workflow?.onItemsAdded(ids).catch(error => Zotero.logError(error)).then(() =>
        Promise.allSettled(ids.filter(id => !extraData?.[id]?.zoneTranslatedSelection).map(id => this.readerEnhancements?.annotate(id))));
    }
    let automatic;
    try { automatic = this.settings.read().autoDownload; } catch { return; }
    if (!automatic) return;
    for (const id of ids) {
      const old = this.pendingAuto.get(id);
      if (event === "delete" || event === "trash") {
        if (old) clearTimeout(old.timer);
        this.pendingAuto.delete(id); continue;
      }
      // Only newly added parents qualify. Editing an old library item never triggers a download.
      if (event !== "add" && !(event === "modify" && old)) continue;
      const item = Zotero.Items.get(id);
      if (!item?.isRegularItem() || !this.canEdit(item)) continue;
      if (old) clearTimeout(old.timer);
      const started = old?.started || Date.now();
      const timer = setTimeout(() => {
        this.pendingAuto.delete(id);
        if (this.alive && this.settings.read().autoDownload) this.fetch([item], { show: false }).catch(error => Zotero.logError(error));
      }, Math.max(0, Math.min(12000, 60000 - (Date.now() - started))));
      this.pendingAuto.set(id, { started, timer });
    }
  }

  registerMenus() {
    const menu = (target, suffix, entries) => {
      const id = Zotero.MenuManager.registerMenu({ menuID: "zone-" + suffix, pluginID: this.id, target, menus: entries });
      if (id) this.menuIDs.push(id);
    };
    const icon = label => "chrome://zone/content/icons/" + (
      /参考文献|检索|ResearchGate/.test(label) ? "reference" :
      /Word|科研通|引用/.test(label) ? "word" :
      /评级|置顶|喜欢|★/.test(label) ? "favorite" :
      /PDF|获取结果|取消获取/.test(label) ? "download" :
      /修复|标题|元数据|标签|DOI/.test(label) ? "metadata" : "options"
    ) + ".svg";
    const action = (label, callback, visible, iconLabel = label) => ({ menuType: "menuitem",
      icon:icon(iconLabel),
      onShowing: (_event, context) => {
        context.menuElem.setAttribute("label", typeof label === "function" ? label(context) : label);
        if (visible) context.setVisible(visible(context));
      },
      onCommand: (_event, context) => Promise.resolve().then(() => callback(context)).catch(error => this.alert(error.message)) });
    const submenu = (label, menus) => ({ menuType: "submenu", menus, icon:icon(label),
      onShowing: (_event, context) => context.menuElem.setAttribute("label", label) });
    const selected = context => this.selectedItems(context);
    menu("main/library/item", "items", [
      action(context => selected(context).length > 1 ? `Zone · 批量获取选中的 ${selected(context).length} 篇 PDF` : "Zone · 获取此文献的 PDF",
        context => this.fetchSelected(context), context => selected(context).length > 0, "PDF"),
      action("Zone · ResearchGate 搜索此文献", context => this.openResearchGate(selected(context)[0]), context => selected(context).length === 1),
      action("Zone · 前往科研通求助", context => this.openAbleSci(selected(context)[0]),
        context => selected(context).length === 1 && this.canOpenAbleSci(selected(context)[0])),
      action("Zone · 更新期刊标签与被引数", context => this.refreshMetrics(selected(context)),
        context => this.metricColumns?.length === 2 && selected(context).length > 0),
      action("Zone · 提取 DOI 到剪贴板", context => this.metadataTools.copyDOIs(selected(context)),
        context => this.settings.get("doiCopyEnabled") !== false && selected(context).length > 0),
      submenu("Zone · 文献工具", [
        action("添加 #标签", context => this.research.addTags(selected(context)), context => selected(context).length > 0),
        submenu("评级", [1, 2, 3, 4, 5, 0].map(value =>
          action(value ? "★".repeat(value) : "清除评级", context => this.research.setRating(selected(context), value),
            context => !!this.metrics && selected(context).length > 0))),
        action("引至 Word", context => this.research.citeInWord(selected(context)), context => selected(context).length > 0),
        action("查看参考文献", context => this.research.openList("references", selected(context)[0]), context => selected(context).length === 1),
        action("Reference 检索", context => this.research.openList("search", selected(context)[0]), context => selected(context).length === 1),
        action("查看批注与笔记", () => this.libraryViews.open("annotations")),
        action("追踪引文网络", context => this.libraryViews.trace(selected(context)[0]), context => selected(context).length === 1),
        action("清理选中文献的旧批注格式", async context => {
          const annotations = selected(context).flatMap(item => item.getAttachments().flatMap(id =>
            Zotero.Items.get(id)?.getAnnotations() || []));
          const count = await this.readerEnhancements.cleanLegacyAnnotations(annotations);
          this.alert(count ? "已清理 " + count + " 条批注。" : "选中文献没有需要清理的批注。");
        }, context => selected(context).length > 0),
      ]),
      submenu("Zone · 修复文献", [
        action("修复文献格式", context => this.metadataTools.open("repair", selected(context)), context => selected(context).length > 0),
        action("更新原始元数据", context => this.metadataTools.open("update", selected(context)), context => selected(context).length > 0),
        action("查找并补全 DOI", context => this.metadataTools.open("discover", selected(context)), context => selected(context).length > 0),
        action("获取短 DOI", context => {
          if (!Services.prompt.confirm(Zotero.getMainWindow(), "Zone · 短 DOI", "DOI 基金会可能会为所选 DOI 创建公开的短别名。继续查询？")) return;
          this.metadataTools.open("short", selected(context));
        }, context => selected(context).length > 0),
        action("编辑标题富文本", context => this.metadataTools.open("title", selected(context)), context => selected(context).length === 1),
      ]),
    ]);
    menu("main/library/collection", "favorites", [
      action(context => this.workflow.favoriteIDs().includes(this.workflow.collection(context)?.id)
        ? "Zone · 从我最喜欢移除" : "Zone · 置顶到我最喜欢",
      context => this.workflow.toggleFavorite(this.workflow.collection(context)),
      context => this.settings.get("favoritesEnabled") !== false && !!this.workflow.collection(context), "置顶"),
    ]);
    const readerFor = context => this.research.activePDFReader(context?.window);
    const readerAction = (label, method) => action(label, context => {
      const reader = readerFor(context);
      if (reader) return this.documentTranslation[method](reader, reader._iframeWindow.document);
    }, context => !!readerFor(context));
    menu("main/menubar/tools", "tools", [
      readerAction("Zone · 全文对照翻译", "toggle"),
      readerAction("Zone · 提取 PDF 全文图表", "figures"),
      action("Zone · 批量获取选中文献的 PDF", context => this.fetchSelected(context)),
      action("Zone · 自动补全当前分类的 PDF", async () => {
        const pane = Zotero.getActiveZoteroPane();
        const collection = ZoneCore.selectedCollection(pane);
        const items = collection ? await collection.getChildItems() : pane.getSelectedItems();
        if (!items.length) { this.alert("请先选择一个分类或一些条目。"); return; }
        await this.fetch(items);
      }),
      action("Zone · 查看获取结果", () => this.showResults()),
      action("Zone · 刷新当前分类的期刊标签与被引数", () => this.refreshVisibleMetrics()),
      action("Zone · 查看 Word 已引文献", () => this.research.openList("word")),
      submenu("Zone · 文库视图", [
        action("文献画廊与看板", () => this.libraryViews.open("gallery")),
        action("批注浏览", () => this.libraryViews.open("annotations")),
        action("笔记汇总", () => this.libraryViews.open("notes")),
        action("文献关系图", () => this.libraryViews.open("graph")),
        action("追踪引文网络", () => this.libraryViews.trace(this.selectedItems()[0])),
      ]),
      action("Zone · 设置", () => this.openPreferences()),
      action("Zone · 取消获取", () => this.cancel())
    ]);
  }

  alert(message) { Services.prompt.alert(Zotero.getMainWindow(), "Zone", String(message)); }
  sourceLabel(source) { return { builtin: "条目链接 / 出版社", oa: "开放全文", scihub: "Sci-Hub", researchgate: "ResearchGate", ablesci: "科研通", manual: "指定链接" }[source] || source; }
  statusLabel(status) { return { downloaded: "PDF 已下载并附到条目", exists: "已有 PDF，已跳过", missing_local: "已有 PDF 记录，本地缺失；请先同步或检查文件路径", cancelled: "已取消", browser_closed: "来源窗口已关闭",
    access: "访问被拒绝，或需要登录 / 验证", mismatch: "条目匹配未通过，需手动确认", rate_limited: "站点限流", cooldown: "站点暂时冷却", timeout: "请求超时",
    network: "网络或服务器错误", not_found: "本次未找到 PDF", no_pdf_link: "页面已打开，未识别到 PDF 链接", invalid_pdf: "返回内容未通过 PDF 检查", read_only: "条目或附件库不可写", config: "配置错误",
    multiple_failures: "未取得 PDF：各来源失败原因不同",
    import_failed: "附件保存失败", missing_metadata: "缺少 DOI、标题和链接", too_large: "文件超过 100 MB", already_tried: "已跳过重复请求", invalid_url: "链接无效" }[status] || status; }

  changed() {
    if (!this.alive) return;
    for (const win of this.windows) {
      if (win.closed) this.windows.delete(win);
      else this.renderResults(win);
    }
  }

  showResults() {
    for (const win of this.windows) {
      if (win.closed) this.windows.delete(win);
      else { this.renderResults(win); win.focus(); return win; }
    }
    const win = Zotero.getMainWindow().openDialog("chrome://zone/content/results.xhtml", "zone-results", "chrome,centerscreen,resizable,width=960,height=720", this);
    this.windows.add(win);
    // openDialog first unloads about:blank. An immediate unload listener would
    // remove this window before it loads and stop all future progress updates.
    return win;
  }

  renderResults(win) {
    const doc = win.document, list = doc.getElementById("zone-results");
    if (!list) return;
    const queue = this.queue, view = ZoneUI.snapshot(queue);
    const category = win.zoneFilter || "all", query = win.zoneSearch || "";
    const names = { all: "全部文献", downloaded: "已下载", attention: "需处理", skipped: "已跳过" };
    const rows = ZoneUI.filter(view.rows, category, query);
    const text = (id, value) => { doc.getElementById(id).textContent = value; };
    text("zone-result-version", `Zone ${this.version} · Zotero ${Zotero.version}`);
    text("zone-summary", `已${queue.running ? "处理" : "完成"} ${view.completed} 项 · 下载 ${view.counts.downloaded} · 跳过 ${view.counts.skipped} · 需处理 ${view.counts.attention}`);
    text("zone-progress-label", `${view.completed} / ${view.counts.all}`);
    text("zone-batch-state", queue.running ? queue.job.cancelled ? "正在取消本批获取" : "正在批量获取"
      : !view.counts.all ? "准备就绪" : queue.job?.cancelled ? "本批获取已取消" : "本批获取已完成");
    text("zone-activity", queue.running ? this.activity || "正在准备文献…"
      : view.counts.attention ? "未取得全文的文献，可查看详情或重试。" : "PDF 已自动附到对应条目，已有附件的文献会跳过。");
    const help = doc.getElementById("zone-help-top");
    const canRequest = result => this.canOpenAbleSci(Zotero.Items.get(result.itemID));
    const requestRow = view.rows.find(result => ZoneUI.group(result.status) === "attention" && result.status !== "cancelled" && canRequest(result))
      || view.rows.find(result => result.status === "working" && canRequest(result));
    help.hidden = !requestRow;
    help.dataset.itemId = requestRow?.itemID || "";
    help.title = requestRow ? "在默认浏览器求助 · " + requestRow.title : "";
    doc.getElementById("zone-progress").value = view.percent;
    doc.getElementById("zone-progress-card").hidden = !view.counts.all;
    text("zone-fetch-label", queue.running ? "追加选中文献" : "获取选中文献");
    doc.getElementById("zone-fetch-selected").disabled = !!(queue.running && queue.job.cancelled);
    doc.getElementById("zone-cancel").disabled = !queue.running || queue.job.cancelled;
    doc.getElementById("zone-cancel").hidden = !queue.running;
    doc.getElementById("zone-retry").disabled = queue.running || !view.counts.attention;
    doc.getElementById("zone-retry").hidden = !view.counts.attention;
    text("zone-warning", this.warnings.join("；"));
    for (const [key, name] of Object.entries(names)) {
      text("zone-count-" + key, view.counts[key]);
      doc.querySelector(`[data-filter="${key}"]`).setAttribute("aria-pressed", String(category === key));
    }
    text("zone-filter-title", names[category] || names.all);
    text("zone-visible-count", rows.length ? `${rows.length} 篇` : "");
    const signature = JSON.stringify([queue.running, category, query, rows.map(x => [x.itemID, x.status, x.title, x.attempts?.length])]);
    if (win.zoneResultSignature === signature) return;
    win.zoneResultSignature = signature;
    win.zoneOpenDetails ||= new Map();
    for (const detail of list.querySelectorAll("details[data-detail-key]")) win.zoneOpenDetails.set(detail.dataset.detailKey, detail.open);
    list.replaceChildren();
    const make = (tag, value, parent, className) => {
      const node = doc.createElementNS("http://www.w3.org/1999/xhtml", tag);
      if (value) node.textContent = value;
      if (className) node.className = className;
      parent.appendChild(node); return node;
    };
    const icon = (parent, name) => {
      const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "zone-icon"); svg.setAttribute("aria-hidden", "true");
      const use = doc.createElementNS("http://www.w3.org/2000/svg", "use");
      use.setAttribute("href", `chrome://zone/content/icons/ui.svg#${name}`); svg.appendChild(use); parent.appendChild(svg);
    };
    const action = (parent, label, run, className) => {
      const button = make("button", label, parent, className); button.type = "button";
      button.addEventListener("click", () => Promise.resolve().then(run).catch(error => this.alert(error.message)));
      return button;
    };
    if (!rows.length) {
      const empty = make("div", "", list, "zone-card zone-empty");
      icon(make("div", "", empty, "zone-icon-tile"), query ? "search" : "paper");
      make("h3", !view.counts.all ? "从选中的文献开始" : query ? "没有匹配的文献" : "此分类暂无文献", empty);
      make("p", !view.counts.all ? "在 Zotero 中多选条目，再点击右上角“获取选中文献”。"
        : query ? "换一个标题关键词，或清空搜索后查看。" : "可切换到“全部文献”查看本批结果。", empty);
      return;
    }
    for (const result of rows) {
      const group = ZoneUI.group(result.status);
      let item;
      try { item = Zotero.Items.get(result.itemID); } catch { /* Keep the result visible if its item is no longer cached. */ }
      const row = make("article", "", list, "zone-card zone-result"); row.dataset.status = result.status;
      const head = make("div", "", row, "zone-result-head");
      icon(make("div", "", head, "zone-icon-tile"), group === "pending" ? "clock" : "paper");
      const heading = make("div", "", head, "zone-result-heading");
      make("h3", result.title || `条目 ${result.itemID}`, heading);
      let doi = "";
      try { doi = item?.getField("DOI") || ""; } catch { /* A removed item still has a result. */ }
      const meta = [doi ? "DOI  " + doi : "", result.source ? this.sourceLabel(result.source) : ""].filter(Boolean).join(" · ");
      if (meta) make("p", meta, heading, "zone-result-meta");
      make("span", result.status === "working" ? "获取中" : result.status === "queued" ? "等待中"
        : { downloaded: "已下载", skipped: "已跳过", attention: "需处理" }[group], head, "zone-badge " + group);
      const body = make("div", "", row, "zone-result-body");
      make("p", result.status === "working" ? "正在查找全文，找到后会自动保存。" : result.status === "queued" ? "已加入本批队列，将依次处理。" : this.statusLabel(result.status), body);
      if (group === "pending") continue;
      if (result.message) make("p", result.message, body);
      const diagnosis = this.diagnosis(result);
      if (diagnosis) make("p", diagnosis, body, "zone-diagnosis");
      const details = (label, key) => {
        const detail = make("details", "", body); detail.dataset.detailKey = result.itemID + ":" + key;
        detail.open = win.zoneOpenDetails.get(detail.dataset.detailKey) === true;
        make("summary", label, detail); return detail;
      };
      if (result.attempts?.length) {
        const box = make("div", "", details(`查看 ${result.attempts.length} 次尝试`, "attempts"), "zone-attempts");
        for (const attempt of result.attempts) {
          const entry = make("div", "", box, "zone-attempt");
          make("span", this.sourceLabel(attempt.source) + (attempt.url ? " · " + new URL(attempt.url).host : ""), entry);
          make("span", `${this.phaseLabel(attempt.phase)} · ${this.statusLabel(attempt.status)}${attempt.httpStatus ? " (HTTP " + attempt.httpStatus + ")" : ""}`, entry);
        }
      }
      if (group === "attention" && result.manual?.length) {
        const box = details("打开来源网页继续处理", "sources");
        for (const entry of result.manual) {
          const entryRow = make("div", "", box, "zone-source-row");
          make("span", `${this.sourceLabel(entry.source)} · ${new URL(entry.url).host}`, entryRow);
          action(entryRow, "在浏览器打开", () => Zotero.launchURL(entry.url));
          if (item) action(entryRow, "在 Zotero 内打开", () => this.openAccessPage(item, entry.url));
        }
      }
      const actions = make("div", "", body, "zone-actions");
      if (result.url) action(actions, "查看来源", () => Zotero.launchURL(result.url), "zone-link");
      if (group === "attention" && item) {
        action(actions, "ResearchGate 搜索", () => this.openResearchGate(item));
        if (this.canOpenAbleSci(item) && result.status !== "cancelled") action(actions, "前往科研通求助", () => this.openAbleSci(item));
        const retry = action(actions, "从链接重试", () => {
          if (this.queue.running) return;
          const input = { value: "" };
          if (Services.prompt.prompt(win, "Zone", "粘贴该论文页面或可直接访问的 PDF 地址", input, null, {})) {
            const url = this.C.httpURL(input.value.trim());
            if (!url) { this.alert("请输入有效的 http 或 https 地址。"); return; }
            this.manualURLs.set(item.id, url);
            return this.fetch([item]).finally(() => this.manualURLs.delete(item.id));
          }
        }, "zone-link");
        retry.disabled = queue.running;
      }
      if (!actions.childElementCount) actions.remove();
    }
  }

  retryFailed() {
    if (this.queue.running) return;
    const items = this.queue.results.filter(x => !["downloaded", "exists", "missing_local"].includes(x.status)).map(x => Zotero.Items.get(x.itemID)).filter(Boolean);
    // Honour Retry-After even on manual retry. A running batch cannot be restarted.
    return this.fetch(items);
  }

  bindPreferences(win) {
    const doc = win.document;
    const form = doc.getElementById("zone-settings");
    if (!form || form.dataset.bound) return;
    form.dataset.bound = "true";
    for (const button of form.querySelectorAll("[data-settings-tab]")) {
      button.addEventListener("click", () => {
        for (const tab of form.querySelectorAll("[data-settings-tab]")) tab.setAttribute("aria-pressed", String(tab === button));
        for (const panel of form.querySelectorAll("[data-settings-panel]")) panel.hidden = panel.dataset.settingsPanel !== button.dataset.settingsTab;
      });
    }
    doc.getElementById("zone-version").textContent = "Zone " + this.version + " · 适用于 Zotero 10 / 11（含 Beta）";
    let settings;
    try { settings = this.settings.read(); }
    catch (error) { settings = ZoneSettings.defaults; doc.getElementById("zone-settings-message").textContent = error.message; }
    for (const key of ["autoDownload", "builtin", "scihub", "researchgate"]) doc.getElementById("zone-" + key).checked = settings[key];
    doc.getElementById("zone-timeout").value = settings.timeout;
    doc.getElementById("zone-mirrors").value = settings.mirrors.join("\n");
    const scholarKey = doc.getElementById("zone-easyscholar-key");
    scholarKey.value = this.settings.get("easyScholarKey") || "";
    const metricsMessage = doc.getElementById("zone-metrics-message");
    const testKey = doc.getElementById("zone-test-easyscholar");
    testKey.addEventListener("click", async () => {
      const key = scholarKey.value.trim();
      if (!key) { metricsMessage.textContent = "请先填入 EasyScholar 密钥。"; return; }
      testKey.disabled = true;
      metricsMessage.textContent = "正在测试 EasyScholar…";
      try {
        const controller = new (Zotero.getMainWindow().AbortController)();
        const tags = await this.metrics.fetchJournal("Journal of Business Research", key, controller.signal);
        metricsMessage.textContent = tags.length ? "连接成功 · " + tags.join(" · ") : "连接成功，测试期刊未返回标签。";
      } catch (error) { metricsMessage.textContent = error.publicMessage || "连接失败，请检查网络和密钥。"; }
      finally { testKey.disabled = false; }
    });
    doc.getElementById("zone-refresh-metrics").addEventListener("click", () => {
      this.settings.set("easyScholarKey", scholarKey.value.trim());
      this.refreshVisibleMetrics(true).catch(error => { metricsMessage.textContent = error.message; });
    });
    const extraChecks = {
      autoMetrics:true, autoTranslate:true, tagBackgroundEnabled:true, annotationNames:true, annotationColorTag:true, favoritesEnabled:true,
      translationComment:true, translationSummaryTag:true, wordShortcut:true, wordDrag:true, wordQuickCollections:true, referencePane:true, referenceAuto:false,
      cleanCrossPageSelection:true, referenceHoverLookup:true, referenceAutoTranslate:true, libraryViewsEnabled:true,
      pdfHelpPopup:true, doiCopyEnabled:true, metaClean:true, metaLayout:true, metaLanguage:true,
      metaDuplicates:true, metaTitleCase:false, metaAuthors:false, metaOverwrite:false, metaFindDOI:true, metaChangeType:false,
      metaExtra:false, metaFormula:false, metaAbbreviation:true,
    };
    const extraFields = {
      translateFrom:"en", translateTo:"zh-CN", tagBackground:"#3979c6", doiCopyFormat:"prefix",
      referenceSource:"auto", referenceAutoExclude:"", referenceSplit:"horizontal",
      fullTextProvider:"google", libreTranslateURL:"",
      metaPlaces:"", metaJournals:"",
    };
    const annotationNames = this.workflow.names();
    const annotationTypes = ["highlight", "underline", "note", "image", "text", "ink"];
    const enabledTypes = new Set(String(this.settings.get("annotationTagTypes") ?? "highlight,underline").split(","));
    for (const [key, initial] of Object.entries(extraChecks)) doc.getElementById("zone-" + key).checked = this.settings.get(key) ?? initial;
    for (const [key, initial] of Object.entries(extraFields)) doc.getElementById("zone-" + key).value = this.settings.get(key) ?? initial;
    const translator = doc.getElementById("zone-fullTextProvider");
    const libreURL = doc.getElementById("zone-libreTranslateURL");
    translator.value = this.research.translationProvider();
    const syncTranslatorFields = () => { libreURL.parentElement.hidden = translator.value !== "libretranslate"; };
    translator.addEventListener("change", syncTranslatorFields);
    syncTranslatorFields();
    for (const { key, name, color } of annotationNames) {
      const input = doc.getElementById("zone-annotation-" + key);
      input.value = name;
      input.style.borderInlineStartColor = color;
    }
    for (const type of annotationTypes) doc.getElementById("zone-annotation-type-" + type).checked = enabledTypes.has(type);
    const favorites = doc.getElementById("zone-favorite-list");
    const renderFavorites = () => {
      favorites.replaceChildren();
      const ids = this.workflow.favoriteIDs();
      let visible = 0;
      for (const id of ids) {
        const collection = Zotero.Collections.get(id);
        if (!collection || collection.deleted) continue;
        visible++;
        const button = doc.createElementNS("http://www.w3.org/1999/xhtml", "button");
        button.textContent = "取消置顶 · " + collection.name;
        button.addEventListener("click", () => { this.workflow.toggleFavorite(collection); renderFavorites(); });
        favorites.appendChild(button);
      }
      if (!visible) favorites.textContent = "尚未置顶分类。可在分类右键菜单中添加。";
    };
    renderFavorites();
    doc.getElementById("zone-default-mirrors").addEventListener("click", () => {
      doc.getElementById("zone-mirrors").value = ZoneSettings.defaults.mirrors.join("\n");
      doc.getElementById("zone-settings-message").textContent = "已填入 .ru、.st 默认镜像，点击“保存设置”后生效。";
    });
    doc.getElementById("zone-save").addEventListener("click", () => {
      const values = {};
      for (const key of ["autoDownload", "builtin", "scihub", "researchgate"]) values[key] = doc.getElementById("zone-" + key).checked;
      values.timeout = doc.getElementById("zone-timeout").value; values.mirrors = doc.getElementById("zone-mirrors").value;
      try {
        this.settings.save(values);
        this.settings.set("easyScholarKey", scholarKey.value.trim());
        for (const key of Object.keys(extraChecks)) this.settings.set(key, doc.getElementById("zone-" + key).checked);
        this.metricsAuto?.configurationChanged();
        for (const key of Object.keys(extraFields)) this.settings.set(key, doc.getElementById("zone-" + key).value);
        for (const { key } of annotationNames) this.settings.set("annotationName." + key, doc.getElementById("zone-annotation-" + key).value.trim());
        this.settings.set("annotationTagTypes", annotationTypes.filter(type =>
          doc.getElementById("zone-annotation-type-" + type).checked).join(","));
        this.workflow.renderAllFavorites();
        this.libraryViews.refreshSettings();
        this.readerEnhancements.refresh();
        const visible = Zotero.getActiveZoteroPane()?.itemsView?.getSortedItems(true) || [];
        if (visible.length) void this.redrawItems(visible);
        if (!values.autoDownload) { for (const value of this.pendingAuto.values()) clearTimeout(value.timer); this.pendingAuto.clear(); }
        doc.getElementById("zone-settings-message").textContent = "设置已保存，将应用于后续条目。";
      } catch (error) { doc.getElementById("zone-settings-message").textContent = error.message; }
    });
    doc.getElementById("zone-open-results").addEventListener("click", () => this.showResults());
  }
};
