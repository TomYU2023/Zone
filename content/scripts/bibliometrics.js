(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./core.js"));
  else root.ZoneBibliometrics = factory(root.ZoneCore);
})(globalThis, function (C) {
  "use strict";
  const rankFields = [
    ["sciif", "IF"], ["utd24", "UTD24"], ["ft50", "FT50"],
    ["ajg", "AJG"], ["fms", "FMS"], ["ssci", "SSCI"], ["sci", "SCI"],
    ["ahci", "AHCI"], ["esci", "ESCI"], ["sciUpSmall", "中科院"],
    ["cssci", "CSSCI"], ["pku", "北大核心"], ["xr", "xr"],
  ];

  function field(item, name) {
    try { return item.getField(name) || ""; } catch { return ""; }
  }
  function journalName(item) {
    return item.isRegularItem() ? field(item, "publicationTitle").trim().replace(/\s+/g, " ") : "";
  }
  function doiKey(item) {
    return item.isRegularItem()
      ? C.itemDOI({ doi: field(item, "DOI"), extra: field(item, "extra"), url: field(item, "url") }).toLowerCase()
      : "";
  }

  function visibleItems(windows, galleryItems) {
    const items = new Map();
    for (const win of windows) {
      if (win.closed || win.Zotero_Tabs?.selectedType === "reader") continue;
      const cards = galleryItems?.(win);
      if (cards) {
        for (const item of cards.slice(0, 80)) if (!item.deleted) items.set(item.id, item);
        continue;
      }
      const view = win.ZoteroPane?.itemsView;
      const first = view?._treebox?.getFirstVisibleRow();
      const last = view?._treebox?.getLastVisibleRow();
      if (!Number.isInteger(first) || !Number.isInteger(last) || first < 0 || last < first) continue;
      const end = Math.min(view.getRowCount() - 1, last + 8, first + 79);
      for (let index = first; index <= end; index++) {
        const item = view.getRow(index)?.ref;
        if (item?.isRegularItem?.() && !item.deleted) items.set(item.id, item);
      }
    }
    return [...items.values()];
  }

  function journalTags(payload) {
    if (Number(payload?.code) !== 200) {
      const code = Number(payload?.code);
      throw Object.assign(new Error("EasyScholar 拒绝了查询"), {
        publicMessage: Number.isInteger(code) ? "EasyScholar 返回代码 " + code : "EasyScholar 返回格式异常",
        stop: true,
      });
    }
    const rank = payload.data?.officialRank;
    const fields = rank?.all ?? rank?.select;
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) return [];
    return rankFields.flatMap(([key, label]) => {
      const value = fields[key];
      if (typeof value !== "string" && typeof value !== "number") return [];
      const text = String(value).replace(/\s+/g, " ").trim().slice(0, 60);
      if (!text || /^(?:-+|N\/A|无)$/i.test(text)) return [];
      return text === label || text.startsWith(label + " ") || (key === "cssci" && text.startsWith(label))
        ? [text] : [key === "pku" && text === "1" ? label : label + " " + text];
    });
  }

  class Metrics {
    constructor(data, request) {
      this.data = { journals: { __proto__: null, ...data?.journals }, counts: { __proto__: null, ...data?.counts },
        checked: { journals:{ __proto__:null, ...data?.checked?.journals }, counts:{ __proto__:null, ...data?.checked?.counts } },
        ratings: { __proto__: null, ...data?.ratings } };
      this.request = request;
      this.retryAt = { journals:0, counts:0 };
    }

    useScholarKey(key) {
      if (this.scholarKey === key) return;
      this.scholarKey = key;
      this.retryAt.journals = 0;
    }

    due(source, key, now = Date.now()) {
      if (!key || this.retryAt[source] > now) return false;
      const age = now - (this.data.checked[source][key] || 0);
      const days = Object.hasOwn(this.data[source], key) ? (source === "journals" ? 30 : 7) : 1;
      return age >= days * 86400000;
    }

    needsAutomatic(item, key) {
      this.useScholarKey(key);
      return !!(key && this.due("journals", journalName(item).toLowerCase())) || this.due("counts", doiKey(item));
    }

    journal(item) {
      const tags = this.data.journals[journalName(item).toLowerCase()];
      return Array.isArray(tags) ? tags.join("\t") : "";
    }

    citations(item) {
      const count = this.data.counts[doiKey(item)];
      // Zotero's custom column provider must return a string. Pad for numeric sorting.
      return Number.isSafeInteger(count) && count >= 0 ? String(count).padStart(16, "0") : "";
    }

    async fetchJournal(name, key, signal) {
      const url = new URL("https://www.easyscholar.cc/open/getPublicationRank");
      url.searchParams.set("secretKey", key);
      url.searchParams.set("publicationName", name);
      return journalTags(await this.request(url, signal));
    }

    async update(items, key, signal, onProgress = () => {}, { automatic = false } = {}) {
      this.useScholarKey(key);
      const journals = new Map();
      const dois = new Set();
      for (const item of items) {
        const name = journalName(item);
        const journal = name.toLowerCase();
        if (journal && key && !journals.has(journal) && (!automatic || this.due("journals", journal))) journals.set(journal, name);
        const doi = doiKey(item);
        if (doi && (!automatic || this.due("counts", doi))) dois.add(doi);
      }
      let done = 0;
      const total = journals.size + dois.size;
      onProgress({ done, total });
      const advance = () => onProgress({ done: ++done, total });
      const [journalResult, citationResult] = await Promise.all([
        this.lookup(journals, "journals", async name => {
          const tags = await this.fetchJournal(name, key, signal);
          return tags.length ? tags : undefined;
        }, signal, advance, automatic),
        this.lookup(Array.from(dois, doi => [doi, doi]), "counts", async doi => {
          const url = new URL("https://api.crossref.org/works/" + encodeURIComponent(doi));
          const message = (await this.request(url, signal))?.message;
          const count = message?.["is-referenced-by-count"];
          if (String(message?.DOI).toLowerCase() === doi && Number.isSafeInteger(count) && count >= 0) return count;
        }, signal, advance, automatic),
      ]);
      return { journals: journalResult, citations: citationResult };
    }

    async lookup(entries, source, query, signal, advance, automatic) {
      const result = { updated: 0, missing: 0, errors: 0, skipped: 0 };
      for (const [key, value] of entries) {
        if (signal?.aborted) break;
        try {
          const found = await query(value);
          if (signal?.aborted) break;
          this.data.checked[source][key] = Date.now();
          if (found === undefined) result.missing++;
          else { this.data[source][key] = found; result.updated++; }
        } catch (error) {
          if (signal?.aborted) break;
          result.errors++;
          result.issue ||= error.publicMessage || (error.status ? "HTTP " + error.status : "网络请求失败或超时");
          const blocked = error.stop || [401, 403, 429].includes(error.status);
          if (automatic || blocked) {
            this.retryAt[source] = Date.now() + Math.max(error.retryAfter || 0, blocked ? 900000 : 300000);
            break;
          }
        } finally {
          if (!signal?.aborted) advance();
        }
      }
      result.skipped = (entries.size ?? entries.length) - result.updated - result.missing - result.errors;
      return result;
    }
  }

  class AutoMetrics {
    constructor(app) { this.app = app; }

    schedule() {
      if (!this.app.alive || this.app.settings.get("autoMetrics") === false || this.paused || this.timer || this.job) return;
      this.timer = setTimeout(() => {
        this.timer = null;
        this.job = this.refresh().catch(error => Zotero.logError(error)).then(ran => {
          this.job = null;
          if (ran) this.schedule();
        });
      }, 220);
    }

    pause() {
      this.paused = true;
      clearTimeout(this.timer);
      this.timer = null;
      this.controller?.abort();
      return this.job;
    }

    resume() {
      this.paused = false;
      this.schedule();
    }

    configurationChanged() {
      if (this.app.settings.get("autoMetrics") !== false) this.schedule();
      else {
        clearTimeout(this.timer);
        this.timer = null;
        this.controller?.abort();
      }
    }

    async refresh() {
      const win = Zotero.getMainWindow();
      if (!win || !this.app.alive || this.app.settings.get("autoMetrics") === false) return false;
      const key = String(this.app.settings.get("easyScholarKey") || "").trim();
      const windows = Zotero.getMainWindows();
      const inGallery = win => this.app.libraryViews?.galleryMetricItems(win);
      const visible = visibleItems([win, ...windows.filter(other => other !== win)], inGallery);
      const items = visible.filter(item => this.app.metrics.needsAutomatic(item, key)).slice(0, 6);
      if (!items.length) return false;
      const controller = this.controller = new win.AbortController();
      try {
        const { journals, citations } = await this.app.metrics.update(items, key, controller.signal, undefined, { automatic:true });
        if (journals.updated || journals.missing || citations.updated || citations.missing) await this.app.saveMetrics().catch(error => Zotero.logError(error));
        if (this.app.alive && (journals.updated || citations.updated)) {
          const ids = new Set(items.map(item => item.id));
          if (journals.updated) {
            const publicationKeys = new Set(items.map(item => journalName(item).toLowerCase()).filter(Boolean));
            for (const item of visibleItems(Zotero.getMainWindows(), inGallery)) {
              if (publicationKeys.has(journalName(item).toLowerCase())) ids.add(item.id);
            }
          }
          await this.app.redrawItems([...ids]);
        }
        return true;
      } finally {
        this.controller = null;
      }
    }
  }

  function columns(metrics, pluginID, onRender = () => {}) {
    const render = (data, column, doc, citation) => {
      onRender();
      const cell = doc.createElement("span");
      cell.className = "cell " + column.className;
      if (!data) return cell;
      const tags = citation ? [Number(data).toLocaleString()] : data.split("\t");
      cell.title = citation ? "Crossref · " + tags[0] + " 次被引" : "EasyScholar · " + tags.join(" · ");
      cell.style.display = "inline-flex";
      cell.style.alignItems = "center";
      cell.style.gap = "4px";
      cell.style.overflow = "hidden";
      const colors = ["#4976ba", "#387c67", "#986327", "#7861ab"];
      for (const [index, tag] of tags.entries()) {
        const pill = doc.createElement("span");
        pill.textContent = tag;
        pill.style.cssText = "flex:none; border-radius:5px; padding:0 5px; line-height:1.35; "
          + "background:color-mix(in srgb, " + colors[(citation ? 1 : index) % colors.length]
          + " 23%, transparent); border:1px solid color-mix(in srgb, currentColor 14%, transparent);";
        cell.appendChild(pill);
      }
      return cell;
    };
    return [
      { pluginID, dataKey: "journal-metrics", label: "期刊标签", width: "280", dataProvider: item => metrics.journal(item),
        renderCell: (_index, data, column, _first, doc) => render(data, column, doc, false) },
      { pluginID, dataKey: "crossref-cited-by", label: "被引数", width: "105", sortReverse: true,
        dataProvider: item => metrics.citations(item),
        renderCell: (_index, data, column, _first, doc) => render(data, column, doc, true) },
    ];
  }

  return { Metrics, AutoMetrics, columns, doiKey, journalName, visibleItems };
});
