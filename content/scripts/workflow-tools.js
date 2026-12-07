(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ZoneWorkflow = factory();
})(globalThis, function () {
  "use strict";
  const colors = [
    ["yellow","#ffd400","黄色","研究背景"], ["red","#ff6666","红色","研究目的"],
    ["green","#5fb236","绿色","研究理论"], ["blue","#2ea8e5","蓝色","研究方法"],
    ["purple","#a28ae5","紫色","研究对象"], ["magenta","#e56eee","洋红色","研究结论"],
    ["orange","#f19837","橙色","重点"], ["gray","#aaaaaa","灰色","研究贡献"],
  ];
  const excluded = new Set(["downloaded", "exists", "missing_local", "cancelled", "read_only", "missing_metadata", "config"]);

  function helpCandidates(rows, selected, canRequest) {
    return [...new Set(rows.filter(row => selected.has(row.itemID) && !excluded.has(row.status)
      && canRequest(row.itemID)).map(row => row.itemID))];
  }

  class Workflow {
    constructor(app) {
      this.app = app;
      this.offered = new WeakMap();
      this.openedHelp = new Map();
      this.panes = new Map();
      this.headers = new Set();
      this.readerHandlers = [
        ["createColorContextMenu", event => this.namedColors(event)],
        ["renderSidebarAnnotationHeader", event => this.annotationLabel(event)],
      ];
    }

    pref(name, fallback) { return this.app.settings.get(name) ?? fallback; }

    names() {
      return colors.map(([key, color, label, defaultName]) => ({
        key, color, label, name:String(this.pref("annotationName." + key, defaultName)).trim().replace(/^\*+\s*/u, ""),
      }));
    }

    isColorTag(tag, currentName) {
      const name = tag.replace(/^\*+\s*/u, "");
      return !!name && (name === currentName || colors.some(entry => entry[3] === name));
    }

    start() {
      for (const [type, handler] of this.readerHandlers) Zotero.Reader.registerEventListener(type, handler, this.app.id);
      for (const win of Zotero.getMainWindows()) this.renderFavorites(win);
    }

    stop() {
      for (const [type, handler] of this.readerHandlers) Zotero.Reader.unregisterEventListener(type, handler);
      for (const node of this.headers) node.remove();
      this.headers.clear();
      for (const win of this.panes.keys()) this.closeWindow(win);
    }

    namedColors({ reader, append }) {
      if (!this.pref("annotationNames", true) || !reader.setTool || reader._internalReader?._state?.readOnly) return;
      const options = this.names().filter(entry => entry.name).map(({ color, label, name }) => ({
        label: name + " · " + label,
        color,
        onCommand: () => {
          const current = reader._internalReader?._state?.tool?.type;
          const params = current === "eraser" ? { type:"ink", color }
            : !current || current === "pointer" || current === "hand" ? { type:"highlight", color } : { color };
          reader.setTool(cloneInto(params, reader._iframeWindow));
        },
      }));
      if (options.length) append(...options);
    }

    annotationLabel({ doc, params, append }) {
      if (!this.pref("annotationNames", true)) return;
      const color = params?.annotation?.color;
      const name = this.names().find(entry => entry.color === color)?.name;
      if (!name) return;
      const node = doc.createElement("span");
      node.textContent = name;
      node.dataset.zoneAnnotationLabel = "true";
      node.style.cssText = "font-size:11px; margin-inline:4px; padding:1px 4px; border-radius:4px; outline:1px solid " + color;
      for (const old of this.headers) if (!old.isConnected) this.headers.delete(old);
      append(node);
      this.headers.add(node);
    }

    async onItemsAdded(ids) {
      if (!this.pref("annotationColorTag", true)) return;
      const allowed = new Set(String(this.pref("annotationTagTypes", "highlight,underline")).split(","));
      const names = new Map(this.names().map(entry => [entry.color, entry.name]));
      for (const id of ids) {
        const annotation = Zotero.Items.get(id);
        if (!annotation?.isAnnotation() || annotation.deleted || !allowed.has(annotation.annotationType)) continue;
        const label = names.get(annotation.annotationColor);
        if (label && Zotero.Libraries.get(annotation.libraryID)?.editable && annotation.addTag(label)) {
          await annotation.saveTx();
        }
      }
    }

    favoriteIDs() {
      try {
        const saved = JSON.parse(this.pref("favoriteCollections", "[]"));
        return Array.isArray(saved) ? [...new Set(saved.filter(id => Number.isSafeInteger(id) && id > 0))] : [];
      } catch { return []; }
    }

    collection(context) {
      const row = context?.collectionTreeRows?.[0];
      return row?.isCollection?.() ? row.ref : ZoneCore.selectedCollection(Zotero.getActiveZoteroPane());
    }

    toggleFavorite(collection) {
      if (!collection || collection.deleted) return;
      const ids = new Set(this.favoriteIDs());
      if (ids.has(collection.id)) ids.delete(collection.id);
      else ids.add(collection.id);
      this.app.settings.set("favoriteCollections", JSON.stringify([...ids]));
      this.renderAllFavorites();
    }

    renderAllFavorites() {
      for (const win of Zotero.getMainWindows()) this.renderFavorites(win);
    }

    closeWindow(win) {
      this.panes.get(win)?.remove();
      this.panes.delete(win);
    }

    renderFavorites(win) {
      const doc = win?.document;
      const tree = doc?.getElementById("zotero-collections-tree-container");
      if (!tree) return;
      const pinned = this.pref("favoritesEnabled", true)
        ? this.favoriteIDs().map(id => Zotero.Collections.get(id)).filter(collection => collection && !collection.deleted) : [];
      const sessions = this.pref("wordQuickCollections", true) ? this.app.research?.wordSessions() || [] : [];
      if (!pinned.length && !sessions.length) { this.closeWindow(win); return; }
      let box = this.panes.get(win);
      if (!box) {
        box = doc.createElementNS("http://www.w3.org/1999/xhtml", "section");
        box.id = "zone-pinned-collections";
        box.style.cssText = "flex:none; max-height:172px; overflow:auto; margin:4px 8px 8px; padding:4px 5px 5px;"
          + "background:color-mix(in srgb,#cd9d40 8%,Canvas);color:CanvasText;"
          + "border:1px solid color-mix(in srgb,#a57521 24%,transparent);border-radius:9px;font:menu;";
        tree.before(box);
        this.panes.set(win, box);
      }
      const make = tag => doc.createElementNS("http://www.w3.org/1999/xhtml", tag);
      const heading = make("div");
      heading.style.cssText = "display:flex;gap:6px;align-items:center;font-weight:650;padding:5px 6px;";
      const icon = make("img");
      icon.src = "chrome://zone/content/icons/favorite.svg";
      icon.alt = "";
      icon.width = 15;
      icon.height = 15;
      const label = make("span");
      label.textContent = "我最喜欢";
      label.style.flex = "1";
      const count = make("span");
      count.textContent = String(pinned.length);
      count.style.cssText = "border-radius:10px;padding:0 6px;background:color-mix(in srgb,#a57521 17%,transparent);font-size:11px;";
      heading.append(icon, label, count);
      box.replaceChildren();
      if (pinned.length) box.appendChild(heading);
      for (const collection of pinned) {
        const button = make("button");
        button.title = collection.name;
        button.style.cssText = "display:flex;width:100%;gap:7px;align-items:center;border:0;border-radius:6px;background:transparent;color:inherit;text-align:start;"
          + "font:inherit;padding:5px 7px;min-height:24px;cursor:pointer;";
        const folder = make("span");
        folder.setAttribute("aria-hidden", "true");
        folder.style.cssText = "width:11px;height:8px;border:1px solid #a57521;border-radius:2px;flex:none;";
        const name = make("span");
        name.textContent = collection.name;
        name.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
        button.append(folder, name);
        button.addEventListener("pointerenter", () => { button.style.background = "color-mix(in srgb,#a57521 13%,transparent)"; });
        button.addEventListener("pointerleave", () => { button.style.background = "transparent"; });
        button.addEventListener("click", () => win.ZoteroPane.collectionsView.selectCollection(collection.id));
        box.appendChild(button);
      }
      if (sessions.length) {
        const separator = make("div");
        separator.textContent = "Word · 已引文献";
        separator.style.cssText = "font-weight:600;padding:5px 6px;";
        box.appendChild(separator);
        for (const record of sessions) {
          const button = make("button");
          const total = Object.keys(record.session.citationsByItemID || {}).length;
          button.textContent = record.label + " · " + total;
          button.style.cssText = "display:block;width:100%;border:0;border-radius:6px;background:transparent;color:inherit;text-align:start;font:inherit;padding:4px 7px;cursor:pointer;";
          button.addEventListener("click", () => this.app.research.openList("word", undefined, record.key));
          box.appendChild(button);
        }
      }
    }

    markHelpOpened(id, now = Date.now()) {
      for (const [itemID, expiry] of this.openedHelp) if (expiry <= now) this.openedHelp.delete(itemID);
      this.openedHelp.set(id, now + 120000);
    }

    offerHelp(completion, rows, parents, win = Zotero.getMainWindow()) {
      if (!this.app.alive || !this.pref("pdfHelpPopup", true) || !win) return;
      const scope = new Set(parents.map(item => item.id));
      const now = Date.now();
      const ids = helpCandidates(rows, scope, id => !(this.openedHelp.get(id) > now) && this.app.canOpenAbleSci(Zotero.Items.get(id)));
      const already = this.offered.get(completion) || new Set();
      const candidates = ids.filter(id => !already.has(id));
      if (!candidates.length) return;
      for (const id of candidates) already.add(id);
      this.offered.set(completion, already);
      const item = Zotero.Items.get(candidates[0]);
      if (this.confirmHelp(win, item, candidates.length)) this.app.openAbleSci(item);
    }

    confirmHelp(win, item, count) {
      const P = Services.prompt;
      return P.confirmEx(win, "Zone · PDF 未获取",
        item.getDisplayTitle() + (count > 1 ? ` 等 ${count} 篇` : "")
        + "\n在默认浏览器打开科研通求助页，并复制文献 DOI 或标题。",
        P.BUTTON_TITLE_IS_STRING * P.BUTTON_POS_0 + P.BUTTON_TITLE_IS_STRING * P.BUTTON_POS_1 + P.BUTTON_POS_1_DEFAULT,
        "前往科研通求助", "稍后", null, null, {}) === 0;
    }
  }
  return { Workflow, colors, helpCandidates };
});
