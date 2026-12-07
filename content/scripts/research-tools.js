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
    const headings = [...String(text || "").matchAll(/^[\t ]*(?:\d+(?:\.\d+)*[.\t ]+)?(?:references(?: and notes)?|bibliography|literature cited|参考文献)[\t ]*[:：]?[\t ]*$/gim)];
    if (!headings.length) return [];
    const tail = text.slice(headings.at(-1).index + headings.at(-1)[0].length)
      .split(/(?:^|\f)[\t ]*(?:appendix(?: [\w.]+)?|supplement(?:ary materials)?|acknowledg(?:e)?ments|this article has been cited by|cited by|附录|致谢)\s*[:：]?[\t ]*$/im)[0]
      .replace(/^.*(?:Downloaded (?:by|from) |Wiley Online Library Terms and Conditions).*$/gim, "")
      .replace(/`{2,3}([^'\r\n]+)''/g, "“$1”")
      .replace(/>(?=(?:18|19|20)\d{2}[a-z]?\))/gi, "(");
    const numbered = [...tail.matchAll(/^[\t ]*(?:\[\d{1,3}\]|\d{1,3}[.)])[\t ]+(?=[\p{L}])/gmu)];
    const humanName = String.raw`\p{Lu}[\p{L}'’\u2010–-]+(?:[ -]\p{Lu}[\p{L}'’\u2010–-]+){0,3}`;
    const initials = String.raw`(?:\p{Lu}\.[ \t]*){1,5}`;
    // Some PDF text layers put the entire bibliography on a single line.
    const authorYear = new RegExp(String.raw`(?:^|(?<=[.!?。])\s+|\n+)(?=${humanName},\s*${initials}[^()\f]{0,260}\((?:18|19|20)\d{2}[a-z]?\))`, "gmu");
    const unnumbered = [...tail.matchAll(authorYear)];
    const starts = numbered.length ? numbered.map(m => ({ at:m.index, content:m.index + m[0].length }))
      : unnumbered.map(m => ({ at:m.index, content:m.index + m[0].length }));
    const unique = new Map();
    const add = value => {
      // A citation paragraph can be followed by page headers or publisher notices.
      const reference = clean(value.split(/\r?\n\s*\r?\n|\f|\r?\n[\t ]*\d{1,4}[\t ]*(?=\r?$)/m)[0]);
      const doi = C.normalizeDOI(reference).toLowerCase();
      if (reference && !unique.has(doi || reference)) unique.set(doi || reference, { text:reference, doi });
    };
    if (starts.length) {
      for (const [i,start] of starts.slice(0,250).entries()) add(tail.slice(start.content, starts[i + 1]?.at));
    } else {
      for (const line of tail.split(/\r?\n/)) if (C.normalizeDOI(line)) add(line);
    }
    return [...unique.values()].slice(0,250);
  }

  function clean(text) { return typeof text === "string" ? text.replace(/\s+/g, " ").trim() : ""; }

  function translationChunks(text, maxBytes = 500) {
    const encoder = new TextEncoder();
    const chunks = [];
    let chunk = "", length = 0;
    for (const char of text) {
      const bytes = encoder.encode(char).byteLength;
      if (length + bytes > maxBytes) {
        const boundary = chunk.lastIndexOf(" ") + 1;
        if (boundary > maxBytes * .4) {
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
      this.windowHandlers = new Map();
      this.wordDrop = new ZoneWordDrop.WordDrop();
      this.wordSignature = "";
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
          dataProvider: item => item.isRegularItem() ? `${this.rating(item) || 0}\t${item.id}` : "",
          renderCell: (_index, data, column, _first, doc) => {
            const cell = doc.createElement("span");
            cell.className = "cell " + column.className;
            if (!data) return cell;
            const [rating, id] = data.split("\t").map(Number);
            cell.style.cssText = "display:inline-flex;align-items:center;gap:1px;white-space:nowrap;";
            cell.title = rating ? rating + " / 5 · 再点同一星可清除" : "点击星级设置评级";
            for (let star = 1; star <= 5; star++) {
              const button = doc.createElement("button");
              button.type = "button";
              button.tabIndex = -1;
              button.textContent = star <= rating ? "★" : "☆";
              button.setAttribute("aria-label", star === rating ? "清除评级" : "设为 " + star + " 星");
              button.style.cssText = "appearance:none;padding:0;min-width:15px;min-height:18px;border:0;"
                + "background:none;cursor:pointer;font:inherit;font-size:14px;line-height:1;"
                + (star <= rating ? "color:#c58b19;" : "color:currentColor;opacity:.62;");
              for (const type of ["pointerdown", "mousedown"]) button.addEventListener(type, event => event.stopPropagation());
              button.addEventListener("click", event => {
                event.preventDefault();
                event.stopPropagation();
                const item = Zotero.Items.get(id);
                if (item) void this.setRating([item], star === rating ? 0 : star).catch(error => this.app.alert(error.message));
              });
              cell.appendChild(button);
            }
            return cell;
          } },
        { pluginID, dataKey: "word-citation", label: "Word 引用", width: "135",
          dataProvider: item => item.isRegularItem() ? `${this.citationText.get(item.id) || ""}\t${item.id}` : "",
          renderCell: (_index, data, column, _first, doc) => this.wordCell(data, column, doc) },
      ];
    }

    start() {
      for (const [type, handler] of this.readerHandlers) Zotero.Reader.registerEventListener(type, handler, this.app.id);
      for (const reader of Zotero.Reader._readers || []) this.restoreReaderToolbar(reader);
      this.readerTabsObserver = Zotero.Notifier.registerObserver({
        notify:(event, _type, ids) => {
          if (event !== "select") return;
          for (const id of ids) this.restoreReaderToolbar(Zotero.Reader.getByTabID(id));
        },
      }, ["tab"], "zone-reader-toolbar");
      for (const win of Zotero.getMainWindows()) this.attachWindow(win);
      this.watchCitations();
    }

    stop() {
      clearTimeout(this.timer);
      clearTimeout(this.translateTimer);
      if (this.readerTabsObserver) Zotero.Notifier.unregisterObserver(this.readerTabsObserver);
      this.translations.clear();
      this.wordDrop.close();
      for (const [type, handler] of this.readerHandlers) Zotero.Reader.unregisterEventListener(type, handler);
      for (const node of this.readerNodes) node.remove();
      this.readerNodes.clear();
      for (const win of this.windowHandlers.keys()) this.detachWindow(win);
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

    wordSessions() {
      const integration = Zotero.Integration;
      const active = integration?.currentSession;
      const records = new Map(Object.entries(integration?.sessions || {}));
      const isWord = session => /^(?:WinWord|MacWord(?:16|2008|2016)?)$/.test(session?.agent || "");
      if (isWord(active) && !Array.from(records.values()).includes(active)) records.set("active", active);
      return [...records].filter(([, value]) => isWord(value)).map(([key, session], index) => ({
        key, session, active:session === active,
        label:clean(session._doc?.title || session._doc?.name || session.documentName) || `Word 文档 ${index + 1}`,
      }));
    }

    wordSession() {
      const sessions = this.wordSessions();
      return sessions.find(record => record.active)?.session || (sessions.length === 1 ? sessions[0].session : null);
    }

    wordItems(session) {
      const list = [];
      for (const id of Object.keys(session?.citationsByItemID || {})) {
        if (!/^\d+$/.test(id)) continue;
        const item = Zotero.Items.get(Number(id));
        if (item?.isRegularItem() && !item.deleted) list.push(item);
      }
      return list;
    }

    async saveWordCollection(record) {
      const items = this.wordItems(record.session).filter(item => item.libraryID === Zotero.Libraries.userLibraryID);
      if (!items.length) throw new Error("该会话没有可加入个人文库分类的条目。");
      const input = { value:record.label + " · 已引文献" };
      if (!Services.prompt.prompt(Zotero.getMainWindow(), "Zone · 保存已引分类", "输入新分类名称", input, null, {}) || !input.value.trim()) return;
      const collection = new Zotero.Collection();
      collection.libraryID = Zotero.Libraries.userLibraryID;
      collection.name = input.value.trim();
      await Zotero.DB.executeTransaction(async () => {
        await collection.save();
        for (const item of items) {
          item.addToCollection(collection.id);
          await item.save();
        }
      });
      return collection;
    }

    attachWindow(win) {
      if (!win || this.windowHandlers.has(win)) return;
      const listener = event => {
        if (!this.app.alive || this.app.settings.get("wordShortcut") === false || event.defaultPrevented
          || event.key !== "'" || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.repeat) return;
        if (event.composedPath().some(node => node.matches?.("input, textarea, textbox, [contenteditable]:not([contenteditable='false'])"))) return;
        const tabs = win.Zotero_Tabs;
        const selectedReader = tabs?.selectedID && Zotero.Reader.getByTabID?.(tabs.selectedID);
        const items = selectedReader ? this.app.parentItems([Zotero.Items.get(selectedReader.itemID)])
          : this.app.parentItems(win.ZoteroPane?.getSelectedItems() || []);
        if (!items.length || (!selectedReader && tabs?.selectedType && tabs.selectedType !== "library")) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        void this.citeInWord(items).catch(error => this.app.alert(error.message));
      };
      let draggedIDs = [];
      const drag = event => {
        draggedIDs = [];
        if (!this.app.alive || this.app.settings.get("wordDrag") === false ||
          !event.dataTransfer?.types.includes("zotero/item")) return;
        try {
          if (this.wordDrop.hasWordWindow()) draggedIDs = ZoneWordDrop.prepareWordDrag(event, Zotero);
        } catch (error) { Zotero.logError(error); }
      };
      const drop = event => {
        const ids = draggedIDs;
        draggedIDs = [];
        this.citeWordDrop(ids, event.dataTransfer);
      };
      win.addEventListener("keydown", listener, true);
      win.addEventListener("dragstart", drag);
      win.addEventListener("dragend", drop);
      this.windowHandlers.set(win, { listener, drag, drop });
    }

    detachWindow(win) {
      const handler = this.windowHandlers.get(win);
      if (handler) {
        win.removeEventListener("keydown", handler.listener, true);
        win.removeEventListener("dragstart", handler.drag);
        win.removeEventListener("dragend", handler.drop);
      }
      this.windowHandlers.delete(win);
    }

    citeWordDrop(ids, transfer) {
      if (!ids.length || !this.app.alive) return;
      try {
        if (this.wordDrop.canCite(transfer)) {
          void this.citeInWord(Zotero.Items.get(ids), { autoAccept:true }).catch(error => this.app.alert(error.message));
        }
      } catch (error) { Zotero.logError(error); }
    }

    wordCell(data, column, doc) {
      const cell = doc.createElement("span");
      cell.className = "cell " + column.className;
      if (!data) return cell;
      const [citation, id] = data.split("\t");
      cell.style.cssText = "display:inline-flex;align-items:center;gap:4px;white-space:nowrap;overflow:hidden;";
      if (this.app.settings.get("wordDrag") !== false && this.wordDrop.initialize()) {
        const handle = doc.createElement("img");
        handle.src = "chrome://zone/content/icons/word.svg";
        handle.alt = "";
        handle.width = 14;
        handle.height = 14;
        handle.draggable = false;
        cell.draggable = true;
        cell.title = "拖到桌面 Word 正文，插入可编辑的 Zotero 引用";
        cell.style.cursor = "grab";
        handle.title = "拖到桌面 Word 正文，按当前光标位置插入 Zotero 引用";
        handle.style.cssText = "flex:none;cursor:grab;";
        let ids = [];
        cell.addEventListener("dragstart", event => {
          const owner = doc.defaultView;
          const selection = owner.ZoteroPane?.getSelectedItems() || [];
          ids = (selection.some(item => item.id === Number(id)) ? this.app.parentItems(selection) : [Zotero.Items.get(Number(id))])
            .filter(Boolean).map(item => item.id);
          if (!event.dataTransfer || !ids.length) { event.preventDefault(); return; }
          event.stopImmediatePropagation();
          event.dataTransfer.clearData();
          event.dataTransfer.setData("application/x-zone-word-cite", ids.join(","));
          event.dataTransfer.effectAllowed = "copy";
        });
        cell.addEventListener("dragend", event => {
          event.stopImmediatePropagation();
          const selected = ids;
          ids = [];
          this.citeWordDrop(selected, event.dataTransfer);
        });
        cell.appendChild(handle);
      }
      const text = doc.createElement("span");
      text.textContent = citation;
      text.title = citation;
      text.style.cssText = "overflow:hidden;text-overflow:ellipsis;";
      cell.appendChild(text);
      return cell;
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
          const documents = JSON.stringify(this.wordSessions().map(record => [record.key, record.label, Object.keys(record.session.citationsByItemID || {}).length]));
          if (documents !== this.wordSignature) {
            this.wordSignature = documents;
            this.app.workflow?.renderAllFavorites();
          }
        } catch (error) { Zotero.logError(error); }
        finally { if (this.app.alive) this.timer = setTimeout(tick, 2500); }
      };
      this.timer = setTimeout(tick, 0);
    }

    async citeInWord(items, { autoAccept = false } = {}) {
      items = this.app.parentItems(items);
      if (!items.length) return;
      if (!Zotero.isWin && !Zotero.isMac) throw new Error("请使用桌面 Microsoft Word。");
      const integration = Zotero.Integration;
      if (this.citing || integration.currentDoc || (integration.currentWindow && !integration.currentWindow.closed)) {
        throw new Error("请先完成 Word 中正在进行的 Zotero 引用。");
      }
      const nativeDialog = integration.displayDialog;
      const native = function (url, options, io, ...args) {
        if (url.endsWith("/citationDialog.xhtml") && Array.isArray(io?.citation?.citationItems)) {
          const already = new Set(io.citation.citationItems.map(record => String(record.id)));
          for (const item of items) {
            if (!already.has(String(item.id))) io.citation.citationItems.push({ id: item.id });
          }
          if (autoAccept && typeof io.accept === "function") {
            io.accept();
            return;
          }
        }
        return nativeDialog.call(this, url, options, io, ...args);
      };
      this.citing = true;
      integration.displayDialog = native;
      try {
        // These are the Word command protocol versions expected by Zotero 10.
        const [agent, templateVersion] = Zotero.isWin ? ["WinWord", 1] : ["MacWord16", 2];
        // Word's getActiveDocument() passes null to a wrapper that expects a string.
        // A non-path document identifier lets the native bridge fall back to the active document.
        const documentID = Zotero.isWin ? "Zone:ActiveWordDocument" : undefined;
        await integration.execCommand(agent, autoAccept ? "addCitation" : "addEditCitation", documentID, templateVersion);
      } finally {
        if (integration.displayDialog === native) integration.displayDialog = nativeDialog;
        this.citing = false;
      }
    }

    openList(type, item, initial = "") {
      const dialog = Zotero.getMainWindow().openDialog("chrome://zone/content/research.xhtml", "",
        "chrome,centerscreen,resizable,width=780,height=640", { tools: this, type, item, initial });
      this.app.windows.add(dialog);
    }

    addReaderNode(append, node) {
      for (const old of this.readerNodes) if (!old.isConnected) this.readerNodes.delete(old);
      append(node);
      this.readerNodes.add(node);
    }

    restoreReaderToolbar(reader) {
      if (!reader) return;
      void Promise.resolve(reader._initPromise).then(() => {
        const doc = reader._iframeWindow?.document;
        if (!this.app.alive || !doc || doc.querySelector('[data-zone-reader="tools"]')) return;
        const end = doc.querySelector("#reader-ui .toolbar > .end");
        if (!end) return;
        this.app.readerEnhancements?.toolbarHandler({ reader, doc });
        this.readerToolbar({ reader, doc, restored:true, append:node => end.prepend(node) });
      }).catch(error => Zotero.logError(error));
    }

    activePDFReader(win = Zotero.getMainWindow()) {
      const reader = Zotero.Reader.getByTabID(win?.Zotero_Tabs?.selectedID);
      return reader?._iframeWindow?.document && Zotero.Items.get(reader.itemID)?.isPDFAttachment() ? reader : null;
    }

    readerToolbar({ reader, doc, append, restored = false }) {
      const attachment = Zotero.Items.get(reader.itemID);
      const item = this.app.parentItems([attachment])[0];
      if (!item && !attachment?.isPDFAttachment()) return;
      const wrap = doc.createElement("span");
      wrap.dataset.zoneReader = "tools";
      if (restored) wrap.dataset.zoneRestored = "";
      else doc.querySelector('[data-zone-reader="tools"][data-zone-restored]')?.remove();
      const compact = doc.createElement("button");
      compact.type = "button";
      compact.className = "toolbar-button zone-tool-more";
      compact.textContent = "⋯";
      compact.title = "Zone 阅读工具";
      compact.setAttribute("aria-label", compact.title);
      compact.setAttribute("aria-expanded", "false");
      const actions = doc.createElement("span");
      actions.className = "zone-tool-actions";
      const hideMenu = () => {
        if (actions.matches(":popover-open")) actions.hidePopover();
        actions.removeAttribute("popover");
        compact.setAttribute("aria-expanded", "false");
      };
      compact.addEventListener("click", () => {
        if (actions.matches(":popover-open")) { hideMenu(); return; }
        const rect = compact.getBoundingClientRect();
        const { innerWidth, innerHeight } = doc.defaultView;
        actions.style.setProperty("--zone-tools-inline", Math.max(8, innerWidth - rect.right) + "px");
        actions.style.setProperty("--zone-tools-top", Math.min(rect.bottom + 6, Math.max(8, innerHeight - 180)) + "px");
        actions.setAttribute("popover", "auto");
        actions.showPopover();
        compact.setAttribute("aria-expanded", "true");
      });
      actions.addEventListener("toggle", event => {
        if (event.newState === "closed" && !actions.matches(":popover-open")) hideMenu();
      });
      const primary = doc.createElement("span");
      primary.className = "zone-tool-primary";
      wrap.append(compact, actions, primary);
      const entries = [];
      if (item) entries.push(["Reference", "M4 4h5a3 3 0 0 1 3 3v13a3 3 0 0 0-3-3H4zm16 0h-5a3 3 0 0 0-3 3v13a3 3 0 0 1 3-3h5z",
        button => this.app.referencePane.toggleReader(reader, button)], ["插入到 Word", "M3 4h18v16H3z M6 8l2.4 8 3.6-6 3.6 6L18 8",
        () => this.citeInWord([item])]);
      if (attachment?.isPDFAttachment()) entries.push(["全文对照翻译", "M3 5h18v14H3z M12 5v14 M6 9h3 M6 12h3 M15 9h3 M15 12h3 M15 15h3",
        () => this.app.documentTranslation.toggle(reader, doc), true], ["提取 PDF 全文图表", "M3 4h18v16H3z M3 15l5-5 4 4 3-3 6 6 M15 7h3",
        () => this.app.documentTranslation.figures(reader, doc), true]);
      compact.hidden = !item;
      for (const [label, path, run, pinned] of entries) {
        const button = doc.createElement("button");
        button.type = "button";
        button.title = label;
        button.setAttribute("aria-label", label);
        button.className = "toolbar-button zone-tool-icon";
        const icon = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
        icon.setAttribute("viewBox", "0 0 24 24");
        icon.setAttribute("width", "17"); icon.setAttribute("height", "17");
        icon.setAttribute("aria-hidden", "true");
        const line = doc.createElementNS(icon.namespaceURI, "path");
        line.setAttribute("d", path);
        line.setAttribute("fill", "none"); line.setAttribute("stroke", "currentColor");
        line.setAttribute("stroke-width", "1.7"); line.setAttribute("stroke-linejoin", "round");
        const caption = doc.createElement("span");
        caption.textContent = label;
        icon.append(line); button.append(icon, caption);
        button.addEventListener("click", () => {
          const anchor = actions.matches(":popover-open") ? compact : button;
          hideMenu();
          Promise.resolve().then(() => run(anchor)).catch(error => this.app.alert(error.message));
        });
        (pinned ? primary : actions).appendChild(button);
      }
      this.addReaderNode(append, wrap);
    }

    translationButton({ reader, doc, params, append }) {
      if (!clean(params?.annotation?.text)) return;
      const container = doc.createElement("div");
      container.dataset.zoneReader = "translate";
      const button = doc.createElement("button");
      const output = doc.createElement("div");
      output.setAttribute("role", "status");
      output.className = "zone-selection-result";
      const automatic = this.app.settings.get("autoTranslate") !== false;
      button.className = "zone-selection-action";
      button.textContent = "翻译选区";
      button.title = "点击后将所选文字发送给当前翻译器";
      const run = async () => {
        if (!this.app.alive || !container.isConnected || button.disabled) return;
        button.disabled = true;
        output.textContent = "正在翻译…";
        try {
          const text = await this.app.documentTranslation.selection(reader, params.annotation);
          if (!container.isConnected) return;
          output.textContent = text ? await this.translate(text, { itemID:reader.itemID }) : "选区里没有识别到正文。";
          button.remove();
        } catch (error) {
          output.textContent = error.message;
          if (!automatic) button.textContent = "重试翻译";
        }
        finally { button.disabled = false; }
      };
      button.addEventListener("click", run);
      if (!automatic) container.append(output, button);
      else container.append(output);
      this.addReaderNode(append, container);
      clearTimeout(this.translateTimer);
      if (automatic) {
        output.textContent = "正在准备翻译…";
        this.translateTimer = setTimeout(run, 450);
      }
    }

    async requestJSON(url, options = {}) {
      const win = Zotero.getMainWindow();
      const response = await win.fetch(url.href, {
        credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
        signal: win.AbortSignal.timeout(12000), ...options,
      }).catch(() => {
        throw Object.assign(new Error("服务暂不可访问，请检查网络后重试。"), { unavailable:true });
      });
      if (response.status === 404 && url.hostname === "api.crossref.org") return null;
      if (response.status === 429) {
        const error = new Error("翻译或数据服务达到请求限额（429）。");
        const header = response.headers?.get("Retry-After");
        error.retryAt = Date.now() + (Number(header) > 0 ? Number(header) * 1000 : 60000);
        if (header && Number.isNaN(Number(header))) error.retryAt = Math.max(error.retryAt, Date.parse(header) || 0);
        throw error;
      }
      if (!response.ok) throw Object.assign(new Error("服务返回 HTTP " + response.status), {
        unavailable:response.status === 403 || response.status >= 500,
      });
      return response.json().catch(() => { throw new Error("服务未返回可读取的数据。"); });
    }

    translationProvider(provider = this.app.settings.get("fullTextProvider")) {
      return ["translate", "mymemory", "libretranslate"].includes(provider) ? provider : "google";
    }

    async translate(text, { provider, itemID, alignment = false } = {}) {
      if (text.length > 4500) throw new Error("选区太长，请分段选中后再翻译。");
      const from = this.app.settings.get("translateFrom") || "en";
      const to = this.app.settings.get("translateTo") || "zh-CN";
      if (from === to) throw new Error("请在 Zone 设置中选择不同的原文语言和译文语言。");
      const engine = this.translationProvider(provider);
      const endpoint = this.app.settings.get("libreTranslateURL") || "http://127.0.0.1:5000";
      const key = JSON.stringify([engine, engine === "libretranslate" ? endpoint : "", from, to, text, alignment]);
      if (this.translations.has(key)) return this.translations.get(key);
      const providerKey = engine === "libretranslate" ? endpoint : engine;
      this.translationCooldown ||= new Map();
      const until = this.translationCooldown.get(providerKey) || 0;
      const freeFallback = async () => {
        try { return await this.translate(text, { provider:"mymemory", itemID, alignment }); }
        catch { throw new Error("Google 和 MyMemory 暂不可用。可检查网络、稍后续译，或在设置中更换翻译器。"); }
      };
      if (Date.now() < until) {
        if (engine === "google") return freeFallback();
        throw new Error("该翻译服务已限流。请等待 " + Math.ceil((until - Date.now()) / 1000) + " 秒，或切换翻译器。");
      }
      const job = (async () => {
        if (engine === "translate") {
          const bridge = Zotero.PDFTranslate?.api;
          if (typeof bridge?.translate !== "function") throw new Error("请启用 Translate for Zotero，或切换翻译器。");
          const task = await bridge.translate(text, { pluginID:this.app.id, itemID, langfrom:from, langto:to });
          if (!task?.result?.trim()) throw new Error("Translate for Zotero 未返回译文，请检查它的引擎和额度。");
          return task.result.trim();
        }
        if (engine === "libretranslate") {
          let url;
          try { url = new URL(endpoint.trim()); } catch { throw new Error("请在 Zone 设置中填写 LibreTranslate 地址。"); }
          const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
          if (url.username || url.password || (url.protocol !== "https:" && !(local && url.protocol === "http:"))) {
            throw new Error("LibreTranslate 请使用 HTTPS 或本机地址。");
          }
          const path = url.pathname.replace(/\/+$/, "");
          url.pathname = path.endsWith("/translate") ? path : path + "/translate";
          const language = code => code.startsWith("zh-") ? "zh" : code.split("-")[0];
          const data = await this.requestJSON(url, { method:"POST", headers:{"Content-Type":"application/json"},
            body:JSON.stringify({ q:text, source:language(from), target:language(to), format:"text" }) });
          if (!data?.translatedText?.trim()) throw new Error("LibreTranslate 未返回译文，请检查本机语言模型。");
          return data.translatedText.trim();
        }
        const translated = [];
        if (engine === "google") {
          const segments = [];
          for (const chunk of translationChunks(text, 1600)) {
            const url = new URL("https://translate.googleapis.com/translate_a/single");
            url.searchParams.set("client", "gtx");
            url.searchParams.set("sl", from);
            url.searchParams.set("tl", to);
            url.searchParams.set("dt", "t");
            url.searchParams.set("q", chunk);
            const data = await this.requestJSON(url);
            const pairs = Array.isArray(data?.[0]) ? data[0].filter(segment => typeof segment?.[0] === "string") : [];
            const value = pairs.map(segment => segment[0]).join("").trim();
            if (!value) throw new Error("Google 翻译未返回译文，可在 Zone 设置中切换翻译器。");
            if (alignment) {
              if (segments.length) segments[segments.length - 1].text += " ";
              for (const [target, source] of pairs) segments.push({ text:target, source });
            }
            translated.push(value);
          }
          const textResult = translated.join(" ");
          return alignment ? { text:textResult, segments } : textResult;
        }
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
      const cached = job.catch(error => {
        const limited = error.retryAt || /\b429\b/.test(error.message);
        if (limited) this.translationCooldown.set(providerKey, error.retryAt || Date.now() + 60000);
        if (engine === "google" && (limited || error.unavailable)) return freeFallback();
        if (limited) throw new Error("翻译服务已限流（429）。可以等待恢复，或切换翻译器。");
        throw error;
      });
      this.translations.set(key, cached);
      try { return await cached; }
      catch (error) {
        if (this.translations.get(key) === cached) this.translations.delete(key);
        throw error;
      }
    }

    async localReferences(item) {
      const attachment = await item.getBestAttachment();
      if (attachment?.isPDFAttachment()) {
        const cache = Zotero.Fulltext.getItemCacheFile(attachment).path;
        if (await IOUtils.exists(cache) && (await IOUtils.stat(cache)).size <= 5 * 1024 * 1024) {
          return pdfReferences(await IOUtils.readUTF8(cache));
        }
      }
      return [];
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
      const rows = await this.localReferences(item);
      if (rows.length) return { source:"本机 PDF 索引", rows };
      if (error) throw error;
      return { source: "", rows: [] };
    }

    async importReference(doi, source, targetCollection) {
      this.referenceImports ||= new Map();
      const key = source.libraryID + ":" + doi.toLowerCase();
      const pending = this.referenceImports.get(key) || Promise.resolve();
      const job = pending.catch(() => {}).then(() => this.importReferenceInLibrary(doi, source, targetCollection));
      this.referenceImports.set(key, job);
      try { return await job; }
      finally { if (this.referenceImports.get(key) === job) this.referenceImports.delete(key); }
    }

    async importReferenceInLibrary(doi, source, targetCollection) {
      if (!Zotero.Libraries.get(source.libraryID)?.editable) throw new Error("来源条目所在的文库不可写。");
      const search = new Zotero.Search();
      search.libraryID = source.libraryID;
      search.addCondition("DOI", "is", doi);
      const ids = await search.search();
      let item = ids.length ? Zotero.Items.get(ids[0]) : null;
      const collectionIDs = targetCollection?.libraryID === source.libraryID ? [targetCollection.id] : source.getCollections();
      if (!item) {
        const translate = new Zotero.Translate.Search();
        translate.setIdentifier({ DOI: doi });
        const translators = await translate.getTranslators();
        if (!translators.length) throw new Error("未找到可导入的 DOI 记录。");
        translate.setTranslator(translators);
        [item] = (await translate.translate({ libraryID: source.libraryID,
          collections: collectionIDs, saveAttachments: false })) || [];
      }
      if (!item) throw new Error("未找到可导入的 DOI 记录。");
      if (item.id !== source.id) {
        await Zotero.DB.executeTransaction(async () => {
          if (source.addRelatedItem(item)) await source.save();
          let changed = item.addRelatedItem(source);
          for (const collectionID of collectionIDs) if (!item.inCollection(collectionID)) {
            item.addToCollection(collectionID);
            changed = true;
          }
          if (changed) await item.save();
        });
      }
      return item;
    }
  }

  return { ResearchTools, parseTags, referenceRows, pdfReferences, translationChunks, wordCitations };
});
