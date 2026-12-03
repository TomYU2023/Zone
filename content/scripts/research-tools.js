(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./core.js"));
  else root.ZoneResearchTools = factory(root.ZoneCore);
})(globalThis, function (C) {
  "use strict";
  const parseTags = text => [...new Set(String(text || "").split(/[,，;；\r\n]+/)
    .map(tag => tag.trim().replace(/^#+\s*/, "")).filter(Boolean).map(tag => "#" + tag))];

  function referenceRows(references) {
    return (Array.isArray(references) ? references : []).flatMap(ref => {
      if (!ref || typeof ref !== "object") return [];
      const doi = C.normalizeDOI(ref.DOI).toLowerCase();
      const text = clean(ref.unstructured) || [ref.author, ref.year, ref["article-title"], ref["volume-title"],
        ref["journal-title"], ref.volume, ref["first-page"]].map(clean).filter(Boolean).join(" · ");
      return text || doi ? [{ doi, text: text || doi }] : [];
    });
  }

  function pdfReferences(text) {
    const headings = [...text.matchAll(/^\s*(?:references|bibliography|参考文献)\s*$/gim)];
    if (!headings.length) return [];
    const tail = text.slice(headings.at(-1).index + headings.at(-1)[0].length)
      .split(/^\s*(?:appendix(?: [\w.]+)?|supplementary materials|附录)\s*$/im)[0];
    const numbered = tail.split(/^\s*(?:\[\d{1,3}\]|\d{1,3}[.)])\s+/m).slice(1);
    if (numbered.length >= 2) return numbered.slice(0, 250).map(text => ({ text: clean(text), doi: C.normalizeDOI(text).toLowerCase() }));
    const unique = new Map();
    for (const line of tail.split(/\r?\n/)) {
      const doi = C.normalizeDOI(line).toLowerCase();
      if (doi && !unique.has(doi)) unique.set(doi, { doi, text: clean(line) });
    }
    return [...unique.values()].slice(0, 250);
  }

  function clean(text) { return typeof text === "string" ? text.replace(/\s+/g, " ").trim() : ""; }

  function translationChunks(text) {
    const encoder = new TextEncoder();
    const chunks = [];
    let chunk = "", length = 0;
    for (const char of text) {
      const bytes = encoder.encode(char).byteLength;
      if (length + bytes > 500) {
        const boundary = chunk.lastIndexOf(" ") + 1;
        if (boundary > 200) {
          chunks.push(chunk.slice(0, boundary));
          chunk = chunk.slice(boundary);
          length = encoder.encode(chunk).byteLength;
        } else {
          chunks.push(chunk);
          chunk = "";
          length = 0;
        }
      }
      chunk += char;
      length += bytes;
    }
    if (chunk) chunks.push(chunk);
    return chunks;
  }

  function wordCitations(session, id) {
    const records = session?.citationsByItemID?.[id];
    if (!Array.isArray(records)) return "";
    return [...new Set(records.map(citation => clean(citation?.properties?.plainCitation)).filter(Boolean))].join(" · ");
  }

  class ResearchTools {
    constructor(app) {
      this.app = app;
      this.citationText = new Map();
      this.readerNodes = new Set();
      this.translations = new Map();
      this.readerHandlers = [
        ["renderToolbar", event => this.readerToolbar(event)],
        ["renderTextSelectionPopup", event => this.translationButton(event)],
      ];
    }

    columns() {
      const pluginID = this.app.id;
      return [
        { pluginID, dataKey: "hashtags", label: "#标签", width: "180",
          dataProvider: item => item.isRegularItem() ? item.getTags().map(tag => tag.tag).filter(tag => tag.startsWith("#")).join("\t") : "",
          renderCell: (_index, data, column, _first, doc) => {
            const cell = doc.createElement("span");
            cell.className = "cell " + column.className;
            if (!data) return cell;
            cell.title = data.replace(/\t/g, " · ");
            if (this.app.settings.get("tagBackgroundEnabled") === false) {
              cell.textContent = cell.title;
              return cell;
            }
            const pref = this.app.settings.get("tagBackground") || "#3979c6";
            const color = /^#[\da-f]{6}$/i.test(pref) ? pref : "#3979c6";
            cell.style.cssText = "display:inline-flex; align-items:center; gap:5px; overflow:hidden;";
            for (const tag of data.split("\t").slice(0, 25)) {
              const badge = doc.createElement("span");
              badge.textContent = tag;
              badge.style.cssText = "flex:none; border-radius:5px; padding:0 6px; line-height:1.35;"
                + "background:color-mix(in srgb," + color + " 24%, transparent);"
                + "outline:1px solid color-mix(in srgb," + color + " 24%, transparent); outline-offset:-1px;";
              cell.appendChild(badge);
            }
            return cell;
          } },
        { pluginID, dataKey: "reading-rating", label: "评级", width: "95", sortReverse: true,
          dataProvider: item => String(this.rating(item) || ""),
          renderCell: (_index, data, column, _first, doc) => {
            const cell = doc.createElement("span");
            cell.className = "cell " + column.className;
            if (/^[1-5]$/.test(data)) {
              cell.textContent = "★".repeat(Number(data)) + "☆".repeat(5 - Number(data));
              cell.title = data + " / 5";
            }
            return cell;
          } },
        { pluginID, dataKey: "word-citation", label: "Word 引用", width: "135",
          dataProvider: item => this.citationText.get(item.id) || "" },
      ];
    }

    start() {
      for (const [type, handler] of this.readerHandlers) Zotero.Reader.registerEventListener(type, handler, this.app.id);
      this.watchCitations();
    }

    stop() {
      clearTimeout(this.timer);
      clearTimeout(this.translateTimer);
      this.translations.clear();
      for (const [type, handler] of this.readerHandlers) Zotero.Reader.unregisterEventListener(type, handler);
      for (const node of this.readerNodes) node.remove();
      this.readerNodes.clear();
    }

    rating(item) {
      return item.isRegularItem() ? this.app.metrics?.data.ratings[item.libraryID + ":" + item.key] : 0;
    }

    async setRating(items, rating) {
      for (const item of items) {
        const key = item.libraryID + ":" + item.key;
        if (rating) this.app.metrics.data.ratings[key] = rating;
        else delete this.app.metrics.data.ratings[key];
      }
      await this.app.saveMetrics();
      await this.app.redrawItems(items.map(item => item.id));
    }

    async addTags(items) {
      const editable = items.filter(item => Zotero.Libraries.get(item.libraryID)?.editable);
      if (!editable.length) throw new Error("所选条目所在的文库不可写。");
      const input = { value: "" };
      if (!Services.prompt.prompt(Zotero.getMainWindow(), "Zone · #标签", "输入标签，多个标签用逗号隔开", input, null, {})) return;
      const tags = parseTags(input.value);
      if (!tags.length) return;
      await Zotero.DB.executeTransaction(async () => {
        for (const item of editable) {
          for (const tag of tags) item.addTag(tag);
          await item.save();
        }
      });
      if (editable.length < items.length) this.app.alert("已更新可编辑条目的标签。其余条目所在的文库不可写。");
    }

    wordSession() {
      const integration = Zotero.Integration;
      const active = integration?.currentSession;
      const isWord = session => /^(?:WinWord|MacWord(?:2008|2016)?)$/.test(session?.agent || "");
      if (isWord(active)) return active;
      const sessions = Object.values(integration?.sessions || {}).filter(isWord);
      return sessions.length === 1 ? sessions[0] : null;
    }

    watchCitations() {
      const tick = async () => {
        if (!this.app.alive) return;
        try {
          const session = this.wordSession();
          const next = new Map();
          for (const id of Object.keys(session?.citationsByItemID || {})) {
            const citation = wordCitations(session, id);
            if (citation && Number.isSafeInteger(Number(id))) next.set(Number(id), citation);
          }
          const changed = [...new Set([...this.citationText.keys(), ...next.keys()])]
            .filter(id => this.citationText.get(id) !== next.get(id));
          this.citationText = next;
          if (changed.length) await this.app.redrawItems(changed);
        } catch (error) { Zotero.logError(error); }
        finally { if (this.app.alive) this.timer = setTimeout(tick, 2500); }
      };
      this.timer = setTimeout(tick, 0);
    }

    async citeInWord(items) {
      if (!items.length) return;
      const integration = Zotero.Integration;
      if (this.citing || (integration.currentWindow && !integration.currentWindow.closed)) {
        throw new Error("请先完成 Word 中正在进行的 Zotero 引用。");
      }
      const nativeDialog = integration.displayDialog;
      const native = function (url, options, io, ...args) {
        if (url.endsWith("/citationDialog.xhtml") && Array.isArray(io?.citation?.citationItems)) {
          const already = new Set(io.citation.citationItems.map(record => String(record.id)));
          for (const item of items) {
            if (!already.has(String(item.id))) io.citation.citationItems.push({ id: item.id });
          }
        }
        return nativeDialog.call(this, url, options, io, ...args);
      };
      this.citing = true;
      integration.displayDialog = native;
      try {
        await integration.execCommand(Zotero.isWin ? "WinWord" : "MacWord", "addEditCitation");
      } finally {
        if (integration.displayDialog === native) integration.displayDialog = nativeDialog;
        this.citing = false;
      }
    }

    openList(type, item) {
      const dialog = Zotero.getMainWindow().openDialog("chrome://zone/content/research.xhtml", "",
        "chrome,centerscreen,resizable,width=780,height=640", { tools: this, type, item });
      this.app.windows.add(dialog);
    }

    addReaderNode(append, node) {
      for (const old of this.readerNodes) if (!old.isConnected) this.readerNodes.delete(old);
      append(node);
      this.readerNodes.add(node);
    }

    readerToolbar({ reader, doc, append }) {
      const item = this.app.parentItems([Zotero.Items.get(reader.itemID)])[0];
      if (!item) return;
      const wrap = doc.createElement("span");
      wrap.dataset.zoneReader = "tools";
      for (const [label, run] of [["参考文献", () => this.openList("references", item)],
        ["引至 Word", () => this.citeInWord([item])]]) {
        const button = doc.createElement("button");
        button.textContent = label;
        button.className = "toolbar-button";
        button.addEventListener("click", () => Promise.resolve().then(run).catch(error => this.app.alert(error.message)));
        wrap.appendChild(button);
      }
      this.addReaderNode(append, wrap);
    }

    translationButton({ doc, params, append }) {
      const text = clean(params?.annotation?.text);
      if (!text) return;
      const container = doc.createElement("div");
      container.dataset.zoneReader = "translate";
      const button = doc.createElement("button");
      const output = doc.createElement("div");
      output.setAttribute("role", "status");
      output.style.cssText = "white-space:pre-wrap; max-height:10em; overflow:auto; padding:4px; user-select:text;";
      button.textContent = "Zone · 翻译选区";
      button.title = "点击后将所选文字发送给 MyMemory";
      const run = async () => {
        if (!this.app.alive || !container.isConnected || button.disabled) return;
        button.disabled = true;
        output.textContent = "正在翻译…";
        try {
          output.textContent = await this.translate(text);
          button.hidden = true;
        } catch (error) {
          output.textContent = error.message;
          button.textContent = "重试翻译";
          button.hidden = false;
        }
        finally { button.disabled = false; }
      };
      button.addEventListener("click", run);
      container.append(output, button);
      this.addReaderNode(append, container);
      const automatic = this.app.settings.get("autoTranslate") !== false;
      button.hidden = automatic;
      clearTimeout(this.translateTimer);
      if (automatic) {
        output.textContent = "Zone · 正在准备翻译…";
        this.translateTimer = setTimeout(run, 450);
      }
    }

    async requestJSON(url) {
      const win = Zotero.getMainWindow();
      const response = await win.fetch(url.href, {
        credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
        signal: win.AbortSignal.timeout(12000),
      }).catch(() => { throw new Error("服务暂不可访问，请检查网络后重试。"); });
      if (response.status === 404 && url.hostname === "api.crossref.org") return null;
      if (!response.ok) throw new Error("服务返回 HTTP " + response.status);
      return response.json().catch(() => { throw new Error("服务未返回可读取的数据。"); });
    }

    async translate(text) {
      if (text.length > 4500) throw new Error("选区太长，请分段选中后再翻译。");
      const from = this.app.settings.get("translateFrom") || "en";
      const to = this.app.settings.get("translateTo") || "zh-CN";
      if (from === to) throw new Error("请在 Zone 设置中选择不同的原文语言和译文语言。");
      const key = JSON.stringify([from, to, text]);
      if (this.translations.has(key)) return this.translations.get(key);
      const job = (async () => {
        const translated = [];
        for (const chunk of translationChunks(text)) {
          const url = new URL("https://api.mymemory.translated.net/get");
          url.searchParams.set("q", chunk);
          url.searchParams.set("langpair", from + "|" + to);
          const data = await this.requestJSON(url);
          const value = data?.responseData?.translatedText;
          if (Number(data?.responseStatus) !== 200 || typeof value !== "string" || !value.trim()) {
            throw new Error("翻译服务未返回结果，或免费额度已用完。");
          }
          translated.push(value.trim());
        }
        return translated.join(" ");
      })();
      if (this.translations.size >= 80) this.translations.delete(this.translations.keys().next().value);
      this.translations.set(key, job);
      try { return await job; }
      catch (error) { this.translations.delete(key); throw error; }
    }

    async references(item) {
      const doi = ZoneBibliometrics.doiKey(item);
      let error;
      if (doi) {
        try {
          const msg = (await this.requestJSON(new URL("https://api.crossref.org/works/" + encodeURIComponent(doi))))?.message;
          if (C.normalizeDOI(msg?.DOI).toLowerCase() === doi) {
            const rows = referenceRows(msg.reference);
            if (rows.length) return { source: "Crossref", rows };
          }
        } catch (failure) { error = failure; }
      }
      const attachment = await item.getBestAttachment();
      if (attachment?.isPDFAttachment()) {
        const cache = Zotero.Fulltext.getItemCacheFile(attachment).path;
        if (await IOUtils.exists(cache) && (await IOUtils.stat(cache)).size <= 5 * 1024 * 1024) {
          const rows = pdfReferences(await IOUtils.readUTF8(cache));
          if (rows.length) return { source: "本机 PDF 索引", rows };
        }
      }
      if (error) throw error;
      return { source: "", rows: [] };
    }

    async importReference(doi, source) {
      if (!Zotero.Libraries.get(source.libraryID)?.editable) throw new Error("来源条目所在的文库不可写。");
      const search = new Zotero.Search();
      search.libraryID = source.libraryID;
      search.addCondition("DOI", "is", doi);
      const ids = await search.search();
      let item = ids.length ? Zotero.Items.get(ids[0]) : null;
      if (!item) {
        const translate = new Zotero.Translate.Search();
        translate.setIdentifier({ DOI: doi });
        const translators = await translate.getTranslators();
        if (!translators.length) throw new Error("未找到可导入的 DOI 记录。");
        translate.setTranslator(translators);
        [item] = (await translate.translate({ libraryID: source.libraryID,
          collections: source.getCollections(), saveAttachments: false })) || [];
      }
      if (!item) throw new Error("未找到可导入的 DOI 记录。");
      if (item.id !== source.id) {
        await Zotero.DB.executeTransaction(async () => {
          if (source.addRelatedItem(item)) await source.save();
          if (item.addRelatedItem(source)) await item.save();
        });
      }
      return item;
    }
  }

  return { ResearchTools, parseTags, referenceRows, pdfReferences, translationChunks, wordCitations };
});
