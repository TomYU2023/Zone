(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./core.js"));
  else root.ZoneReferencePane = factory(root.ZoneCore);
})(globalThis, function (C) {
  "use strict";
  const XHTML = "http://www.w3.org/1999/xhtml";
  const doiLink = doi => "https://doi.org/" + encodeURIComponent(doi).replace("%2F", "/");
  const normalized = text => String(text || "").normalize("NFKC").toLocaleLowerCase();
  const citationWords = text => normalized(text).replace(/[^\p{L}\p{N}]+/gu, " ").trim();

  function matchCitation(citation, rows) {
    const quote = citation.match(/[“"]([^”"]{12,})[”"]/)?.[1];
    const key = citationWords(quote || citation);
    const year = Number(citation.match(/\b(?:18|19|20)\d{2}\b/)?.[0]);
    const matches = new Map();
    for (const row of rows) {
      if (!row.doi || year && row.year !== year) continue;
      const title = citationWords(row.text);
      if (title.length < 18 || title.split(" ").length < 4 && !/\p{Script=Han}/u.test(title)) continue;
      if (quote ? key === title : (" " + key + " ").includes(" " + title + " ")) matches.set(row.doi, row);
    }
    return matches.size === 1 ? matches.values().next().value : null;
  }

  function matchesReferenceFilter(text, query) {
    const key = citationWords(text);
    const words = citationWords(query).split(" ").filter(word => word && !["and","et","al"].includes(word));
    return words.every(word => key.includes(word));
  }

  function printedReference(citation) {
    const clean = referenceText(citation);
    const quoted = /[“"]([^”"]{12,})[”"]/.exec(clean);
    if (!quoted) return null;
    const authorsAndYear = clean.slice(0, quoted.index);
    const year = /\b(?:18|19|20)\d{2}\b/.exec(authorsAndYear);
    const journal = clean.slice(quoted.index + quoted[0].length).replace(/^[,.;\s]+/, "")
      .split(/,\s*(?:vol(?:ume)?\.?\s|no\.?\s|pp?\.?\s|\d)/i)[0].replace(/[.,;\s]+$/, "");
    return { text:quoted[1].trim(), journal, year:year ? Number(year[0]) : undefined,
      authors:year ? authorsAndYear.slice(0,year.index).replace(/[.(,;\s]+$/, "") : "" };
  }

  function addElement(host, tag, label = "") {
    const node = host.ownerDocument.createElementNS(XHTML, tag);
    node.textContent = label;
    host.appendChild(node);
    return node;
  }

  function collectionPaths(collections) {
    const parents = new Map(collections.map(collection => [collection.id, collection]));
    return collections.map(collection => {
      const names = [collection.name];
      const seen = new Set([collection.id]);
      for (let parent = parents.get(collection.parentID); parent && !seen.has(parent.id); parent = parents.get(parent.parentID)) {
        seen.add(parent.id);
        names.unshift(parent.name);
      }
      return { id:collection.id, path:names.join(" / ") };
    });
  }

  function referenceQuery(value) {
    const raw = String(value || "").replace(/\s+/g, " ").trim();
    const arxiv = raw.match(/^(?:arxiv:\s*|10\.48550\/arxiv\.|https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf)\/)?(\d{4}\.\d{4,5}(?:v\d+)?|[a-z][a-z.-]*\/\d{7}(?:v\d+)?)(?:\.pdf)?$/i)?.[1];
    if (arxiv) return { arxiv, doi:"", query:"" };
    const direct = C.normalizeDOI(raw);
    return { doi:direct.toLowerCase(), query:direct ? "" : raw.slice(0, 350) };
  }

  const entities = {
    amp:"&", lt:"<", gt:">", quot:'"', apos:"'", nbsp:" ", ensp:" ", emsp:" ",
    ndash:"–", mdash:"—", minus:"−", hellip:"…", lsquo:"‘", rsquo:"’", ldquo:"“", rdquo:"”",
  };
  function referenceText(value) {
    return String(value || "").replace(/<\/(?:[\w-]+:)?(?:p|title)\s*>/gi, "\n\n")
      .replace(/<\/?[a-z][^>]*>/gi, "")
      .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, entity) => {
        const key = entity.toLowerCase();
        if (key[0] !== "#") return entities[key] ?? whole;
        const character = key[1] === "x" ? parseInt(key.slice(2), 16) : Number(key.slice(1));
        return character && character <= 0x10ffff && (character < 0xd800 || character > 0xdfff)
          ? String.fromCodePoint(character) : whole;
      })
      .replace(/\r\n?/g, "\n").replace(/[^\S\n]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  function abstractText(value) {
    return referenceText(value).replace(/^(?:(?:Abstract|ABSTRACT|abstract)(?=[\s:：.—–-]|[A-Z]|$)[\s:：.—–-]*)+/, "").trim();
  }

  function workRow(work) {
    const text = referenceText(work?.title?.[0]).replace(/\s+/g, " ");
    const doi = C.normalizeDOI(work?.DOI).toLowerCase();
    if (!text && !doi) return null;
    const year = (work.published || work.issued)?.["date-parts"]?.[0]?.[0];
    const authors = work.author?.map(author => referenceText(author.name || [author.given, author.family].filter(Boolean).join(" ")))
      .filter(Boolean).join(", ") || "";
    const journal = referenceText(work["container-title"]?.[0]);
    const count = work["is-referenced-by-count"];
    const abstract = abstractText(work.abstract);
    const aliases = (work["short-container-title"] || []).map(referenceText).filter(Boolean);
    const issns = Array.isArray(work.ISSN) ? work.ISSN : [];
    return { text:text || doi, doi, authors, journal, year,
      ...(aliases.length && { aliases }), ...(issns.length && { issns }), count:Number.isSafeInteger(count) && count >= 0 ? count : undefined,
      abstract, byline:[authors, year, journal].filter(Boolean).join(" · "), url:C.httpURL(work.URL) };
  }

  function semanticRow(paper) {
    if (!paper?.title) return [];
    return [{ text:referenceText(paper.title), doi:C.normalizeDOI(paper.externalIds?.DOI).toLowerCase(),
      byline:[paper.authors?.slice(0, 3).map(author => author.name).join(", "), paper.year].filter(Boolean).join(" · "),
      url:C.httpURL(paper.url) }];
  }
  class ReferencePane {
    constructor(app) {
      this.app = app;
      this.cache = new Map();
      this.bodies = new WeakMap();
      this.localized = new WeakSet();
      this.citations = new Map();
      this.doiRecords = new Map();
      this.abstracts = new Map();
      this.journalJobs = new Map();
      this.readerDocuments = new Map();
    }

    start() {
      this.id = Zotero.ItemPaneManager.registerSection({
        paneID:"zone-reference-search", pluginID:this.app.id,
        header:{ l10nID:"zone-reference-header", icon:"chrome://zone/content/icons/reference.svg" },
        sidenav:{ l10nID:"zone-reference-sidenav", icon:"chrome://zone/content/icons/reference.svg" },
        onInit:({ doc }) => {
          if (this.localized.has(doc)) return;
          doc.l10n.addResourceIds(["zone-research.ftl"]);
          this.localized.add(doc);
        },
        onItemChange:({ item, setEnabled, tabType }) => setEnabled(tabType !== "reader" &&
          !!this.app.parentItems([item]).length && this.app.settings.get("referencePane") !== false),
        onRender:({ body, item }) => {
          const parent = this.app.parentItems([item])[0];
          if (parent) this.mount(body, parent);
        },
      });
    }

    stop() {
      if (this.id) Zotero.ItemPaneManager.unregisterSection(this.id);
      if (this.folderWindow && !this.folderWindow.closed) this.folderWindow.close();
      for (const [doc, state] of this.readerDocuments) this.releaseReader(doc, state);
      this.cache.clear();
      this.citations.clear();
      this.doiRecords.clear();
      this.abstracts.clear();
      this.journalJobs.clear();
    }

    crossrefRequest(url) {
      const next = (this.crossrefTail || Promise.resolve()).then(() => this.app.research.requestJSON(url));
      // Keep automatic metadata verification from issuing concurrent Crossref requests.
      this.crossrefTail = next.catch(() => {});
      return next;
    }

    async search(text, { titleOnly = false } = {}) {
      const { doi, query, arxiv } = referenceQuery(text);
      if (arxiv) return this.searchArXiv(arxiv);
      if (!doi && query.length < 3) throw new Error("请输入 DOI 或至少三个字符的题名、作者或引文。");
      if (doi) {
        const row = await this.recordForDOI(doi);
        return row ? [row] : [];
      }
      const url = new URL("https://api.crossref.org/works");
      url.searchParams.set(titleOnly ? "query.title" : "query.bibliographic", query);
      url.searchParams.set("rows", "12");
      const result = await this.crossrefRequest(url);
      return (result?.message?.items || []).map(workRow).filter(Boolean);
    }

    async recordForDOI(doi) {
      if (this.doiRecords.has(doi)) return this.doiRecords.get(doi);
      const url = new URL("https://api.crossref.org/works/" + encodeURIComponent(doi));
      const job = this.crossrefRequest(url).then(data => {
        const row = workRow(data?.message);
        return row?.doi === doi ? row : null;
      });
      if (this.doiRecords.size >= 60) this.doiRecords.delete(this.doiRecords.keys().next().value);
      this.doiRecords.set(doi, job);
      try { return await job; }
      catch (error) {
        if (this.doiRecords.get(doi) === job) this.doiRecords.delete(doi);
        throw error;
      }
    }

    async citationAbstract(doi) {
      if (this.abstracts.has(doi)) return this.abstracts.get(doi);
      const job = (async () => {
        const europe = new URL("https://www.ebi.ac.uk/europepmc/webservices/rest/search");
        europe.searchParams.set("query", 'DOI:"' + doi + '"');
        europe.searchParams.set("resultType", "core");
        europe.searchParams.set("format", "json");
        const data = await this.app.research.requestJSON(europe).catch(() => null);
        const direct = data?.resultList?.result?.find(row =>
          row.abstractText && C.normalizeDOI(row.doi).toLowerCase() === doi);
        if (direct) return abstractText(direct.abstractText);
        if (Date.now() < (this.abstractRetryAt || 0)) return "";
        const url = new URL("https://api.semanticscholar.org/graph/v1/paper/DOI:" + encodeURIComponent(doi));
        url.searchParams.set("fields", "abstract,externalIds");
        try {
          const paper = await this.app.research.requestJSON(url);
          return C.normalizeDOI(paper?.externalIds?.DOI).toLowerCase() === doi ? abstractText(paper?.abstract) : "";
        } catch (error) {
          if (/429/.test(error.message)) this.abstractRetryAt = error.retryAt || Date.now() + 60000;
          return "";
        }
      })();
      if (this.abstracts.size >= 60) this.abstracts.delete(this.abstracts.keys().next().value);
      this.abstracts.set(doi, job);
      return job;
    }

    async translateVisible(text, eligible, itemID, onError) {
      if (!text || text.length > 4500 || !eligible() || this.app.settings.get("referenceAutoTranslate") === false) return "";
      const language = key => String(this.app.settings.get(key) || (key === "translateFrom" ? "en" : "zh-CN"));
      const from = language("translateFrom");
      const to = language("translateTo");
      if (from.split(/[-_]/)[0].toLowerCase() === to.split(/[-_]/)[0].toLowerCase()) return "";
      const ready = () => eligible() && this.app.settings.get("referenceAutoTranslate") !== false &&
        from === language("translateFrom") && to === language("translateTo");
      const job = (this.translationTail || Promise.resolve()).then(async () => {
        if (!ready()) return "";
        try {
          const translated = referenceText(await this.app.research.translate(text, { itemID }));
          return ready() && normalized(translated) !== normalized(text) ? translated : "";
        } catch (error) {
          if (eligible()) onError?.(error.message);
          return "";
        }
      });
      this.translationTail = job;
      return job;
    }

    cachedJournalTags(metrics, names) {
      const key = name => referenceText(name).toLowerCase().replace(/^the\s+/, "")
        .replace(/&/g, " and ").replace(/[^\p{L}\p{N}]/gu, "");
      const wanted = new Set(names.map(key).filter(Boolean));
      return Object.entries(metrics.data.journals).find(([name, tags]) =>
        tags?.length && wanted.has(key(name)))?.[1] || [];
    }

    async journalBadges(journal, record = {}, itemID) {
      const metrics = this.app.metrics;
      if (!metrics || !journal) return [];
      const primary = referenceText(journal);
      const alternate = primary.includes("&") ? primary.replace(/\s*&\s*/g, " and ")
        : primary.replace(/\s+and\s+/gi, " & ");
      const names = [...new Set([primary, alternate, ...(record.aliases || [])].map(referenceText).filter(Boolean))];
      if (!names.length) return [];
      const cached = this.cachedJournalTags(metrics, names);
      if (cached.length) return cached;
      // Check the spelled-out form on upgrade, even if the prior ampersand-only lookup was cached as empty.
      const normalized = primary.replace(/\s*&\s*/g, " and ").toLowerCase().replace(/\s+/g, " ");
      if (this.journalJobs.has(normalized)) return this.journalJobs.get(normalized);
      const key = String(this.app.settings.get("easyScholarKey") || "").trim();
      metrics.useScholarKey(key);
      const job = (this.journalTail || Promise.resolve()).then(async () => {
        if (!this.app.alive) return [];
        try {
          const libraryID = itemID && Zotero.Items.get(itemID)?.libraryID;
          if (libraryID && record.issns?.length) {
            for (const issn of record.issns.slice(0,2)) {
              const search = new Zotero.Search();
              search.libraryID = libraryID;
              search.addCondition("ISSN", "contains", issn);
              const ids = await search.search();
              for (const item of Zotero.Items.get(ids.slice(0,20))) {
                if (!item?.deleted && item.isRegularItem()) {
                  const name = item.getField("publicationTitle");
                  if (name && !names.includes(name)) names.push(name);
                }
              }
            }
          }
        } catch (error) { Zotero.logError(error); }
        const related = this.cachedJournalTags(metrics, names);
        if (related.length) return related;
        if (!key) return [];
        if (metrics.retryAt?.journals > Date.now()) throw new Error("EasyScholar 暂不可用");
        if (!metrics.due("journals", normalized)) return [];
        const result = await metrics.lookup(new Map([[normalized,journal]]), "journals", async () => {
          for (const name of names.slice(0,3)) {
            const tags = await metrics.fetchJournal(name,key);
            if (tags.length) return tags;
          }
          return undefined;
        }, undefined, () => {}, true);
        if (result.updated || result.missing) await this.app.saveMetrics();
        if (result.errors) throw new Error(result.issue || "期刊标签查询失败");
        return metrics.data.journals[normalized] || [];
      });
      this.journalJobs.set(normalized,job);
      this.journalTail = job.catch(() => []).finally(() => this.journalJobs.delete(normalized));
      return job;
    }

    async resolveCitation(text, link) {
      const doi = C.normalizeDOI(link || text).toLowerCase();
      if (doi) return { doi };
      if (this.citations.has(text)) return this.citations.get(text);
      const printed = printedReference(text);
      const title = printed?.text.replace(/:(?=\S)/g, ": ");
      const job = this.search(title || text, { titleOnly:!!title }).then(rows => matchCitation(text, rows));
      if (this.citations.size >= 60) this.citations.delete(this.citations.keys().next().value);
      this.citations.set(text, job);
      try { return await job; }
      catch (error) {
        if (this.citations.get(text) === job) this.citations.delete(text);
        throw error;
      }
    }

    readerState(reader, doc) {
      if (this.readerDocuments.has(doc)) return this.readerDocuments.get(doc);
      const style = addElement(doc.head, "style", `
        .zone-reference-float {position:fixed; z-index:1200; display:flex; flex-direction:column;
          inline-size:min(560px,calc(100vw - 24px)); max-block-size:min(68vh,590px); overflow:hidden;
          box-sizing:border-box; border:1px solid color-mix(in srgb,CanvasText 20%,Canvas);
          background:Canvas; color:CanvasText; box-shadow:0 12px 42px #0004; border-radius:12px;
          font:14px/1.5 system-ui,sans-serif; color-scheme:light dark; --zone-reference-accent:#246c63;}
        .zone-ref-float-title {display:flex; align-items:center; justify-content:space-between;
          gap:10px; padding:8px 14px; font-weight:650; font-size:15px;
          background:color-mix(in srgb,var(--zone-reference-accent) 17%,Canvas); cursor:move; touch-action:none;}
        .zone-ref-float-title button {border:0; background:transparent; color:inherit; cursor:pointer;
          min-inline-size:30px; min-block-size:30px; font:20px/1 system-ui;}
        .zone-ref-float-body {min-block-size:0; overflow:auto; overscroll-behavior:contain; padding:8px 12px 12px;}
        .zone-reference-float .zone-ref-original {margin:0 0 10px; padding:8px 10px;
          border-inline-start:3px solid var(--zone-reference-accent); font-size:.96em; color:inherit;
          background:color-mix(in srgb,var(--zone-reference-accent) 9%,Canvas);}
        :is(.citation-popup,.reference-popup):has(.zone-citation-tools) {
          box-sizing:border-box; max-inline-size:calc(100vw - 24px); max-block-size:min(65vh,460px);
          overflow:auto; overscroll-behavior:contain;
        }
        .zone-ref-float-title span {min-width:0; overflow-wrap:anywhere;}
        .zone-citation-badges > * {overflow-wrap:anywhere; max-inline-size:100%;}
        .zone-citation-tools {display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin:7px 0 0;
          padding-block-start:7px; border-block-start:1px solid color-mix(in srgb,CanvasText 14%,Canvas);
          font:14px/1.5 system-ui,sans-serif; color:CanvasText; max-inline-size:540px; --zone-reference-accent:#246c63;}
        .zone-citation-tools button,.zone-citation-tools select,.zone-citation-tools a {font:inherit; color:inherit; padding:3px 7px;
          border:1px solid color-mix(in srgb,CanvasText 17%,Canvas); border-radius:5px;
          background:Canvas; cursor:pointer;}
        .zone-citation-buttons {display:flex; flex-wrap:wrap; gap:5px; align-items:center; margin-block:5px;}
        .zone-citation-tools :is(button,a) {max-inline-size:100%; overflow-wrap:anywhere; white-space:normal;}
        .zone-citation-tools button:hover {background:color-mix(in srgb,var(--zone-reference-accent) 15%,Canvas);}
        .zone-citation-tools .zone-citation-doi {color:LinkText; overflow-wrap:anywhere;}
        .zone-citation-tools .zone-citation-translation {flex-basis:100%; margin:2px 0 0; white-space:pre-wrap;}
        .zone-citation-original {display:none !important;}
        .zone-citation-card {flex-basis:100%; min-width:0; padding:2px 0 8px; margin:0 0 1px;
          border-block-end:1px solid color-mix(in srgb, CanvasText 14%, Canvas);}
        .zone-citation-card h3 {font-size:17px; line-height:1.45; margin:0 0 4px; overflow-wrap:anywhere;}
        .zone-citation-card p {margin:4px 0; overflow-wrap:anywhere;}
        .zone-citation-meta,.zone-citation-original-title {color:color-mix(in srgb,CanvasText 73%,Canvas);}
        .zone-citation-original-title {font-size:.9em;}
        .zone-citation-badges {display:flex; flex-wrap:wrap; gap:5px; margin:6px 0;}
        .zone-citation-badges span {background:color-mix(in srgb,var(--zone-reference-accent) 17%,Canvas); border-radius:4px; padding:1px 6px; font-size:.86em;}
        .zone-citation-card details {margin:6px 0; font-size:.93em;}
        .zone-citation-card summary {cursor:pointer; color:inherit;}
        .zone-citation-card .zone-citation-abstract {max-block-size:min(24vh,154px); overflow:auto; white-space:pre-wrap;
          overscroll-behavior:contain; padding:4px 7px; border-inline-start:2px solid var(--zone-reference-accent);}
        .zone-citation-card .zone-citation-abstract-language {padding:2px 5px; margin-block-start:3px; font-size:.91em;}
        .zone-citation-feedback {flex-basis:100%; margin:0; font-size:.9em;}
      `);
      const close = () => this.releaseReader(doc, state);
      const state = { style, close, panel:null, item:this.app.parentItems([Zotero.Items.get(reader.itemID)])[0] };
      this.readerDocuments.set(doc, state);
      doc.defaultView.addEventListener("unload", close);
      const excluded = String(this.app.settings.get("referenceAutoExclude") || "").split(/[,，\s]+/);
      if (state.item && this.app.settings.get("referenceAuto") === true &&
          !excluded.includes(Zotero.ItemTypes.getName(state.item.itemTypeID))) {
        void this.pdfReferences(reader).catch(() => {});
      }
      return state;
    }

    releaseReader(doc, state) {
      state.removePanel?.();
      state.style.remove();
      for (const node of doc.querySelectorAll(".zone-citation-tools")) node.remove();
      for (const node of doc.querySelectorAll(".zone-citation-original")) node.classList.remove("zone-citation-original");
      doc.defaultView?.removeEventListener("unload", state.close);
      this.readerDocuments.delete(doc);
    }

    toggleReader(reader, anchor) {
      const doc = anchor?.ownerDocument || reader._iframeWindow?.document;
      const state = doc && this.readerDocuments.get(doc);
      if (!state?.panel) return this.openReader(reader, { anchor });
      state.removePanel?.();
    }

    openReader(reader, { anchor, initial = "", quote = "", mode = "references" } = {}) {
      const doc = anchor?.ownerDocument || reader._iframeWindow?.document;
      if (!doc?.body) return;
      const state = this.readerState(reader, doc);
      if (!state.item) return;
      if (state.panel && !initial) { state.panel.focus(); return; }
      state.removePanel?.();
      const panel = addElement(doc.body, "div");
      panel.className = "zone-reference-float";
      panel.setAttribute("role", "complementary");
      panel.setAttribute("aria-label", "Reference");
      panel.tabIndex = -1;
      state.panel = panel;
      const head = addElement(panel, "div");
      head.className = "zone-ref-float-title";
      addElement(head, "span", "Reference · 参考文献");
      const close = addElement(head, "button", "×");
      close.type = "button";
      close.setAttribute("aria-label", "关闭参考文献浮窗");
      const dismiss = () => {
        remove();
        if (anchor?.isConnected) anchor.focus();
      };
      close.addEventListener("click", dismiss);
      panel.addEventListener("keydown", event => {
        if (event.key === "Escape") { event.stopPropagation(); dismiss(); }
      });
      const body = addElement(panel, "div");
      body.className = "zone-ref-float-body";
      this.mount(body, state.item, { initial, quote, auto:true, reader, mode });
      const win = doc.defaultView;
      const place = (x, y) => {
        const maxHeight = Math.min(590, Math.max(120, win.innerHeight * .76), win.innerHeight - 16);
        panel.style.left = Math.max(8, Math.min(x, win.innerWidth - panel.offsetWidth - 8)) + "px";
        panel.style.top = Math.max(8, Math.min(y, win.innerHeight - maxHeight - 8)) + "px";
        panel.style.maxHeight = maxHeight + "px";
      };
      const resize = () => place(panel.offsetLeft, panel.offsetTop);
      const remove = () => {
        win.removeEventListener("resize", resize);
        this.bodies.get(body)?.dispose?.();
        panel.remove();
        if (state.panel === panel) { state.panel = null; state.removePanel = null; }
      };
      state.removePanel = remove;
      win.addEventListener("resize", resize);
      const rect = anchor?.getBoundingClientRect();
      const below = rect && rect.bottom + 8 < win.innerHeight - 210;
      const right = win.innerWidth - panel.offsetWidth - 16;
      place(rect && below ? Math.max(rect.left, 8) : right, rect && below ? rect.bottom + 8 : 60);
      let drag;
      head.addEventListener("pointerdown", event => {
        if (event.button !== 0 || event.target.closest("button")) return;
        event.preventDefault();
        drag = { id:event.pointerId, x:event.clientX - panel.offsetLeft, y:event.clientY - panel.offsetTop };
        head.setPointerCapture(event.pointerId);
      });
      head.addEventListener("pointermove", event => {
        if (drag?.id === event.pointerId) place(event.clientX - drag.x, event.clientY - drag.y);
      });
      head.addEventListener("lostpointercapture", () => { drag = null; });
      panel.focus();
      return panel;
    }

    currentCollection(item, reader) {
      const active = Zotero.getActiveZoteroPane();
      const others = (Zotero.getZoteroPanes?.() || []).filter(pane => pane.collectionsView)
        .sort((a,b) => (b.lastActivated || 0) - (a.lastActivated || 0));
      const pane = [reader?._window?.ZoteroPane, active, ...others].find(candidate => candidate?.collectionsView);
      return C.selectedCollection(pane, item.libraryID);
    }

    saveToCurrent(item, reader, run) {
      const current = this.currentCollection(item, reader);
      if (current) return run(current);
      return this.chooseCollection(item, run, reader, "当前窗口没有选中的同文库文件夹，请选择一个保存位置。");
    }

    chooseCollection(item, run, reader, hint = "") {
      const owner = reader?._window || Zotero.getMainWindow();
      if (this.folderWindow && !this.folderWindow.closed) this.folderWindow.close();
      const folders = collectionPaths(Zotero.Collections.getByLibrary(item.libraryID, true)
        .filter(collection => !collection.deleted));
      const current = this.currentCollection(item, reader);
      this.folderWindow = owner.openDialog("chrome://zone/content/reference-folder.xhtml", "",
        "chrome,resizable,centerscreen,width=600,height=520", {
          folders, selected:current?.id, hint,
          save:async id => {
            const collection = Zotero.Collections.get(id);
            if (!collection || collection.deleted || collection.libraryID !== item.libraryID) {
              throw new Error("这个分类已不可用，请重新打开列表。");
            }
            await run(collection);
          },
        });
    }

    async fillCard(host, title, row, eligible, itemID, actions, inList = false, onRecord) {
      const valid = () => this.app.alive && host.isConnected;
      const printed = inList && !row.doi ? printedReference(row.text) : null;
      let record = printed ? { ...row, ...printed } : row;
      let doi = row.doi;
      if (printed) {
        const match = await this.resolveCitation(row.text).catch(() => null);
        if (match) { record = { ...record, ...match, journal:match.journal || record.journal }; doi = match.doi; }
      }
      if (doi && (!record.journal || !record.abstract || !Number.isSafeInteger(record.count) || record.text === doi)) {
        const canonical = await this.recordForDOI(doi).catch(() => null);
        if (canonical) record = { ...record, ...canonical, text:canonical.text === doi ? record.text : canonical.text,
          journal:canonical.journal || record.journal, abstract:canonical.abstract || record.abstract,
          count:canonical.count ?? record.count };
      }
      if (!valid()) return;
      host.querySelector(".zone-ref-loading")?.remove();
      title.textContent = record.text;
      onRecord?.(record);
      const count = record.count ?? this.app.metrics?.data.counts[doi];
      const meta = [record.authors, record.journal, record.year, Number.isSafeInteger(count) ? "被引 " + count.toLocaleString()
        : inList ? "被引数暂无数据" : ""]
        .filter(Boolean).join(" · ");
      const byline = addElement(host, "p", meta || doi || "");
      byline.className = "zone-citation-meta zone-ref-byline";
      const badges = addElement(host, "div");
      badges.className = "zone-citation-badges";
      if (actions) host.append(actions);
      const abstractHost = addElement(host, "div");
      const translationStatus = addElement(host, "p");
      translationStatus.className = "zone-ref-byline";
      translationStatus.hidden = true;
      const translate = async (text, output, caption) => {
        const translated = await this.translateVisible(text, () => valid() && eligible(), itemID, message => {
          translationStatus.textContent = message;
          translationStatus.hidden = false;
        });
        if (!translated || !valid()) return;
        output.textContent = translated;
        const original = output.ownerDocument.createElementNS(XHTML, "details");
        if (caption === "标题原文") original.className = "zone-citation-original-title";
        addElement(original, "summary", caption);
        addElement(original, "p", text);
        output.after(original);
      };
      const headline = record.text && record.text !== doi ? translate(record.text, title, "标题原文") : Promise.resolve();
      if (record.journal) {
        const badgeStatus = addElement(badges, "small", "正在查找期刊标签…");
        void this.journalBadges(record.journal, record, itemID).then(tags => {
          if (!valid()) return;
          if (tags.length) {
            badgeStatus.remove();
            for (const tag of tags) addElement(badges, "span", tag);
          } else {
            badgeStatus.textContent = this.app.settings.get("easyScholarKey") ?
              "暂无期刊标签" : "期刊标签可在 Zone 设置中连接 EasyScholar";
          }
        }).catch(() => {
          if (valid()) badgeStatus.textContent = "期刊标签暂不可用";
        });
      }
      const abstract = record.abstract || (doi && this.citationAbstract(doi));
      void Promise.resolve(abstract).then(async description => {
        if (!valid()) return;
        if (!description && (doi || printed)) {
          addElement(abstractHost, "p", "数据源暂无可用摘要").className = "zone-ref-byline";
        }
        if (description) {
          const details = addElement(abstractHost, "details");
          addElement(details, "summary", "摘要");
          const output = addElement(details, "p", description);
          output.className = "zone-citation-abstract";
          details.open = true;
          await headline;
          await translate(description, output, "摘要原文");
        }
      }).catch(error => Zotero.logError(error));
    }

    enhanceCitations(reader, doc) {
      const state = this.readerState(reader, doc);
      const { item } = state;
      const rows = [...doc.querySelectorAll(".citation-popup .reference-row, .reference-popup .reference-row")];
      for (const row of rows) {
        const original = row.firstElementChild;
        const citation = original?.textContent?.trim();
        if (!citation) continue;
        const old = row.querySelector(".zone-citation-tools");
        if (old?.dataset.citation === citation) continue;
        old?.remove();
        original.classList.remove("zone-citation-original");
        const bar = addElement(row, "div");
        bar.className = "zone-citation-tools";
        bar.dataset.citation = citation;
        const actions = addElement(bar, "div");
        actions.className = "zone-citation-buttons";
        const printedLink = [...original.querySelectorAll("a[href]")].find(link => /^https?:\/\/(?:dx\.)?doi\.org\//i.test(link.href));
        let doi = C.normalizeDOI(printedLink?.href || citation).toLowerCase();
        const button = (label, run) => {
          const control = addElement(actions, "button", label);
          control.type = "button";
          control.addEventListener("click", async event => {
            event.stopPropagation();
            control.disabled = true;
            try { await run(control, event); }
            catch (error) { this.app.alert(error.message); }
            finally { control.disabled = false; }
          });
          return control;
        };
        const showDoi = () => {
          if (bar.querySelector(".zone-citation-doi")) return;
          const link = addElement(actions, "a", "打开 DOI");
          link.className = "zone-citation-doi";
          link.href = doiLink(doi);
          link.title = link.href;
          link.addEventListener("click", event => {
            event.preventDefault();
            event.stopPropagation();
            Zotero.launchURL(link.href);
          });
          button("复制 DOI", control => {
            Zotero.Utilities.Internal.copyTextToClipboard(doi);
            control.textContent = "已复制 DOI";
          });
          actions.prepend(link);
          if (item && doi !== ZoneBibliometrics.doiKey(item) && item.isEditable()) {
            const feedback = text => {
              const note = bar.querySelector(".zone-citation-feedback") || addElement(bar, "p");
              note.className = "zone-citation-feedback";
              note.setAttribute("role", "status");
              note.textContent = text;
            };
            const write = async collection => {
              await this.app.research.importReference(doi, item, collection);
              remove.hidden = false;
              feedback("已导入「" + collection.name + "」并关联。");
            };
            button("保存到当前文件夹", () => this.saveToCurrent(item, reader, write));
            button("保存到…", () => this.chooseCollection(item, write, reader));
            const remove = button("取消关联", async control => {
              const linked = this.linked(item, doi);
              if (linked) await this.unlink(item, linked);
              control.hidden = true;
              feedback("已取消关联。");
            });
            remove.hidden = !this.linked(item, doi);
          }
        };
        button("翻译引文", async control => {
          const existing = bar.querySelector(".zone-citation-translation");
          if (existing) { existing.remove(); control.textContent = "翻译引文"; return; }
          const translation = await this.app.research.translate(citation);
          addElement(bar, "p", translation).className = "zone-citation-translation";
          control.textContent = "收起翻译";
        });
        if (item) button("全网检索…", control => this.openReader(reader, {
          anchor:control, initial:doi || citation, quote:citation, mode:"web",
        }));
        if (doi) showDoi();
        if (this.app.settings.get("referenceHoverLookup") !== false) {
          const resolve = async () => {
            if (!bar.isConnected) return;
            state.activeCitation = bar;
            if (bar.dataset.lookup || !bar.isConnected) return;
            bar.dataset.lookup = "started";
            try {
              const match = doi ? null : await this.resolveCitation(citation);
              if (!bar.isConnected) return;
              if (!doi && match) { doi = match.doi; showDoi(); }
              if (!doi) return;
              const record = match?.abstract ? match : await this.recordForDOI(doi).catch(() => null) || match;
              if (!record || !bar.isConnected) return;
              const card = addElement(bar, "div");
              card.className = "zone-citation-card";
              const title = addElement(card, "h3", record.text);
              const raw = addElement(card, "details");
              addElement(raw, "summary", "原始引文");
              addElement(raw, "p", citation);
              original.classList.add("zone-citation-original");
              bar.prepend(card);
              const info = doc.createElementNS(XHTML, "div");
              card.insertBefore(info, raw);
              await this.fillCard(info, title, record, () => state.activeCitation === bar &&
                doc.visibilityState !== "hidden" && card.getClientRects().length > 0, item?.id, actions);
            } catch { /* The native citation and the explicit search remain usable. */ }
          };
          bar.addEventListener("focusin", resolve);
          bar.addEventListener("pointerenter", resolve);
          if (rows.length === 1) setTimeout(resolve, 300);
        }
      }
    }

    async searchArXiv(id) {
      const url = new URL("https://export.arxiv.org/api/query");
      url.searchParams.set("id_list", id);
      const win = Zotero.getMainWindow();
      const response = await win.fetch(url.href, { credentials:"omit", redirect:"error", signal:win.AbortSignal.timeout(12000) });
      if (!response.ok) throw new Error("arXiv 返回 HTTP " + response.status);
      const feed = new DOMParser().parseFromString(await response.text(), "application/xml");
      const entries = feed.getElementsByTagNameNS("http://www.w3.org/2005/Atom", "entry");
      return [...entries].flatMap(entry => {
        const read = name => entry.getElementsByTagNameNS("http://www.w3.org/2005/Atom", name)[0]?.textContent?.trim();
        const link = C.httpURL(read("id"));
        if (!link || new URL(link).hostname !== "arxiv.org") return [];
        const doi = C.normalizeDOI(entry.getElementsByTagNameNS("http://arxiv.org/schemas/atom", "doi")[0]?.textContent).toLowerCase();
        const authors = [...entry.getElementsByTagNameNS("http://www.w3.org/2005/Atom", "author")].slice(0, 3)
          .map(author => author.textContent.trim()).join(", ");
        return [{ text:read("title")?.replace(/\s+/g, " ") || id, doi, url:link.replace(/^http:/, "https:"),
          byline:["arXiv", authors, read("published")?.slice(0,4)].filter(Boolean).join(" · ") }];
      });
    }

    async pdfReferences(reader, refresh = false, page = null) {
      const attachment = Zotero.Items.get(reader.itemID);
      if (!attachment?.isPDFAttachment()) return { source:"本 PDF 参考文献", rows:[] };
      const key = `reader-pdf:${attachment.id}:${page ?? "all"}`;
      if (!refresh && this.cache.has(key)) return this.cache.get(key);
      const job = Zotero.PDFWorker.getFullText(attachment.id, page == null ? undefined : page + 1)
        .then(({ text }) => ({
          source:page == null ? "本 PDF 参考文献" : `本 PDF 参考文献 · 截至第 ${page + 1} 页`,
          rows:ZoneResearchTools.pdfReferences(text || ""),
        }));
      if (this.cache.size >= 50) this.cache.delete(this.cache.keys().next().value);
      this.cache.set(key, job);
      try { return await job; }
      catch (error) { if (this.cache.get(key) === job) this.cache.delete(key); throw error; }
    }

    async references(item, source, refresh = false) {
      const key = item.libraryID + ":" + item.key + ":" + source + ":" + ZoneBibliometrics.doiKey(item);
      if (!refresh && this.cache.has(key)) return this.cache.get(key);
      const job = this.loadReferences(item, source);
      if (this.cache.size >= 50) this.cache.delete(this.cache.keys().next().value);
      this.cache.set(key, job);
      try { return await job; }
      catch (error) { if (this.cache.get(key) === job) this.cache.delete(key); throw error; }
    }

    async loadReferences(item, source) {
      if (source === "auto") return this.app.research.references(item);
      if (source === "pdf") return { source:"本机 PDF", rows:await this.app.research.localReferences(item) };
      const doi = ZoneBibliometrics.doiKey(item);
      if (!doi) return { source, rows:[] };
      if (source === "Crossref") {
        const record = (await this.app.research.requestJSON(new URL("https://api.crossref.org/works/" + encodeURIComponent(doi))))?.message;
        return { source, rows:C.normalizeDOI(record?.DOI).toLowerCase() === doi ? ZoneResearchTools.referenceRows(record.reference) : [] };
      }
      const url = new URL("https://api.semanticscholar.org/graph/v1/paper/DOI:" + encodeURIComponent(doi) + "/references");
      url.searchParams.set("fields", "title,authors,year,externalIds,url");
      url.searchParams.set("limit", "100");
      const response = await this.app.research.requestJSON(url);
      const rows = (response?.data || []).flatMap(entry => semanticRow(entry.citedPaper));
      return { source:"Semantic Scholar（最多 100 条）", rows };
    }

    async recommendations(item) {
      const source = "Semantic Scholar 推荐";
      const doi = ZoneBibliometrics.doiKey(item);
      if (!doi) return { source, rows:[] };
      const url = new URL("https://api.semanticscholar.org/recommendations/v1/papers/forpaper/DOI:" + encodeURIComponent(doi));
      url.searchParams.set("fields", "title,authors,year,externalIds,url");
      url.searchParams.set("limit", "15");
      const response = await this.app.research.requestJSON(url);
      return { source, rows:(response?.recommendedPapers || []).flatMap(semanticRow) };
    }

    linked(item, doi) {
      return (item.relatedItems || []).map(key => Zotero.Items.getByLibraryAndKey(item.libraryID, key))
        .find(related => related && !related.deleted && ZoneBibliometrics.doiKey(related) === doi);
    }

    async unlink(source, target) {
      if (!source.isEditable() || !target.isEditable()) throw new Error("条目所在文库不可写。");
      await Zotero.DB.executeTransaction(async () => {
        if (source.removeRelatedItem(target)) await source.save();
        if (target.removeRelatedItem(source)) await target.save();
      });
    }

    mount(body, item, { initial = "", quote = "", auto = false, reader, mode = "references" } = {}) {
      const doc = body.ownerDocument;
      const previous = this.bodies.get(body);
      if (previous?.id === item.id && !initial && body.firstChild) return;
      previous?.dispose?.();
      const state = { id:item.id, mode };
      const scopes = {
        references:{ rows:[], input:"", filter:"", status:"", revision:0 },
        web:{ rows:[], input:initial, filter:"", status:"输入题名、DOI 或引文，点击「全网检索」。", revision:0 },
      };
      const current = () => scopes[state.mode];
      this.bodies.set(body, state);
      const el = addElement;
      const wrap = doc.createElementNS(XHTML, "div");
      wrap.className = "zone-reference-pane";
      const css = el(wrap, "style");
      css.textContent = `
        .zone-reference-pane {font:inherit; color:inherit; padding:4px 2px; --zone-ref-edge:color-mix(in srgb,currentColor 16%,transparent);}
        .zone-reference-pane .zone-ref-bar {display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:8px;}
        .zone-reference-pane .zone-ref-modes button[aria-pressed="true"] {
          background:color-mix(in srgb,#246c63 19%,Canvas);border-color:color-mix(in srgb,#246c63 58%,Canvas);font-weight:600;
        }
        .zone-reference-pane input {min-width:0;flex:1; padding:6px 9px; font:inherit; color:CanvasText;
          border:1px solid var(--zone-ref-edge); border-radius:6px; background:Canvas;}
        .zone-reference-pane button,.zone-reference-pane select {font:inherit;border:1px solid var(--zone-ref-edge);
          border-radius:6px;padding:4px 8px;background:Canvas;color:CanvasText;min-height:26px;}
        .zone-reference-pane button:not(:disabled) {cursor:pointer;}
        .zone-reference-pane button:hover {background:color-mix(in srgb,#246c63 14%,Canvas);}
        .zone-reference-pane article {border-block-end:1px solid var(--zone-ref-edge);padding:9px 0;overflow-wrap:anywhere;}
        .zone-reference-pane article:last-child {border-block-end:0;}
        .zone-reference-pane article p {white-space:pre-wrap;margin:0 0 5px;}
        .zone-reference-pane article .zone-ref-bar {margin:6px 0;}
        .zone-reference-pane article button {font-size:.87em;}
        .zone-reference-pane .zone-ref-byline,.zone-reference-pane .zone-ref-note {color:GrayText;font-size:.91em;}
        .zone-reference-pane .zone-ref-literature-text {font-size:1.05em; font-weight:650;}
        .zone-reference-pane article details {margin:5px 0;}
        .zone-reference-pane article details > p {max-height:13em; overflow:auto;}
        .zone-reference-pane .zone-citation-badges {display:flex; gap:4px; flex-wrap:wrap; margin:5px 0;}
        .zone-reference-pane .zone-citation-badges span {background:color-mix(in srgb,#318477 16%,Canvas); border-radius:4px; padding:1px 5px;}
        .zone-reference-pane .zone-ref-literature-text {cursor:text;}
        .zone-reference-pane form > input {flex:1 1 11em;}
        .zone-reference-pane :is(input,select,button) {max-inline-size:100%; box-sizing:border-box;}
        .zone-reference-pane button {white-space:normal; overflow-wrap:anywhere;}
        .zone-reference-pane .zone-citation-badges small {color:GrayText;}
        .zone-reference-pane [hidden] {display:none!important;}
      `;
      const modeBar = el(wrap, "div");
      modeBar.className = "zone-ref-bar zone-ref-modes";
      modeBar.setAttribute("role", "group");
      modeBar.setAttribute("aria-label", "参考文献检索范围");
      const localMode = el(modeBar, "button", reader ? "本 PDF 参考文献" : "本篇参考文献");
      const webMode = el(modeBar, "button", "全网检索");
      localMode.type = webMode.type = "button";
      const contextQuote = quote ? el(wrap, "blockquote", quote) : null;
      if (contextQuote) contextQuote.className = "zone-ref-original";
      const row = el(wrap, "form");
      row.className = "zone-ref-bar";
      const input = el(row, "input");
      input.type = "search";
      input.placeholder = "题名、DOI、arXiv 或引文";
      input.setAttribute("aria-label", "Reference 检索");
      input.value = initial;
      const submit = el(row, "button", "检索");
      submit.type = "submit";
      const tools = el(wrap, "div");
      tools.className = "zone-ref-bar";
      const source = el(tools, "select");
      source.setAttribute("aria-label", "参考文献来源");
      for (const [value,label] of [["auto","智能选源"],["pdf","本机 PDF"],["Crossref","Crossref"],["semantic","Semantic Scholar"]]) {
        el(source, "option", label).value = value;
      }
      source.value = this.app.settings.get("referenceSource") || "auto";
      if (!source.value) source.value = "auto";
      const reload = el(tools, "button", "本篇参考文献");
      if (reader) reload.title = "Ctrl / ⌘ 点击，可解析到当前页";
      const recommend = el(tools, "button", "相关推荐");
      const canRecommend = !!ZoneBibliometrics.doiKey(item);
      recommend.disabled = !canRecommend;
      if (!canRecommend) recommend.title = "条目需有 DOI";
      const copy = el(tools, "button", "复制全部");
      const zoomList = step => {
        state.zoom = Math.max(.8, Math.min(1.3, (state.zoom || 1) + step * .1));
        list.style.fontSize = state.zoom + "em";
      };
      for (const [label, size] of [["A−", -1], ["A+", 1]]) {
        const zoom = el(tools, "button", label);
        zoom.title = size > 0 ? "放大列表字号" : "缩小列表字号";
        zoom.addEventListener("click", () => zoomList(size));
      }
      const filter = el(tools, "input");
      filter.type = "search";
      filter.placeholder = "筛选结果";
      filter.setAttribute("aria-label", "筛选结果");
      filter.hidden = true;
      const showFilter = el(tools, "button", "筛选");
      showFilter.addEventListener("click", () => {
        scopes.web.showFilter = !scopes.web.showFilter;
        filter.hidden = !scopes.web.showFilter;
        if (filter.hidden) { filter.value = scopes.web.filter = ""; render(); } else filter.focus();
      });
      const status = el(wrap, "p", "可检索引文，或读取本篇文献的参考文献。");
      status.className = "zone-ref-note";
      status.setAttribute("role", "status");
      const list = el(wrap, "div");
      wrap.addEventListener("wheel", event => {
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        zoomList(Math.sign(-event.deltaY));
      });
      body.replaceChildren(wrap);
      const text = row => [row.text, row.byline, row.doi && doiLink(row.doi)].filter(Boolean).join("\n");
      const filtered = () => current().rows.filter(row => matchesReferenceFilter(text(row), current().filter));
      const copyAll = () => Zotero.Utilities.Internal.copyTextToClipboard(filtered().map(text).join("\n\n"));
      const btn = (host, caption, run, hint = "") => {
        const button = el(host, "button", caption);
        button.type = "button";
        if (hint) button.title = hint;
        button.addEventListener("click", async event => {
          button.disabled = true;
          try { await run(event, button); }
          catch (error) { status.textContent = error.message; }
          finally { button.disabled = false; }
        });
        return button;
      };
      const win = doc.defaultView;
      const scrollHost = body.closest(".zone-ref-float-body");
      let jobs = [], running = 0, frame = 0;
      const active = () => this.bodies.get(body) === state && wrap.isConnected;
      const pump = () => {
        if (!active()) return;
        while (running < 2) {
          const job = jobs.find(job => job.queued && !job.started);
          if (!job) break;
          job.started = true;
          running++;
          void job.run().catch(error => Zotero.logError(error)).finally(() => {
            running--;
            pump();
          });
        }
      };
      const schedule = () => {
        if (frame) return;
        frame = win.requestAnimationFrame(() => {
          frame = 0;
          if (!active()) return;
          const viewport = scrollHost?.getBoundingClientRect();
          const top = Math.max(0, viewport?.top ?? 0) - 100;
          const bottom = Math.min(win.innerHeight, viewport?.bottom ?? win.innerHeight) + 120;
          for (const job of jobs) {
            if (job.started || job.queued) continue;
            const card = job.card.getBoundingClientRect();
            if (card.height > 0 && card.bottom >= top && card.top <= bottom) job.queued = true;
          }
          pump();
        });
      };
      doc.addEventListener("scroll", schedule, true);
      win.addEventListener("resize", schedule);
      const dispose = state.dispose = () => {
        if (frame) win.cancelAnimationFrame(frame);
        jobs = [];
        doc.removeEventListener("scroll", schedule, true);
        win.removeEventListener("resize", schedule);
        win.removeEventListener("unload", dispose);
      };
      win.addEventListener("unload", dispose);
      const render = () => {
        jobs = [];
        list.replaceChildren();
        const scope = current();
        const results = filtered();
        copy.disabled = !results.length;
        const limit = scope.limit || 40;
        status.textContent = scope.filter && scope.rows.length
          ? `${scope.status} · 当前筛选 ${results.length} 条` : scope.status;
        for (const result of results.slice(0, limit)) {
          const card = el(list, "article");
          const title = el(card, "p", result.text);
          title.className = "zone-ref-literature-text";
          const info = el(card, "div");
          if (result.doi) {
            const loading = el(info, "p", "正在补全文献信息…");
            loading.className = "zone-ref-note zone-ref-loading";
          }
          const bar = el(card, "div");
          bar.className = "zone-ref-bar";
          let resolved = result;
          jobs.push({ card, queued:jobs.length < 5,
            run:() => this.fillCard(info, title, result, () => active() && card.isConnected, item.id, bar, true, record => {
              const hadDOI = resolved.doi;
              resolved = record;
              if (resolved.doi !== hadDOI) renderActions();
            }) });
          const edit = () => {
            setMode("web");
            input.value = current().input = result.text;
            input.focus();
            input.select();
          };
          let hold;
          let held = false;
          title.addEventListener("pointerdown", event => {
            if (event.button !== 0 || event.ctrlKey || event.metaKey) return;
            held = false;
            hold = setTimeout(() => { held = true; edit(); }, 600);
          });
          for (const type of ["pointerup", "pointerout", "pointercancel"]) {
            title.addEventListener(type, () => clearTimeout(hold));
          }
          title.addEventListener("click", event => {
            if (held || doc.defaultView.getSelection()?.toString()) return;
            const link = resolved.doi ? doiLink(resolved.doi) : resolved.url;
            if ((event.ctrlKey || event.metaKey) && link) Zotero.launchURL(link);
            else Zotero.Utilities.Internal.copyTextToClipboard(text(resolved));
          });
          const renderActions = () => {
            bar.replaceChildren();
            const doi = resolved.doi;
            const link = doi ? doiLink(doi) : resolved.url;
            if (!doi) btn(bar, "复制", () => Zotero.Utilities.Internal.copyTextToClipboard(text(resolved)));
            if (doi) btn(bar, "复制 DOI", () => Zotero.Utilities.Internal.copyTextToClipboard(doi));
            if (link) btn(bar, "打开", () => Zotero.launchURL(link));
            const linked = doi && this.linked(item, doi);
            if (linked && item.isEditable()) btn(bar, "取消关联", async () => { await this.unlink(item, linked); renderActions(); },
              "仅移除双向关联，保留原文献条目");
            if (doi && item.isEditable() && doi !== ZoneBibliometrics.doiKey(item)) {
              const write = async collection => {
                await this.app.research.importReference(doi, item, collection);
                if (scope === current()) status.textContent = collection ? "已导入「" + collection.name + "」并关联。" : "已导入并关联。";
                if (card.isConnected) renderActions();
              };
              btn(bar, "保存到当前文件夹", () => this.saveToCurrent(item, reader, write));
              btn(bar, "保存到…", () => this.chooseCollection(item, write, reader));
            } else if (!doi) btn(bar, "全网核对…", edit);
          };
          renderActions();
        }
        if (results.length > limit) btn(list, `显示更多（${results.length - limit} 条）`, () => { scope.limit = limit + 40; render(); });
        pump();
        schedule();
      };
      const syncControls = () => {
        const local = state.mode === "references";
        localMode.setAttribute("aria-pressed", String(local));
        webMode.setAttribute("aria-pressed", String(!local));
        input.placeholder = local ? "筛选本篇作者、年份、标题或 DOI" : "全网检索题名、DOI、arXiv 或引文";
        input.setAttribute("aria-label", input.placeholder);
        submit.textContent = local ? "筛选本篇" : "全网检索";
        if (contextQuote) contextQuote.hidden = local;
        reload.textContent = "重新读取";
        reload.hidden = !local;
        source.hidden = !local || !!reader;
        recommend.hidden = local;
        showFilter.hidden = local;
        filter.hidden = local || !scopes.web.showFilter;
        submit.disabled = !local && current().loading;
        reload.disabled = !!current().loading;
        recommend.disabled = !canRecommend || !!current().loading;
      };
      const perform = async (operation, refresh = false) => {
        const local = operation === "references" || operation === "page";
        const scope = scopes[local ? "references" : "web"];
        const seq = ++scope.revision;
        scope.loading = true;
        scope.status = local ? (reader ? "正在读取本 PDF 的参考文献…" : "正在读取本篇参考文献…")
          : operation === "search" ? "正在全网检索…" : "正在请求全网相关推荐…";
        if (scope === current()) { syncControls(); render(); }
        try {
          let result;
          if (operation === "search") {
            result = { source:referenceQuery(scope.input).arxiv ? "全网检索 · arXiv" : "全网检索 · Crossref",
              rows:await this.search(scope.input) };
          } else if (operation === "recommended") {
            result = await this.recommendations(item);
            result.source = "全网推荐 · " + result.source;
          } else if (reader) {
            const view = reader._internalReader?._state;
            const index = (view?.primary === false ? view?.secondaryViewStats : view?.primaryViewStats)?.pageIndex;
            result = await this.pdfReferences(reader, refresh, operation === "page" && Number.isSafeInteger(index) ? index : null);
          } else {
            result = await this.references(item, source.value, refresh);
            result.source = "本篇参考文献" + (result.source ? " · " + result.source : "");
          }
          if (seq !== scope.revision || !active()) return;
          scope.rows = result.rows;
          scope.loaded = true;
          scope.limit = 40;
          if (!local) scope.filter = "";
          scope.status = scope.rows.length ? `${result.source} · ${scope.rows.length} 条`
            : local && reader ? "本 PDF 中未识别到参考文献。可在「全网检索」中另行查找。" : "没有查到可用记录。";
        } catch (error) {
          if (seq === scope.revision) scope.status = !local && /\b429\b/.test(error.message)
            ? "全网检索服务暂时限流，请稍后重试。" : error.message;
        } finally {
          if (seq === scope.revision && active()) {
            scope.loading = false;
            if (scope === current()) {
              filter.value = local ? "" : scope.filter;
              syncControls();
              render();
            }
          }
        }
      };
      const setMode = next => {
        state.mode = next;
        const scope = current();
        input.value = scope.input;
        filter.value = next === "web" ? scope.filter : "";
        syncControls();
        render();
        if (next === "references" && !scope.loading && !scope.loaded) void perform("references");
      };
      localMode.addEventListener("click", () => setMode("references"));
      webMode.addEventListener("click", () => { setMode("web"); input.focus(); });
      input.addEventListener("input", () => {
        current().input = input.value;
        if (state.mode === "references" && !input.value) {
          current().filter = "";
          render();
        }
      });
      row.addEventListener("submit", event => {
        event.preventDefault();
        const scope = current();
        scope.input = input.value.trim();
        if (state.mode === "web") void perform("search");
        else { scope.filter = scope.input; scope.limit = 40; render(); }
      });
      reload.addEventListener("click", event => {
        void perform(reader && (event.ctrlKey || event.metaKey) ? "page" : "references", true);
      });
      recommend.addEventListener("click", () => void perform("recommended"));
      source.addEventListener("change", () => void perform("references"));
      filter.addEventListener("input", () => { scopes.web.filter = filter.value; render(); });
      copy.addEventListener("click", copyAll);
      status.addEventListener("dblclick", () => { if (current().rows.length) copyAll(); });
      syncControls();
      render();
      if (auto && mode === "references") void perform("references");
    }
  }

  return { ReferencePane, referenceQuery, matchCitation, workRow, collectionPaths, printedReference, matchesReferenceFilter };
});
