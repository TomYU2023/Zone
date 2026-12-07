(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ZoneReaderEnhancements = factory();
})(globalThis, function () {
  "use strict";
  const topics = [
    [/西方品牌名称.{0,100}翻译.{0,100}(?:新兴.{0,8}市场|中国.{0,10}市场)/u, "西方品牌名称在新兴市场的翻译与营销"],
    [/感知.{0,3}信息(?:量|性|丰富)|信息丰富程度/u, "感知信息量"],
    [/消费者.{0,2}偏好|消费偏好/u, "消费者偏好"],
    [/购买意愿|购买意图/u, "购买意愿"],
    [/中介效应|中介机制|中介变量/u, "中介效应"],
    [/调节效应|调节作用|调节变量/u, "调节效应"],
    [/信度|克朗巴赫|Cronbach/i, "量表信度"],
    [/量表|利克特|Likert/i, "量表测量"],
    [/随机分配|随机实验|实验设计/u, "实验设计"],
    [/研究假设|假设[一二三四五六\d]/u, "研究假设"],
  ];

  function summaryTag(translation) {
    const text = String(translation || "").replace(/\s+/g, " ").trim();
    for (const [pattern, tag] of topics) if (pattern.test(text)) return tag;
    const clauses = text.replace(/[（(][^()（）]*(?:19|20)\d{2}[^()（）]*[）)]/g, "")
      .split(/[。！？；!?;\n]+/u).flatMap(sentence => sentence.split(/[，,]/u))
      .map(clause => clause.replace(/^(?:本文|本研究|结果|研究|这项研究|我们)(?:发现|表明|指出|显示)\s*/u, "")
        .replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, ""))
      .filter(clause => /\p{Letter}/u.test(clause));
    const ranked = clauses.map((clause, index) => ({
      clause,
      score: (/影响|改变|导致|提高|降低|促进|抑制|通过|作用|差异|有效|结果|关系|翻译|效应|支持/u.test(clause) ? 8 : 0)
        + (clause.length >= 8 ? 4 : 0) - Math.max(0, clause.length - 32) / 10 - index,
    })).sort((a,b) => b.score - a.score);
    return ranked[0]?.clause || "";
  }

  function mergeComment(comment, translation) {
    const before = String(comment || "");
    const after = String(translation || "").trim();
    if (!after) return before;
    const paragraphs = before.split("\n\n");
    if (paragraphs.some(section => section.trim() === after)) return before;
    const legacy = paragraphs.indexOf("译文：" + after);
    if (legacy >= 0) {
      paragraphs[legacy] = after;
      return paragraphs.join("\n\n");
    }
    return before.trim() ? before.trimEnd() + "\n\n" + after : after;
  }

  class ReaderEnhancements {
    constructor(app) {
      this.app = app;
      this.documents = new Map();
      this.pending = new Set();
      this.scheduled = new WeakSet();
      this.readerEvents = ["renderToolbar", "renderTextSelectionPopup"];
      this.toolbarHandler = ({ reader, doc }) => {
        if (!doc || this.scheduled.has(doc) || this.documents.has(doc)) return;
        this.scheduled.add(doc);
        setTimeout(() => {
          this.scheduled.delete(doc);
          if (!this.app.alive) return;
          try { this.observe({ reader, doc }); } catch (error) { Zotero.logError(error); }
        }, 0);
      };
      this.annotationMenu = ({ reader, params, append }) => {
        const attachment = Zotero.Items.get(reader.itemID);
        if (!attachment) return;
        const items = Array.from(params?.ids || [], key => Zotero.Items.getByLibraryAndKey(attachment.libraryID, key))
          .filter(item => item?.isAnnotation() && item.isEditable() && item.annotationText
            && ["highlight", "underline"].includes(item.annotationType));
        if (!items.length) return;
        if (this.pref("translationComment", true) || this.pref("translationSummaryTag", true)) {
          append({ label:"Zone · 补写译文与标签", onCommand:async () => {
            const ids = items.map(item => item.id);
            await this.app.workflow.onItemsAdded(ids);
            return Promise.allSettled(ids.map(id => this.annotate(id)));
          } });
        }
        append({ label:"Zone · 清理旧批注格式", onCommand:() => this.cleanLegacyAnnotations(items) });
      };
    }

    pref(name, fallback) { return this.app.settings.get(name) ?? fallback; }

    start() {
      for (const type of this.readerEvents) Zotero.Reader.registerEventListener(type, this.toolbarHandler, this.app.id);
      Zotero.Reader.registerEventListener("createAnnotationContextMenu", this.annotationMenu, this.app.id);
    }

    stop() {
      for (const type of this.readerEvents) Zotero.Reader.unregisterEventListener(type, this.toolbarHandler);
      Zotero.Reader.unregisterEventListener("createAnnotationContextMenu", this.annotationMenu);
      for (const entry of this.documents.values()) entry.dispose();
      this.documents.clear();
    }

    observe({ reader, doc }) {
      if (!doc?.body || this.documents.has(doc)) return;
      const win = doc.defaultView;
      const style = doc.createElement("style");
      style.textContent = `
        .selection-popup:has([data-zone-reader="translate"], .zone-named-swatches) {box-sizing:border-box;width:min(350px,calc(100vw - 28px));max-width:none;max-height:calc(100vh - 32px);overflow:auto;padding:12px;gap:8px;}
        .selection-popup .colors.zone-named-swatches {box-sizing:border-box;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(63px,100%),1fr));width:100%;gap:7px;padding:5px 3px 8px;}
        .selection-popup .zone-named-swatches > .color-button {box-sizing:border-box;width:100%;height:auto;min-height:47px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;padding:4px 1px;}
        .zone-swatch-name {display:block;width:100%;min-width:0;color:CanvasText;font-size:13px;line-height:1.35;text-align:center;overflow-wrap:anywhere;white-space:normal;}
        .selection-popup [data-zone-reader="translate"] {box-sizing:border-box;width:100%;min-width:0;padding:9px 10px;background:color-mix(in srgb,#37847b 10%,Canvas);border-radius:8px;font-size:14px;line-height:1.55;}
        .selection-popup [data-zone-reader="translate"][hidden] {display:none!important;}
        .selection-popup .zone-selection-result {white-space:pre-wrap;max-height:min(10em,26vh);overflow:auto;user-select:text;overflow-wrap:anywhere;}
        .selection-popup .zone-selection-action {margin-top:6px;padding:3px 7px;border:1px solid color-mix(in srgb,CanvasText 24%,transparent);border-radius:5px;}
        [data-zone-reader="tools"] {display:inline-flex;align-items:center;gap:2px;white-space:nowrap;flex:none;}
        [data-zone-reader="tools"] .zone-tool-icon {width:29px;height:28px;display:grid;place-items:center;flex:none;border-radius:5px;}
        [data-zone-reader="tools"] :is(.zone-tool-actions,.zone-tool-primary) {display:inline-flex; align-items:center; gap:2px;}
        [data-zone-reader="tools"] .zone-tool-more[hidden] {display:none!important;}
        [data-zone-reader="tools"] .zone-tool-more,[data-zone-reader="tools"] .zone-tool-icon span {display:none;}
        .zone-tool-actions:popover-open {position:fixed; inset:var(--zone-tools-top) var(--zone-tools-inline) auto auto;
          margin:0; padding:5px; max-inline-size:calc(100vw - 24px); max-block-size:calc(100vh - var(--zone-tools-top) - 8px);
          overflow:auto; border:1px solid color-mix(in srgb,CanvasText 22%,Canvas); border-radius:8px;
          background:Canvas; color:CanvasText; box-shadow:0 8px 24px #0004; flex-direction:column; align-items:stretch;}
        [data-zone-reader="tools"] .zone-tool-actions:popover-open .zone-tool-icon {width:auto;height:auto;min-height:29px;
          display:flex;justify-content:flex-start;gap:7px;padding:4px 8px;text-align:start;white-space:normal;}
        [data-zone-reader="tools"] .zone-tool-actions:popover-open .zone-tool-icon span {display:inline;overflow-wrap:anywhere;}
        @media (max-width:900px) {
          [data-zone-reader="tools"] .zone-tool-more {display:inline-grid;place-items:center;min-inline-size:29px;}
          [data-zone-reader="tools"] .zone-tool-actions:not(:popover-open) {display:none;}
        }
        [data-zone-reader="tools"] .zone-tool-icon img {width:17px;height:17px;pointer-events:none;}
        .zone-inline-reference {display:block;margin:4px 0 7px;padding:2px 6px;border:1px solid color-mix(in srgb,currentColor 20%,transparent);border-radius:5px;background:Canvas;color:CanvasText;font-size:11px;pointer-events:auto;}
      `;
      let timer;
      const refresh = () => {
        this.colorLabels(doc);
        this.app.referencePane.enhanceCitations(reader, doc);
        this.splitActions(reader, doc);
      };
      const observer = new win.MutationObserver(records => {
        if (!Array.from(records).some(record => record.addedNodes.length)) return;
        if (timer) return;
        timer = setTimeout(() => { timer = null; refresh(); }, 30);
      });
      observer.observe(doc.body, cloneInto({ childList:true, subtree:true }, win));
      doc.head.appendChild(style);
      const shortcut = event => {
        if (!this.app.alive || !this.pref("wordShortcut", true) || event.defaultPrevented || event.key !== "'"
          || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.repeat
          || event.composedPath().some(node => node.matches?.("input, textarea, [contenteditable]:not([contenteditable='false'])"))) return;
        const items = this.app.parentItems([Zotero.Items.get(reader.itemID)]);
        if (!items.length) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        void this.app.research.citeInWord(items).catch(error => this.app.alert(error.message));
      };
      win.addEventListener("keydown", shortcut, true);
      const dispose = () => {
        clearTimeout(timer);
        observer.disconnect();
        style.remove();
        doc.querySelectorAll(".zone-inline-reference, .zone-swatch-name").forEach(node => node.remove());
        for (const swatches of doc.querySelectorAll(".zone-named-swatches")) {
          swatches.classList.remove("zone-named-swatches");
          for (const button of swatches.querySelectorAll("[data-zone-original-title]")) {
            button.title = button.dataset.zoneOriginalTitle;
            delete button.dataset.zoneOriginalTitle;
          }
        }
        win.removeEventListener("unload", close);
        win.removeEventListener("keydown", shortcut, true);
      };
      const close = () => { dispose(); this.documents.delete(doc); };
      this.documents.set(doc, { reader, refresh, dispose });
      win.addEventListener("unload", close, cloneInto({ once:true }, win));
      refresh();
    }

    refresh() { for (const entry of this.documents.values()) entry.refresh(); }

    colorLabels(doc) {
      const enabled = this.pref("annotationNames", true);
      const colors = this.app.workflow.names();
      for (const group of doc.querySelectorAll(".selection-popup .colors")) {
        const buttons = [...group.querySelectorAll(":scope > .color-button")];
        if (buttons.length !== colors.length) continue;
        group.classList.toggle("zone-named-swatches", enabled && colors.some(entry => entry.name));
        for (const [index, button] of buttons.entries()) {
          const name = enabled ? colors[index].name : "";
          const current = button.querySelector(".zone-swatch-name");
          if (!name) {
            current?.remove();
            if ("zoneOriginalTitle" in button.dataset) button.title = button.dataset.zoneOriginalTitle;
            continue;
          }
          button.dataset.zoneOriginalTitle ??= button.title;
          button.title = name + " · " + button.dataset.zoneOriginalTitle;
          const label = current || doc.createElement("span");
          label.className = "zone-swatch-name";
          if (label.textContent !== name) label.textContent = name;
          if (!current) button.appendChild(label);
        }
      }
    }

    splitActions(reader, doc) {
      const internal = reader._internalReader;
      const direction = this.pref("referenceSplit", "horizontal");
      for (const popup of doc.querySelectorAll(".preview-popup")) {
        const existing = popup.querySelector(".zone-inline-reference");
        if (direction === "off") { existing?.remove(); continue; }
        if (existing || !internal?.toggleHorizontalSplit) continue;
        const button = doc.createElement("button");
        button.className = "zone-inline-reference";
        button.textContent = "在副窗打开";
        button.addEventListener("click", async event => {
          event.preventDefault();
          event.stopPropagation();
          const position = internal._state.primaryViewOverlayPopup?.destinationPosition
            || internal._state.secondaryViewOverlayPopup?.destinationPosition;
          if (!position) return;
          try {
            if (this.pref("referenceSplit", "horizontal") === "vertical") internal.toggleVerticalSplit(true);
            else internal.toggleHorizontalSplit(true);
            const view = internal._secondaryView;
            if (!view) return;
            await view.initializedPromise;
            if (this.app.alive && internal._secondaryView === view) {
              await view.navigate(cloneInto({ position }, doc.defaultView));
            }
          } catch (error) { this.app.alert(error.message); }
        });
        popup.appendChild(button);
      }
    }

    async annotate(id) {
      if (this.pending.has(id) || !this.app.alive) return;
      const commentEnabled = this.pref("translationComment", true);
      const summaryEnabled = this.pref("translationSummaryTag", true);
      if (!commentEnabled && !summaryEnabled) return;
      const item = Zotero.Items.get(id);
      if (!item?.isAnnotation() || item.deleted || !item.isEditable()
        || !["highlight", "underline"].includes(item.annotationType)) return;
      const original = String(item.annotationText || "");
      if (!original.trim()) return;
      this.pending.add(id);
      try {
        const reader = [...this.documents.values()].find(entry => entry.reader.itemID === item.parentID)?.reader;
        const source = await this.app.documentTranslation.selection(reader, {
          text:original, position:JSON.parse(item.annotationPosition || "null"),
        });
        if (!source) return;
        const translated = await this.app.research.translate(source);
        const fresh = Zotero.Items.get(id);
        if (!this.app.alive || !fresh || fresh.deleted || !fresh.isEditable()
          || fresh.annotationText !== original) return;
        let changed = false;
        if (this.pref("translationComment", true)) {
          const comment = mergeComment(fresh.annotationComment, translated);
          if (comment !== fresh.annotationComment) { fresh.annotationComment = comment; changed = true; }
        }
        if (this.pref("translationSummaryTag", true)) {
          const tag = summaryTag(translated);
          if (tag && fresh.addTag(tag)) changed = true;
        }
        if (changed) await fresh.saveTx();
      } catch {
        Zotero.debug("Zone: annotation translation unavailable; the original annotation was retained.");
      } finally { this.pending.delete(id); }
    }

    async cleanLegacyAnnotations(items) {
      let updated = 0;
      for (const item of items) {
        if (!item?.isAnnotation() || !item.isEditable() || item.deleted) continue;
        const original = item.annotationComment || "";
        const cleaned = original.replace(/(^|\n\n)译文[：:]\s*(?=\S)/g, "$1");
        let changed = cleaned !== original;
        if (changed) item.annotationComment = cleaned;
        const name = this.app.workflow.names().find(entry => entry.color === item.annotationColor)?.name;
        for (const { tag } of item.getTags()) {
          if (!tag.startsWith("*") || !this.app.workflow.isColorTag(tag, name)) continue;
          item.removeTag(tag);
          item.addTag(tag.replace(/^\*+\s*/u, ""));
          changed = true;
        }
        if (changed) { await item.saveTx(); updated++; }
      }
      return updated;
    }
  }
  return { ReaderEnhancements, mergeComment, summaryTag };
});
