(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ZoneDocumentTranslation = factory();
})(globalThis, function () {
  "use strict";
  const normalize = text => String(text || "").replace(/\s+/gu, " ").trim();
  const joinLines = lines => lines.map((line, i) => (i && !lines[i - 1].softHyphen ? " " : "") + line.text).join("");
  const metadata = /^(?:(?:[*†‡]\s*)?(?:corresponding authors?(?:\s+at)?\b|e[-– ]?mail(?:\s+address(?:es)?)?\s*:|received\s+\d|accepted\s+\d|available online\s+\d|(?:https?:\/\/(?:dx\.)?doi\.org\/|doi\s*:)\s*10\.\d+\/|copyright\b|©)|\d{4}-\d{3}[\dX]\s*\/\s*©)|\ball rights reserved\.?(?:\s|$)/iu;

  function pageLines(page, rects, locate = false) {
    const chosen = rects && Array.from(rects);
    let entire = "", selected = "", sample = null, boundary = false, bounds = null;
    const lines = [];
    let glyphs = [];
    const match = rect => {
      const x = (rect[0] + rect[2]) / 2, y = (rect[1] + rect[3]) / 2;
      return !chosen || chosen.some(r => x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3]);
    };
    const flush = softHyphen => {
      if (sample && selected.trim()) lines.push({ text:selected.trim(), entire:entire.trim(), boundary,
        softHyphen:softHyphen && entire.trimEnd().endsWith(selected.trim()), size:sample.fontSize || 0, rect:bounds,
        y:(sample.rect[1] + sample.rect[3]) / 2,
        ...(locate && { glyphs, indent:selected.length - selected.trimStart().length }) });
      glyphs = [];
      entire = selected = "";
      sample = bounds = null;
      boundary = false;
    };
    for (const char of page?.chars || []) {
      if (!char.ignorable && char.rect) {
        const token = char.c + (char.spaceAfter ? " " : "");
        entire += token;
        if (match(char.rect)) {
          if (locate) glyphs.push({ start:selected.length, end:selected.length + char.c.length, rect:char.rect });
          selected += token;
          sample ||= char;
          const [x1,y1,x2,y2] = char.rect;
          bounds = bounds ? [Math.min(bounds[0],x1),Math.min(bounds[1],y1),
            Math.max(bounds[2],x2),Math.max(bounds[3],y2)] : [x1,y1,x2,y2];
        }
      }
      if (char.lineBreakAfter || char.paragraphBreakAfter) {
        boundary = !!char.paragraphBreakAfter;
        flush(char.ignorable && /^[-\u00ad\u2010]$/.test(char.c));
      }
    }
    flush();
    return lines;
  }

  function selectedText(first, second, { rects, nextPageRects }) {
    const pages = [[first, pageLines(first, rects)], [second, nextPageRects ? pageLines(second, nextPageRects) : []]];
    const fonts = pages.flatMap(([, lines]) => lines.filter(line => !metadata.test(line.entire))
      .flatMap(line => Array(Math.min(150, line.text.length)).fill(line.size))).sort((a, b) => a - b);
    const bodyFont = fonts[Math.floor(fonts.length / 2)];
    const pieces = pages.flatMap(([page, lines]) => lines.filter(line => {
      if (metadata.test(line.entire)) return false;
      if (!nextPageRects || !page?.viewBox || !bodyFont) return true;
      const bottom = page.viewBox[1], height = page.viewBox[3] - bottom;
      const fraction = (line.y - bottom) / height;
      return !((fraction < .25 || fraction > .88) && (line.size < .89 * bodyFont || /^\d+$/.test(line.text)));
    }));
    return joinLines(pieces);
  }

  function pageBlocks(page) {
    const paragraphs = [], rows = [];
    let length = 0;
    const flush = () => {
      if (rows.length) {
        const lines = rows.splice(0);
        paragraphs.push({ text:joinLines(lines), rects:lines.map(row => row.rect), lines });
      }
      length = 0;
    };
    for (const line of pageLines(page, null, true)) {
      if (metadata.test(line.entire)) continue;
      if (length + line.text.length > 3200) flush();
      rows.push(line);
      length += line.text.length + 1;
      if (line.boundary) flush();
    }
    flush();
    return paragraphs;
  }

  function pageParagraphs(page) { return pageBlocks(page).map(block => block.text); }

  function alignedSegments(block, translated) {
    const translation = typeof translated === "string" ? translated : translated?.text;
    const fallback = [{ translated:translation, text:block.text, rects:block.rects, precise:false }];
    if (!translated?.segments?.length || !block.lines?.length) return fallback;
    let cursor = 0;
    const matches = [];
    for (const { source, text } of translated.segments) {
      const needle = source?.trim();
      if (!needle || !text?.trim()) return fallback;
      const start = block.text.indexOf(needle, cursor);
      if (start < 0 || block.text.slice(cursor,start).trim()) return fallback;
      cursor = start + needle.length;
      matches.push({ start, end:cursor, text:needle, translated:text, rects:[], precise:true });
    }
    if (block.text.slice(cursor).trim()) return fallback;
    let lineStart = 0;
    for (const line of block.lines) {
      const lineEnd = lineStart + line.text.length;
      for (const match of matches) {
        if (match.start >= lineEnd || match.end <= lineStart) continue;
        let region;
        for (const { start, end, rect } of line.glyphs) {
          if (start - line.indent + lineStart >= match.end || end - line.indent + lineStart <= match.start) continue;
          const [x1,y1,x2,y2] = rect;
          region = region ? [Math.min(region[0],x1),Math.min(region[1],y1),
            Math.max(region[2],x2),Math.max(region[3],y2)] : [x1,y1,x2,y2];
        }
        if (region) match.rects.push(region);
      }
      lineStart = lineEnd + (line.softHyphen ? 0 : 1);
    }
    return matches.every(match => match.rects.length) ? matches : fallback;
  }

  function captionRegions(page) {
    if (!page?.viewBox) return [];
    const [left,bottom,right,top] = page.viewBox;
    const height = top - bottom, width = right - left;
    const lines = pageLines(page).filter(({rect:[x1,y1,x2,y2]}) => x2 - x1 > y2 - y1);
    const labelAtStart = /^(?:(f\s*i\s*g(?:\s*u\s*r\s*e)?\.?|t\s*a\s*b\s*l\s*e)\s+([A-Z]?\d+(?:[.‑-]\d+)*[A-Z]?)|([图表])\s*([A-Z]?\d+(?:[.‑-]\d+)*))(?=[ .:：、–—]|$)(?:[ .:：、–—]+|$)/iu;
    const captures = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const match = line.text.match(labelAtStart);
      if (!match) continue;
      const table = /^t/i.test(match[1] || "") || match[3] === "表";
      const number = match[2] || match[4];
      const captionLines = [line];
      // A publisher can space out the label and wrap the caption onto several lines.
      while (captionLines.length < 5) {
        const previous = captionLines.at(-1);
        const next = lines[i + captionLines.length];
        if (previous.boundary || !next || labelAtStart.test(next.text) ||
            Math.abs(line.rect[0] - next.rect[0]) > 16 ||
            Math.abs(line.size - next.size) > 2 || previous.y - next.y < 4 || previous.y - next.y > 17) break;
        captionLines.push(next);
      }
      captures.push({ captionLines, table, number, caption:joinLines(captionLines).replace(labelAtStart,
        (prefix, en, englishNumber, zh, chineseNumber) => (en ? (table ? "Table " : "Figure ") + englishNumber : zh + chineseNumber) + " ") });
    }
    if (!captures.length) return [];
    const allCaptions = new Set(captures.flatMap(capture => capture.captionLines));
    const xMin = Math.max(left, Math.min(left + width * .075, ...lines.map(line => line.rect[0] - 9)));
    const xMax = Math.min(right, Math.max(right - width * .075, ...lines.map(line => line.rect[2] + 9)));
    return captures.flatMap(({ captionLines, table, number, caption }) => {
      const y1 = captionLines.at(-1).rect[1], y2 = captionLines[0].rect[3];
      const captionTop = Math.min(top,y2 + 5), captionBottom = Math.max(bottom,y1 - 5);
      const candidates = lines.filter(line => !captionLines.includes(line) &&
        (table ? line.y < y1 - 7 && line.y > y1 - height * .53 : line.y > y2 + 7 && line.y < y2 + height * .55));
      // A neighboring caption, margin header, or running paragraph bounds the figure.
      const prose = candidates.filter(line => line.text.length >= 48 && line.rect[2] - line.rect[0] >= width * .26);
      const inRunningText = line => prose.includes(line) && prose.some(other =>
        other.y > line.y + 5 && other.y < line.y + 18 && Math.abs(other.rect[0] - line.rect[0]) < 18);
      const atHeader = line => line.y > top - height * .05;
      const boundary = candidates.filter(line => allCaptions.has(line) ||
        (!table && (atHeader(line) || line.text.length > 80 || inRunningText(line))) ||
        (table && line.text.length > 95 && /[.!?。]$/.test(line.text) && !/\d.*\d.*\d/.test(line.text)));
      const stop = table ? Math.max(bottom, y1 - height * .43, ...boundary.map(line => line.rect[3] + 3))
        : Math.min(top, y2 + height * .42, ...boundary.map(line => line.rect[1] - (atHeader(line) ? 12 : 3)));
      const rect = table ? [xMin, Math.max(bottom,Math.min(captionBottom - 45,stop)),xMax,captionTop]
        : [xMin,captionBottom,xMax,Math.min(top,Math.max(captionTop + 46,stop))];
      return rect[3] - rect[1] >= 26 ? [{ kind:table ? "表" : "图", number, caption, rect }] : [];
    });
  }

  class DocumentTranslation {
    constructor(app) {
      this.app = app;
      this.panels = new Map();
      this.figurePanels = new Map();
    }

    async selection(reader, annotation) {
      const raw = normalize(annotation?.text);
      const position = annotation?.position;
      if (!position?.nextPageRects?.length || this.app.settings.get("cleanCrossPageSelection") === false) return raw;
      const internal = reader?._internalReader;
      const view = internal?._lastView || internal?._primaryView;
      if (!view?._ensureBasicPageData) return raw;
      const { pageIndex } = position;
      try {
        await view._ensureBasicPageData(pageIndex);
        await view._ensureBasicPageData(pageIndex + 1);
        if (!view._pdfPages?.[pageIndex]?.chars?.length || !view._pdfPages?.[pageIndex + 1]?.chars?.length) return raw;
        return selectedText(view._pdfPages[pageIndex], view._pdfPages[pageIndex + 1], position);
      } catch { return raw; }
    }

    stop() {
      for (const panel of this.panels.values()) panel.dispose();
      for (const dispose of this.figurePanels.values()) dispose();
    }

    async figures(reader, doc) {
      if (this.figurePanels.has(doc)) { this.figurePanels.get(doc)(); return; }
      const view = reader._internalReader?._primaryView;
      if (!view?._ensureBasicPageData) throw new Error("请先打开带文字层的 PDF。");
      const win = doc.defaultView;
      const host = doc.createElement("section");
      host.setAttribute("aria-label", "PDF 图表");
      host.style.cssText = "position:fixed;inset:56px 10px 12px auto;box-sizing:border-box;width:min(500px,calc(100vw - 20px));overflow-wrap:anywhere;z-index:1000;padding:16px;overflow:auto;background:Canvas;color:CanvasText;border:1px solid GrayText;border-radius:10px;box-shadow:0 8px 30px #0003;";
      const add = (tag, text, parent = host) => {
        const node = doc.createElement(tag);
        node.textContent = text;
        parent.append(node);
        return node;
      };
      const close = add("button", "关闭");
      close.style.float = "inline-end";
      add("h2", "PDF 图表");
      const status = add("p", "正在扫描 PDF…");
      status.setAttribute("role", "status");
      const urls = new Set();
      const dispose = () => {
        host.remove();
        for (const url of urls) win.URL.revokeObjectURL(url);
        win.removeEventListener("unload", dispose);
        this.figurePanels.delete(doc);
      };
      this.figurePanels.set(doc, dispose);
      close.addEventListener("click", dispose);
      win.addEventListener("unload", dispose);
      doc.body.append(host);
      try {
        await view.initializedPromise;
        const pdf = view._iframeWindow.PDFViewerApplication?.pdfDocument;
        if (!pdf?.numPages) throw new Error("PDF 仍在加载，请稍后重试。");
        let count = 0;
        for (let index = 0; index < pdf.numPages && host.isConnected; index++) {
          status.textContent = `正在扫描第 ${index + 1} / ${pdf.numPages} 页…`;
          await view._ensureBasicPageData(index);
          const regions = captionRegions(view._pdfPages[index]);
          if (!regions.length || !host.isConnected) continue;
          const proxy = await pdf.getPage(index + 1);
          const page = proxy.wrappedJSObject || proxy;
          const realm = globalFor(page);
          const viewport = page.getViewport(cloneInto({ scale:1.5 },realm));
          const canvas = view._iframeWindow.document.createElement("canvas");
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          const args = cloneInto({ canvas, canvasContext:canvas.getContext("2d"), viewport },realm,{ wrapReflectors:true });
          await page.render(args).promise;
          for (const { kind, number, caption, rect } of regions) {
            const [x1,y1,x2,y2] = viewport.convertToViewportRectangle(cloneInto(rect,realm));
            const x = Math.max(0,Math.floor(Math.min(x1,x2))), y = Math.max(0,Math.floor(Math.min(y1,y2)));
            const width = Math.min(canvas.width - x, Math.ceil(Math.abs(x2-x1)));
            const height = Math.min(canvas.height - y, Math.ceil(Math.abs(y2-y1)));
            if (width < 1 || height < 1) continue;
            const crop = doc.createElement("canvas");
            crop.width = width;
            crop.height = height;
            crop.getContext("2d").drawImage(canvas,x,y,width,height,0,0,width,height);
            const blob = await new Promise(resolve => crop.toBlob(resolve, "image/png"));
            if (!blob || !host.isConnected) break;
            const url = win.URL.createObjectURL(blob);
            urls.add(url);
            const card = add("figure", "");
            card.style.margin = "12px 0 20px";
            add("figcaption", `第 ${index + 1} 页 · ${caption}`, card);
            const img = add("img", "", card);
            img.loading = "lazy"; img.alt = caption; img.style.maxWidth = "100%"; img.src = url;
            const download = add("a", "下载 PNG", card);
            download.href = url;
            download.download = `${kind}${number}-第${index + 1}页.png`;
            const locate = add("button", "定位原页", card);
            locate.type = "button";
            locate.style.marginInlineStart = "10px";
            locate.addEventListener("click", () => {
              void reader.navigate({ position:{ pageIndex:index, rects:[rect] } })
                .catch(error => { status.textContent = error.message; });
            });
            count++;
          }
          canvas.width = canvas.height = 0;
        }
        status.textContent = count ? `已提取 ${count} 个候选图表。可检查截图后下载。`
          : "未找到可识别的图表题注。扫描件需先做 OCR。";
      } catch (error) { status.textContent = error.message; }
    }

    toggle(reader, doc) {
      const open = this.panels.get(doc);
      if (open) { open.visibility(open.node.hidden); return; }
      const attachment = Zotero.Items.get(reader.itemID);
      const view = reader._internalReader?._primaryView;
      if (!attachment?.isPDFAttachment() || !view?._ensureBasicPageData) return;
      const win = doc.defaultView;
      const split = doc.getElementById("split-view");
      if (!split) return;
      const panel = doc.createElement("aside");
      panel.className = "zone-document-translation";
      panel.setAttribute("aria-label", "全文翻译");
      const add = (host, tag, text, className) => {
        const node = doc.createElement(tag);
        if (text) node.textContent = text;
        if (className) node.className = className;
        host.appendChild(node);
        return node;
      };
      const style = add(panel, "style");
      style.textContent = `
        .zone-document-translation[hidden]{display:none}
        #split-view.zone-bilingual {flex-direction:row!important;direction:ltr;container-type:inline-size;container-name:zone-reader-split;}
        #split-view.zone-bilingual > #primary-view {flex:1 1 50%;width:auto!important;height:auto!important;min-width:0;}
        #split-view.zone-bilingual > #secondary-view {display:none!important;}
        body:has(#split-view.zone-bilingual) .split-view-resizer {display:none;}
        .zone-document-translation{flex:1 1 50%;min-width:0;height:100%;display:flex;flex-direction:column;background:color-mix(in srgb,Canvas 97%,#5b858c);color:CanvasText;border-inline-start:1px solid color-mix(in srgb,CanvasText 24%,transparent);font-size:14px;line-height:1.6;overflow:hidden}
        .zone-document-translation header{display:flex;align-items:center;justify-content:space-between;padding:10px 16px;border-bottom:1px solid color-mix(in srgb,CanvasText 14%,transparent);font-size:16px}
        .zone-document-translation .zone-doc-controls{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:10px 16px}
        .zone-document-translation button,.zone-document-translation select{font:inherit;color:inherit;padding:4px 8px;border-radius:6px;border:1px solid color-mix(in srgb,CanvasText 24%,transparent);background:Canvas}
        .zone-document-translation button:hover:not(:disabled){background:color-mix(in srgb,#348078 16%,Canvas)}
        .zone-document-translation button:disabled{opacity:.5}
        .zone-document-translation [role=status]{margin:0;padding:0 16px 10px;color:GrayText}
        .zone-doc-pages{overflow:auto;flex:1;min-height:0;padding:12px clamp(10px,2vw,28px);}
        .zone-doc-pages section{margin:0 auto 15px;min-height:calc(100% - 20px);padding:13px clamp(12px,2vw,28px);border:1px solid color-mix(in srgb,CanvasText 14%,transparent);background:Canvas;}
        .zone-doc-pages p{white-space:pre-wrap;margin:.65em 0;overflow-wrap:anywhere;user-select:text;}
        .zone-doc-pages [hidden],.zone-doc-markup[hidden]{display:none!important;}
        .zone-doc-markup{position:fixed;z-index:1300;display:flex;flex-wrap:wrap;gap:5px;padding:5px;background:Canvas;color:CanvasText;
          border:1px solid color-mix(in srgb,CanvasText 25%,transparent);border-radius:8px;box-shadow:0 4px 16px #0003;}
        .zone-doc-markup button:first-child{background:color-mix(in srgb,Canvas 75%,#ffd400);}
        .zone-doc-pages [data-zone-aligned]:focus-within{outline:1px solid color-mix(in srgb,CanvasText 25%,Canvas);}
        .zone-document-translation :is(button,select){max-inline-size:100%;min-inline-size:0;white-space:normal;overflow-wrap:anywhere}
        .zone-document-translation .zone-doc-controls{flex:0 1 auto;overflow:auto;max-block-size:38%;align-content:flex-start}
        @container zone-reader-split (max-width:620px) {
          #split-view.zone-bilingual > #primary-view {flex-basis:40%;min-inline-size:0;}
          .zone-document-translation{flex-basis:60%;}
          .zone-document-translation header,.zone-document-translation .zone-doc-controls{padding:6px 8px;gap:4px;}
          .zone-doc-pages section{padding:8px;}
        }
      `;
      const header = add(panel, "header");
      add(header, "strong", "译文");
      const close = add(header, "button", "退出对照");
      const controls = add(panel, "div", "", "zone-doc-controls");
      const engineSelect = add(controls, "select");
      engineSelect.setAttribute("aria-label", "翻译器");
      for (const [value, label] of [["google","Google 翻译（免费）"],["translate","Translate for Zotero"],
        ["mymemory","MyMemory（免费额度）"],["libretranslate","LibreTranslate（本机 / 自托管）"]]) {
        add(engineSelect, "option", label).value = value;
      }
      engineSelect.value = this.app.research.translationProvider();
      engineSelect.addEventListener("change", () => this.app.settings.set("fullTextProvider",engineSelect.value));
      const start = add(controls, "button", "翻译全文");
      const current = add(controls, "button", "翻译当前页");
      const stop = add(controls, "button", "暂停");
      const save = add(controls, "button", "保存为笔记");
      const mark = add(controls, "button", "标注到原文");
      mark.disabled = true;
      mark.title = "选中译文后，标注对应原文并把所选译文保存到批注评论";
      const status = add(panel, "p", "翻译后可在译文上划词，并给原文添加批注。");
      status.setAttribute("role", "status");
      const results = add(panel, "div", "", "zone-doc-pages");
      const placeholder = add(results, "p", "开始翻译后，译文会跟随原 PDF 的页码。");
      const markup = add(panel, "div", "", "zone-doc-markup");
      markup.setAttribute("role", "group");
      markup.setAttribute("aria-label", "将选中译文标注到原文");
      const highlight = add(markup, "button", "高亮原文");
      const underline = add(markup, "button", "下划线");
      markup.hidden = true;
      stop.disabled = save.disabled = true;
      const pages = new Map();
      const segmentNodes = new WeakMap();
      let selected = [], savingMark = false;
      const clearSelection = () => {
        selected = [];
        mark.disabled = markup.hidden = true;
      };
      const updateSelection = () => {
        if (savingMark) return;
        const selection = win.getSelection();
        if (!selection?.rangeCount || selection.isCollapsed || !results.contains(selection.anchorNode) ||
            !results.contains(selection.focusNode)) {
          clearSelection();
          return;
        }
        const range = selection.getRangeAt(0);
        const page = range.commonAncestorContainer;
        const from = (page.nodeType === 1 ? page : page.parentElement).closest("section") || results;
        selected = [...from.querySelectorAll("[data-zone-aligned]")].filter(node => range.intersectsNode(node))
          .map(node => {
            const local = doc.createRange();
            local.selectNodeContents(node);
            if (node.contains(range.startContainer)) local.setStart(range.startContainer, range.startOffset);
            if (node.contains(range.endContainer)) local.setEnd(range.endContainer, range.endOffset);
            return { ...segmentNodes.get(node), comment:local.toString().trim() };
          }).filter(row => row.comment);
        mark.disabled = markup.hidden = !selected.length || !attachment.isEditable();
        if (markup.hidden) return;
        const rect = [...range.getClientRects()].filter(rect => rect.width && rect.height).at(-1);
        if (!rect) { markup.hidden = true; return; }
        // Keep the actions next to the selection and within the translation pane.
        const bounds = results.getBoundingClientRect();
        const left = Math.max(bounds.left + 4, Math.min(rect.left, bounds.right - markup.offsetWidth - 4));
        let top = rect.bottom + 6;
        if (top + markup.offsetHeight > bounds.bottom) top = rect.top - markup.offsetHeight - 6;
        markup.style.left = left + "px";
        markup.style.top = Math.max(bounds.top + 3, top) + "px";
      };
      results.addEventListener("pointerup", updateSelection);
      results.addEventListener("keyup", updateSelection);
      results.addEventListener("scroll", () => { markup.hidden = true; }, { passive:true });
      markup.addEventListener("pointerdown", event => event.preventDefault());
      const annotate = async type => {
        if (!selected.length || savingMark || !attachment.isEditable()) return;
        savingMark = mark.disabled = markup.hidden = true;
        const exact = selected.every(segment => segment.precise);
        let firstPosition;
        try {
          for (const { index, rects, text, comment } of selected) {
            const position = { pageIndex:index, rects };
            firstPosition ||= position;
            const serialized = JSON.stringify(position);
            if (attachment.getAnnotations().some(annotation => annotation.annotationType === type &&
                annotation.annotationPosition === serialized && annotation.annotationComment === comment)) continue;
            const page = view._pdfPages[index];
            const top = Math.round(Math.max(0,(page.viewBox?.[3] || 0) - rects[0][3]));
            const sortIndex = [index, Math.round(10000 - rects[0][3]) * 100, top].map((part,i) =>
              String(Math.min(i ? 999999 : 99999,Math.max(0,part))).padStart(i === 1 ? 6 : 5,"0")).join("|");
            await Zotero.Annotations.saveFromJSON(attachment, {
              key:Zotero.DataObjectUtilities.generateKey(), type, color:"#ffd400",
              text, comment, position, sortIndex, pageLabel:view._pageLabels?.[index] || String(index + 1),
            }, { notifierData:{ zoneTranslatedSelection:true } });
          }
          clearSelection();
          win.getSelection()?.removeAllRanges();
          status.textContent = exact ? "已标注原文对应句，所选译文已写入批注评论。"
            : "当前译文只能定位到段落。已标注对应段落，并写入所选译文。";
          await reader.navigate({ position:firstPosition }).catch(error => Zotero.logError(error));
        } catch (error) { status.textContent = error.message; mark.disabled = false; }
        finally { savingMark = false; }
      };
      mark.addEventListener("click", () => void annotate("highlight"));
      highlight.addEventListener("click", () => void annotate("highlight"));
      underline.addEventListener("click", () => void annotate("underline"));
      let cancel = false, busy = false, languagePair = "", activePage = 0, eventBus;
      const refreshPage = index => {
        const changed = activePage !== index;
        activePage = index;
        placeholder.hidden = pages.has(index);
        placeholder.textContent = "第 " + (index + 1) + " 页尚未翻译。";
        for (const [page, { block }] of pages) block.hidden = page !== index;
        if (changed) { results.scrollTop = 0; clearSelection(); }
      };
      const onPage = event => refreshPage(event.pageNumber - 1);
      const visibility = enabled => {
        panel.hidden = !enabled;
        if (!enabled) clearSelection();
        split.classList.toggle("zone-bilingual", enabled);
        if (enabled && eventBus) refreshPage((view._iframeWindow.PDFViewerApplication.pdfViewer.currentPageNumber || 1) - 1);
      };
      close.addEventListener("click", () => visibility(false));
      stop.addEventListener("click", () => { cancel = true; status.textContent = "正在暂停…"; });

      const run = async all => {
        if (busy) return;
        const provider = engineSelect.value || "google";
        const engine = this.app.research.translationProvider(provider);
        const from = this.app.settings.get("translateFrom") || "en";
        const to = this.app.settings.get("translateTo") || "zh-CN";
        if (from === to) { status.textContent = "请在 Zone 设置中选择不同的原文和译文语言。"; return; }
        if (languagePair && languagePair !== from + "|" + to) {
          pages.clear();
          results.replaceChildren(placeholder);
          refreshPage(activePage);
          save.disabled = true;
        }
        languagePair = from + "|" + to;
        busy = true; cancel = false; engineSelect.disabled = start.disabled = current.disabled = true; stop.disabled = false;
        try {
          status.textContent = "正在读取 PDF…";
          await view.initializedPromise;
          const pdf = view._iframeWindow?.PDFViewerApplication;
          const count = pdf?.pagesCount;
          const pageIndex = reader._internalReader?._state?.primaryViewStats?.pageIndex
            ?? (pdf?.pdfViewer?.currentPageNumber || 1) - 1;
          if (!count) throw new Error("PDF 仍在加载，请稍后重试。");
          for (let i = all ? 0 : pageIndex; i < (all ? count : pageIndex + 1) && !cancel && this.app.alive; i++) {
            status.textContent = `第 ${i + 1}/${count} 页 · ${engine}`;
            if (!pages.has(i)) {
              await view._ensureBasicPageData(i);
              const paragraphs = pageBlocks(view._pdfPages[i]);
              const block = doc.createElement("section");
              add(block, "strong", "第 " + (i + 1) + " 页");
              block.hidden = i !== activePage;
              results.appendChild(block);
              if (i === activePage) placeholder.hidden = true;
              if (!paragraphs.length) add(block, "p", "这一页没有可提取的文字。");
              pages.set(i, { block, paragraphs, translated:[] });
            }
            const { block, paragraphs, translated } = pages.get(i);
            for (let j = translated.length; j < paragraphs.length && !cancel && this.app.alive; j++) {
              const paragraph = paragraphs[j];
              const result = await this.app.research.translate(paragraph.text, { provider, itemID:attachment.id, alignment:true });
              if (!panel.isConnected || !this.app.alive) return;
              translated.push(typeof result === "string" ? result : result.text);
              const output = add(block, "p");
              output.tabIndex = 0;
              for (const segment of alignedSegments(paragraph, result)) {
                const phrase = add(output, "span", segment.translated);
                phrase.dataset.zoneAligned = "";
                segmentNodes.set(phrase, { index:i, ...segment });
              }
              save.disabled = false;
            }
          }
          const translatedPages = [...pages.values()].filter(page => page.translated.length).length;
          status.textContent = cancel ? `已暂停，已输出 ${translatedPages} 页的译文。再次点击可继续。`
            : translatedPages ? `已输出 ${translatedPages} 页的译文。` : "PDF 没有可提取的文字。扫描件可先做 OCR。";
        } catch (error) {
          status.textContent = (error?.message || "翻译服务未完成。") + " 已完成部分保留，重新点击可继续。";
        } finally {
          busy = false; engineSelect.disabled = start.disabled = current.disabled = false; stop.disabled = true;
        }
      };
      start.addEventListener("click", () => void run(true));
      current.addEventListener("click", () => void run(false));
      save.addEventListener("click", async () => {
        save.disabled = true;
        try {
          const parent = attachment.parentItem;
          if (!Zotero.Libraries.get(attachment.libraryID)?.editable) throw new Error("当前文库不可写。");
          const note = new Zotero.Item("note");
          note.libraryID = attachment.libraryID;
          if (parent) note.parentID = parent.id;
          const escape = value => Zotero.Utilities.htmlSpecialChars(value);
          const body = [...pages].sort(([a], [b]) => a - b).filter(([, page]) => page.translated.length)
            .map(([index, page]) => "<h2>第 " + (index + 1) + " 页</h2>" + page.translated.map((text,i) =>
              "<blockquote>" + escape(page.paragraphs[i].text) + "</blockquote><p>" + escape(text) + "</p>").join("")).join("");
          note.setNote("<h1>" + escape(attachment.getDisplayTitle()) + " · 全文翻译</h1>" + body);
          await note.saveTx();
          status.textContent = "双语笔记已保存。";
        } catch (error) { status.textContent = error.message; }
        finally { save.disabled = false; }
      });
      const dispose = () => {
        cancel = true;
        visibility(false);
        panel.remove();
        eventBus?.off("pagechanging", onPage);
        win.removeEventListener("unload", dispose);
        this.panels.delete(doc);
      };
      this.panels.set(doc, { node:panel, dispose, visibility });
      win.addEventListener("unload", dispose);
      split.appendChild(panel);
      visibility(true);
      void Promise.resolve(view.initializedPromise).then(() => {
        if (!panel.isConnected) return;
        const pdf = view._iframeWindow.PDFViewerApplication;
        eventBus = pdf.eventBus;
        eventBus.on("pagechanging", onPage);
        refreshPage((pdf.pdfViewer.currentPageNumber || 1) - 1);
      }).catch(error => Zotero.logError(error));
    }
  }
  return { DocumentTranslation, selectedText, pageParagraphs, pageBlocks, alignedSegments, captionRegions };
});
