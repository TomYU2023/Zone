(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ZoneLibraryViews = factory();
})(globalThis, function () {
  "use strict";
  const HTML = "http://www.w3.org/1999/xhtml";
  const modes = { gallery:"文献画廊", annotations:"批注浏览", notes:"笔记汇总", graph:"文献关系图" };
  const glyphs = { gallery:"▦", notes:"▧", annotations:"▤", graph:"⌘" };
  const types = { items:"条目", pdf:"PDF", notes:"笔记", annotations:"批注" };
  const statuses = [["待读", /^\/?(?:unread|to[ -]?read|待读|未读)$/i], ["阅读中", /^\/?(?:reading|in progress|阅读中|在读)$/i],
    ["已读", /^\/?(?:read|done|已读|读过|读完)$/i]];
  const traceTypes = {
    upstream:{label:"参考文献", detail:"中心文献引用了它", color:"#5185c7"},
    downstream:{label:"后续引用", detail:"它引用了中心文献", color:"#bf775c"},
    related:{label:"相似文献", detail:"数据库推荐的相关研究", color:"#5a9b87"},
  };
  const localTypes = {
    related:{label:"Zotero 关联", color:"#5777ad"},
    author:{label:"同名作者", color:"#398c80"},
  };
  const newCamera = () => ({ x:0, y:0, scale:1 });
  const cleanTag = tag => String(tag || "").trim().replace(/^[*＊]+\s*/u, "");
  const folded = text => String(text || "").normalize("NFKC").toLocaleLowerCase();
  const colorOf = color => /^#[0-9a-f]{6}$/i.test(color) ? color : "#7a8a9c";
  const itemKey = item => item.libraryID + ":" + item.key;
  const escapeHTML = text => String(text || "").replace(/[&<>"']/g, char =>
    ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[char]);

  function annotationMatches(row, query, color, tag) {
    const tags = (row.tags || []).map(cleanTag);
    const searchable = folded([row.title, row.text, row.comment, ...tags].join(" "));
    return (!color || color === row.color) && (!tag || tags.includes(tag))
      && folded(query).trim().split(/\s+/).every(word => searchable.includes(word));
  }

  function boardGroups(rows, mode) {
    const groups = new Map();
    for (const row of rows) {
      let key;
      if (mode === "year") key = row.year || "年份未知";
      else if (mode === "type") key = row.itemType || "其他";
      else key = statuses.find(([, pattern]) => row.tags.some(tag => pattern.test(tag)))?.[0] || "未标记";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    if (mode === "status") {
      return new Map([...statuses.map(([label]) => label), "未标记"]
        .filter(key => groups.has(key)).map(key => [key, groups.get(key)]));
    }
    return groups;
  }

  function buildGraph(records, sharedAuthors) {
    const nodes = records.map(record => ({ ...record, type:"article" }));
    const known = new Set(nodes.map(node => node.id));
    const edges = [];
    const existing = new Set();
    const authors = new Map();
    for (const record of records) {
      for (const target of record.related) {
        if (!known.has(target) || target === record.id) continue;
        const key = [record.id, target].sort().join("\x00");
        if (existing.has(key)) continue;
        edges.push({ from:record.id, to:target, type:"related" });
        existing.add(key);
      }
      if (!sharedAuthors) continue;
      for (const name of new Set(record.authors)) {
        const key = folded(name);
        if (!authors.has(key)) authors.set(key, { label:name, works:new Set() });
        authors.get(key).works.add(record.id);
      }
    }
    for (const [key, { label, works }] of authors) {
      if (!key || works.size < 2) continue;
      const id = "author:" + key;
      nodes.push({ id, label, type:"author", works:[...works] });
      for (const work of works) edges.push({ from:work, to:id, type:"author" });
    }
    return { nodes, edges };
  }

  function graphPositions({ nodes, edges }) {
    const center = [480,183];
    const positions = new Map(nodes.map((node, index) => {
      const angle = index * 2.39996323;
      const radius = Math.sqrt((index + 1) / Math.max(1, nodes.length));
      return [node.id, [center[0] + Math.cos(angle) * radius * 385, center[1] + Math.sin(angle) * radius * 132]];
    }));
    const points = [...positions.values()];
    for (let step = 0; step < 45; step++) {
      const cooling = 1 - step / 50;
      for (let i = 0; i < points.length; i++) {
        const point = points[i];
        for (const other of points.slice(i + 1)) {
          const dx = point[0] - other[0], dy = point[1] - other[1];
          const factor = cooling * 215 / Math.max(300, dx * dx + dy * dy);
          point[0] += dx * factor; point[1] += dy * factor;
          other[0] -= dx * factor; other[1] -= dy * factor;
        }
      }
      for (const edge of edges) {
        const left = positions.get(edge.from), right = positions.get(edge.to);
        const dx = left[0] - right[0], dy = left[1] - right[1];
        const strength = cooling * .055 * Math.max(0, 1 - 94 / Math.max(1, Math.hypot(dx, dy)));
        left[0] -= strength * dx; left[1] -= strength * dy;
        right[0] += strength * dx; right[1] += strength * dy;
      }
      for (const point of points) {
        point[0] = Math.min(875, Math.max(85, point[0]));
        point[1] = Math.min(310, Math.max(44, point[1]));
      }
    }
    return positions;
  }

  function zoomGraph(camera, factor, anchor) {
    const scale = Math.min(4, Math.max(.45, camera.scale * factor));
    const ratio = scale / camera.scale;
    return { scale, x:anchor.x - (anchor.x - camera.x) * ratio, y:anchor.y - (anchor.y - camera.y) * ratio };
  }

  class LibraryViews {
    constructor(app) {
      this.app = app;
      this.windows = new Map();
      this.citations = new ZoneCitationNetwork.CitationNetwork(url => this.app.research.requestJSON(url));
      this.downloads = new Map();
    }

    el(doc, tag, text, className) {
      const node = doc.createElementNS(HTML, tag);
      if (text) node.textContent = text;
      if (className) node.className = className;
      return node;
    }

    button(doc, caption, fn, className) {
      const node = this.el(doc, "button", caption, className);
      node.type = "button";
      node.addEventListener("click", () => {
        Promise.resolve().then(fn).catch(error => this.app.alert(error.message));
      });
      return node;
    }

    viewKey(win) { return win?.ZoteroPane?.libraryView || win; }

    attach(win, view = win?.ZoteroPane?.libraryView) {
      const doc = win?.document;
      const key = view || win;
      const element = id => view ? view.getElement(id) : doc?.getElementById(id);
      const toolbar = element("zotero-items-toolbar");
      const itemsPane = element("zotero-items-pane");
      if (!toolbar || !itemsPane || this.windows.has(key)) return;
      const stylesheet = this.el(doc, "link");
      stylesheet.rel = "stylesheet";
      stylesheet.href = "chrome://zone/content/library-views.css?v=" + this.app.version;
      const graphStyles = this.el(doc, "link");
      graphStyles.rel = "stylesheet";
      graphStyles.href = "chrome://zone/content/graph.css?v=" + this.app.version + "-viewport";
      doc.documentElement.append(stylesheet, graphStyles);
      const controls = this.el(doc, "div", "", "zone-library-switches");
      controls.setAttribute("aria-label", "Zone 文库工作区");
      toolbar.prepend(controls);
      const buttons = new Map();
      for (const [mode, glyph] of Object.entries(glyphs)) {
        const button = this.button(doc, glyph, () => this.toggle(mode, win));
        button.title = modes[mode];
        button.setAttribute("aria-label", modes[mode]);
        button.setAttribute("aria-pressed", "false");
        buttons.set(mode, button);
        controls.append(button);
      }
      const state = { win, view, doc, itemsPane, stylesheet, graphStyles, controls, buttons, mode:null, version:0 };
      this.windows.set(key, state);
      this.refreshSettings();
    }

    refreshSettings() {
      const enabled = this.app.settings.get("libraryViewsEnabled") !== false;
      for (const state of this.windows.values()) {
        state.controls.hidden = !enabled;
        if (!enabled) this.close(state);
      }
    }

    detach(win) {
      for (const [key, state] of this.windows) {
        if (state.win === win) this.detachView(key);
      }
    }

    detachView(key) {
      const state = this.windows.get(key);
      if (!state) return;
      this.close(state);
      state.stylesheet.remove();
      state.graphStyles.remove();
      state.controls.remove();
      this.windows.delete(key);
    }

    stop() {
      for (const key of this.windows.keys()) this.detachView(key);
    }

    close(state) {
      state.version++;
      clearTimeout(state.timer);
      state.thumbObserver?.disconnect();
      state.resizeObserver?.disconnect();
      state.panel?.remove();
      state.itemsPane.classList.remove("zone-list-replaced");
      for (const button of state.buttons.values()) button.setAttribute("aria-pressed", "false");
      state.mode = null;
      state.signature = null;
      state.online = null;
      state.authorFinder = null;
      state.nodeMenu?.remove();
      state.nodeMenu = null;
    }

    toggle(mode, win) {
      const state = this.windows.get(this.viewKey(win));
      if (state?.mode === mode) this.close(state);
      else return this.open(mode, win);
    }

    async open(mode, win = Zotero.getMainWindow()) {
      if (!(mode in modes) || this.app.settings.get("libraryViewsEnabled") === false) return;
      this.attach(win);
      const state = this.windows.get(this.viewKey(win));
      if (!state) return;
      if (win.Zotero_Tabs?.selectedType !== "library") win.Zotero_Tabs?.select(state.view?.tabID || "zotero-pane");
      this.close(state);
      state.mode = mode;
      state.scope = "selected";
      state.kind = "items";
      state.layout = "grid";
      state.galleryDensity = String(this.app.settings.get("galleryDensity") ?? "1");
      state.group = "status";
      state.query = "";
      state.color = "";
      state.tag = "";
      state.limit = 32;
      state.sourceLimit = 120;
      state.sharedAuthors = true;
      state.graphCamera = newCamera();
      state.rows = null;
      state.groupInput = state.tagInput = state.save = null;
      state.clipped = false;
      const { doc } = state;
      const panel = this.el(doc, "section", "", "zone-library-panel zone-library-" + mode);
      panel.id = "zone-library-" + mode;
      if (mode === "gallery") panel.dataset.density = state.galleryDensity;
      panel.setAttribute("aria-label", modes[mode]);
      state.panel = panel;
      const header = this.el(doc, "div", "", "zone-library-heading");
      header.append(this.el(doc, "h2", modes[mode]), this.button(doc, "关闭", () => this.close(state)));
      state.filters = this.el(doc, "div", "", "zone-library-filters");
      state.status = this.el(doc, "div", "", "zone-library-status");
      state.status.setAttribute("role", "status");
      state.status.hidden = true;
      state.body = this.el(doc, "div", "", "zone-library-body");
      panel.append(header, state.filters, state.status, state.body);
      if (mode === "gallery") {
        state.itemsPane.classList.add("zone-list-replaced");
        state.itemsPane.append(panel);
      } else if (mode === "graph") {
        state.itemsPane.after(panel);
      } else {
        state.itemsPane.append(panel);
      }
      state.buttons.get(mode)?.setAttribute("aria-pressed", "true");
      this.filters(state);
      await this.refresh(state);
      this.watch(state);
    }

    filters(state) {
      const { doc, filters, mode } = state;
      const field = (choices, label, key) => {
        const select = this.el(doc, "select");
        select.setAttribute("aria-label", label);
        for (const [value, text] of choices) {
          const option = this.el(doc, "option", text);
          option.value = value;
          select.append(option);
        }
        select.value = state[key];
        select.addEventListener("change", () => {
          state[key] = select.value;
          state.limit = 32;
          if (["kind", "scope"].includes(key)) void this.refresh(state, true);
          else this.paint(state);
        });
        return select;
      };
      const search = this.el(doc, "input");
      const prompt = mode === "gallery" ? "筛选标题、作者或标签" : mode === "graph" ? "查找图中的文献或作者" : "搜索标题、正文或标签";
      search.placeholder = prompt;
      search.setAttribute("aria-label", prompt);
      search.type = "search";
      search.addEventListener("input", () => { state.query = search.value; state.limit = 32; this.paint(state); });
      const refresh = this.button(doc, "刷新", () => this.refresh(state, true));
      if (mode === "gallery") {
        const kinds = this.el(doc, "div", "", "zone-library-segments");
        kinds.setAttribute("aria-label", "浏览类型");
        for (const [key, caption] of Object.entries(types)) {
          const button = this.button(doc, caption, () => {
            state.kind = key; state.query = ""; search.value = ""; state.limit = 32; state.sourceLimit = 120;
            for (const sibling of kinds.children) sibling.setAttribute("aria-pressed", String(sibling === button));
            return this.refresh(state, true);
          });
          button.setAttribute("aria-pressed", String(key === state.kind));
          kinds.append(button);
        }
        state.groupInput = field([["status","按阅读状态"],["year","按出版年"],["type","按类型"]], "看板分组", "group");
        state.groupInput.hidden = true;
        const layout = field([["grid","画廊"],["board","看板"]], "浏览方式", "layout");
        const density = this.el(doc, "label", "卡片大小", "zone-gallery-density");
        const size = this.el(doc, "input");
        size.type = "range";
        size.min = "0"; size.max = "2"; size.step = "1";
        size.value = state.galleryDensity;
        size.title = "紧凑、标准、宽松";
        size.addEventListener("input", () => {
          state.galleryDensity = state.panel.dataset.density = size.value;
          this.app.settings.set("galleryDensity", size.value);
        });
        density.append(size);
        filters.append(kinds, layout, state.groupInput, search, density, refresh);
      } else if (mode === "graph") {
        const include = this.el(doc, "input");
        include.type = "checkbox"; include.checked = true;
        include.addEventListener("change", () => { state.sharedAuthors = include.checked; this.paint(state); });
        const label = this.el(doc, "label");
        label.append(include, " 共享作者");
        const start = this.button(doc, "在线追踪选中文献", () => {
          const [item] = this.app.parentItems(state.win.ZoteroPane.getSelectedItems());
          if (!item) throw new Error("请先选择一篇文献。");
          return this.trace(item, state.win);
        }, "zone-library-primary");
        state.traceLocalControls = [label, refresh, start];
        filters.append(search, label, refresh, start);
      } else {
        const scope = field([["selected","所选文献"],["visible","当前列表"]], "汇总范围", "scope");
        const other = this.button(doc, mode === "notes" ? "查看批注" : "查看笔记",
          () => this.open(mode === "notes" ? "annotations" : "notes", state.win));
        state.tagInput = field([["","全部标签"]], "标签", "tag");
        if (mode === "annotations") {
          const colors = this.app.workflow.names().map(entry => [entry.color, entry.name || entry.label]);
          filters.append(field([["","全部颜色"], ...colors], "批注颜色", "color"));
        }
        state.save = this.button(doc, "保存汇总笔记", () => this.saveSummary(state), "zone-library-primary");
        filters.append(scope, state.tagInput, search, refresh, other, state.save);
      }
    }

    watch(state) {
      clearTimeout(state.timer);
      if (!state.mode) return;
      state.timer = setTimeout(() => {
        if (state.win.Zotero_Tabs?.selectedType === "library" && this.viewKey(state.win) === (state.view || state.win)) void this.refresh(state).catch(error => Zotero.logError(error));
        this.watch(state);
      }, 850);
    }

    onNotify(action, type) {
      if (action === "refresh" || !["item", "collection", "item-tag", "collection-item"].includes(type)) return;
      for (const state of this.windows.values()) if (state.mode) state.signature = null;
    }

    source(state) {
      const pane = state.win.ZoteroPane;
      const selected = (pane?.getSelectedItems() || []).filter(item => !item.deleted);
      const listed = pane?.itemsView?.getSortedItems() || [];
      const parents = entries => {
        const out = new Map();
        for (const item of entries) {
          const parent = item.isAnnotation?.() ? item.parentItem?.parentItem || item.parentItem : item.parentItem || item;
          if (parent?.isRegularItem() && !parent.deleted) out.set(parent.id, parent);
        }
        return [...out.values()];
      };
      if (state.mode === "graph") {
        const chosen = parents(selected);
        if (chosen.length > 1) return chosen;
        return [...new Map([...chosen, ...parents(listed)].map(item => [item.id, item])).values()];
      }
      if (state.mode === "gallery" || state.scope === "visible") {
        if (state.mode === "gallery" && state.kind === "items") return parents(listed);
        return [...new Map([...parents(listed), ...listed.filter(item => !item.parentID && item.isTopLevelItem())]
          .map(item => [item.id, item])).values()];
      }
      return [...new Map(selected.map(item => {
        if (item.isAnnotation()) item = item.parentItem;
        if (state.mode === "notes" && item.isAttachment()) item = item.parentItem || item;
        return [item.id, item];
      })).values()];
    }

    async refresh(state, force = false) {
      if (!state.mode || state.online) return;
      const sources = this.source(state);
      const signature = [state.mode,state.kind,state.scope,sources.map(item => item.id).join(",")].join("|");
      if (!force && signature === state.signature) return;
      state.signature = signature;
      if (state.save) state.save.disabled = true;
      const revision = ++state.version;
      state.status.hidden = false;
      state.status.textContent = "正在读取…";
      const clipped = state.mode === "graph" ? sources.slice(0, 36)
        : state.mode === "gallery" && state.kind === "items" ? sources : sources.slice(0, state.sourceLimit);
      try {
        const kind = state.mode === "gallery" ? state.kind : state.mode;
        const rows = await this.rows(clipped, kind, state.doc);
        if (state.version !== revision || !state.mode) return;
        state.rows = rows;
        state.clipped = clipped.length < sources.length;
        state.sourceCount = sources.length;
        state.sourceLoaded = clipped.length;
        if (state.tagInput && state.mode !== "gallery") {
          const option = value => {
            const node = this.el(state.doc, "option", value || "全部标签");
            node.value = value; return node;
          };
          const tags = [...new Set(rows.flatMap(row => row.tags))].sort((a,b) => a.localeCompare(b, "zh-CN"));
          state.tagInput.replaceChildren(...["", ...tags].map(option));
          if (state.tag && !tags.includes(state.tag)) state.tag = "";
          state.tagInput.value = state.tag;
        }
        this.paint(state);
      } catch (error) {
        if (state.version === revision) {
          state.status.textContent = error.message;
          state.body.replaceChildren();
        }
      }
    }

    async rows(sources, kind, doc) {
      await Zotero.Items.loadDataTypes(sources, ["itemData","creators","tags","childItems","relations"]);
      if (kind === "items" || kind === "graph") {
        return sources.filter(item => item.isRegularItem()).map(item => this.data(item, item, kind));
      }
      const ids = new Set();
      const direct = new Set();
      for (const source of sources) {
        if (source.isRegularItem()) {
          for (const id of kind === "notes" ? source.getNotes() : source.getAttachments()) ids.add(id);
        } else if ((kind === "notes" && source.isNote()) || (kind !== "notes" && source.isAttachment())) {
          direct.add(source.id);
        }
      }
      const children = Zotero.Items.get([...new Set([...ids, ...direct])]).filter(item => !item.deleted);
      if (kind === "pdf") {
        await Zotero.Items.loadDataTypes(children, ["itemData","tags"]);
        return children.filter(item => item.isPDFAttachment()).map(item => this.data(item, item.parentItem || item, "pdf"));
      }
      if (kind === "notes") {
        await Zotero.Items.loadDataTypes(children, ["note","tags"]);
        return children.filter(item => item.isNote()).map(item => {
          const template = this.el(doc, "template");
          template.innerHTML = item.getNote();
          for (const node of template.content.querySelectorAll("br")) node.replaceWith(doc.createTextNode("\n"));
          for (const node of template.content.querySelectorAll("p,li,h1,h2,h3,blockquote,pre")) node.append(doc.createTextNode("\n"));
          const raw = template.content.textContent.trim().replace(/\n{3,}/g, "\n\n");
          return { ...this.data(item, item.parentItem || item, "notes"), text:raw };
        });
      }
      const files = children.filter(item => item.isFileAttachment());
      await Zotero.Items.loadDataTypes(files, ["childItems"]);
      const annotations = files.flatMap(file => file.getAnnotations());
      await Zotero.Items.loadDataTypes(annotations, ["annotation","tags"]);
      return annotations.filter(item => !item.deleted).map(item => {
        const file = item.parentItem;
        return { ...this.data(item, file.parentItem || file, "annotations"), color:colorOf(item.annotationColor),
          text:item.annotationText || "", comment:item.annotationComment || "", page:item.annotationPageLabel, file };
      });
    }

    data(item, titleSource, kind) {
      const regular = titleSource.isRegularItem();
      let year = "", journal = "";
      if (regular) {
        year = titleSource.getField("date", true)?.match(/\b\d{4}\b/)?.[0] || "";
        journal = titleSource.getField("publicationTitle") || titleSource.getField("bookTitle") || "";
      }
      const title = titleSource.getDisplayTitle() || "未命名";
      return { id:itemKey(item), item, parent:titleSource, kind, title,
        author:regular ? titleSource.firstCreator || "" : "",
        year, journal, tags:[...new Set(item.getTags().map(({ tag }) => cleanTag(tag)).filter(Boolean))],
        heading:(kind === "notes" || kind === "pdf") ? item.getDisplayTitle() || title : title,
        itemType:kind === "items" ? Zotero.ItemTypes.getLocalizedString(item.itemTypeID) : types[kind],
        related:kind === "graph" ? item.relatedItems.map(key => item.libraryID + ":" + key) : [],
        authors:kind === "graph" ? item.getCreators().map(creator => [creator.firstName, creator.lastName].filter(Boolean).join(" ").trim()).filter(Boolean) : [],
      };
    }

    visible(state) {
      if (state.mode === "annotations" || state.mode === "notes") {
        return state.rows.filter(row => annotationMatches(row, state.query, state.color, state.tag));
      }
      return state.rows.filter(row => folded([row.title,row.heading,row.author,row.journal,row.year,row.text,row.comment,...row.tags].join(" "))
        .includes(folded(state.query.trim())));
    }

    paint(state) {
      if (!state.mode) return;
      state.thumbObserver?.disconnect();
      state.resizeObserver?.disconnect();
      const { doc, body, mode } = state;
      if (mode === "graph" && state.online) {
        this.paintOnline(state);
        return;
      }
      if (!state.rows) return;
      if (mode === "graph") {
        this.paintGraph(state);
        return;
      }
      const visible = this.visible(state);
      if (state.groupInput && mode === "gallery") state.groupInput.hidden = state.layout !== "board";
      if (state.save) state.save.disabled = !visible.length || state.saving;
      state.status.textContent = visible.length
        ? visible.length + " 条" + (state.clipped ? " · 已读取 " + state.sourceLoaded + " / " + state.sourceCount + " 个来源" : "")
        : mode === "gallery" ? "当前视图没有符合条件的记录。" : "当前范围没有符合条件的记录。";
      state.status.hidden = false;
      body.replaceChildren();
      const isGallery = mode === "gallery";
      if (isGallery && state.win.IntersectionObserver) {
        const callback = entries => {
          for (const entry of entries) {
            const card = entry.target;
            card._zoneInView = entry.isIntersecting;
            const thumb = card.querySelector(".zone-library-preview");
            if (!thumb) continue;
            thumb._zoneInView = entry.isIntersecting;
            if (entry.isIntersecting && !thumb._zonePreviewing && !thumb._zonePreviewComplete) {
              void this.renderThumbnail(state, thumb, card._zoneRow);
            } else if (!entry.isIntersecting && thumb.firstElementChild) {
              thumb.replaceChildren("PDF 预览");
              thumb._zonePreviewComplete = false;
            }
          }
          this.app.metricsAuto?.schedule();
        };
        state.thumbObserver = new state.win.IntersectionObserver(callback, cloneInto({ rootMargin:"90px" }, state.win));
      }
      if (isGallery && state.layout === "board") {
        const board = this.el(doc, "div", "", "zone-library-board");
        body.append(board);
        for (const [label, rows] of boardGroups(visible.slice(0, state.limit), state.group)) {
          const lane = this.el(doc, "section", "", "zone-library-lane");
          lane.append(this.el(doc, "h3", label + " · " + rows.length));
          for (const row of rows) lane.append(this.card(state, row, true));
          board.append(lane);
        }
      } else {
        const list = this.el(doc, "div", "", isGallery ? "zone-library-grid" : "zone-library-list");
        for (const row of visible.slice(0, state.limit)) list.append(this.card(state, row, isGallery));
        body.append(list);
      }
      const more = this.el(doc, "div", "", "zone-library-more");
      if (visible.length > state.limit) {
        more.append(this.button(doc, "再显示 " + Math.min(32, visible.length - state.limit) + " 条",
          () => { state.limit += 32; this.paint(state); }));
      }
      if (state.clipped) {
        more.append(this.button(doc, "读取更多来源", () => { state.sourceLimit += 120; return this.refresh(state, true); }));
      }
      if (more.childElementCount) body.append(more);
    }

    card(state, row, gallery) {
      const { doc } = state;
      const card = this.el(doc, "article", "", "zone-library-card");
      if (row.color) card.style.setProperty("--zone-annotation-color", row.color);
      let thumb;
      if (gallery) {
        card.classList.add("zone-gallery-card");
        card._zoneRow = row;
        card.dataset.kind = row.kind;
        if (["items","pdf"].includes(row.kind)) {
          thumb = this.el(doc, "div", "正在读取 PDF 预览…", "zone-library-preview");
          thumb.setAttribute("aria-hidden", "true");
          card.append(thumb);
        } else {
          const excerpt = this.el(doc, "div", "", "zone-gallery-excerpt");
          excerpt.append(this.el(doc, "p", row.text || row.comment || (row.kind === "annotations" ? "此批注无可预览的文字" : "空白笔记")));
          card.append(excerpt);
        }
      }
      const title = this.button(doc, gallery ? "" : row.heading, () => this.jump(state, row, false), "zone-library-card-title");
      if (gallery) title.append(this.el(doc, "span", row.heading));
      title.title = row.heading;
      card.append(title);
      const byline = [row.author, row.year, gallery ? row.journal : "", row.page && "第 " + row.page + " 页"].filter(Boolean).join(" · ");
      if (byline || gallery) {
        const metadata = this.el(doc, "div", "", "zone-library-byline");
        metadata.append(this.el(doc, "span", byline));
        if (byline) metadata.title = byline;
        card.append(metadata);
      }
      if (!gallery && row.text) card.append(this.el(doc, "p", row.text, "zone-library-quote"));
      if (!gallery && row.comment) card.append(this.el(doc, "p", row.comment, "zone-library-comment"));
      if (gallery) {
        const metrics = this.el(doc, "div", "", "zone-gallery-metrics");
        card.append(metrics);
        this.paintCardMetrics(metrics, row.parent);
      }
      if (row.tags.length || gallery) {
        const tags = this.el(doc, "div", "", "zone-library-tags");
        for (const tag of row.tags) {
          const button = this.button(doc, tag, () => {
            if (gallery) {
              state.query = tag;
              state.filters.querySelector("input[type=search]").value = tag;
            } else {
              state.tag = state.tag === tag ? "" : tag;
              state.tagInput.value = state.tag;
            }
            this.paint(state);
          });
          if (gallery) {
            button.textContent = "";
            button.append(this.el(doc, "span", tag));
            button.title = tag;
          }
          tags.append(button);
        }
        if (gallery && row.tags.length) {
          tags.setAttribute("aria-label", "文献标签，可横向滚动");
          tags.tabIndex = 0;
        }
        card.append(tags);
      }
      if (gallery) {
        const footer = this.el(doc, "div", "", "zone-gallery-card-footer");
        footer.append(this.el(doc, "span", row.itemType));
        footer.append(this.button(doc, ["items","pdf"].includes(row.kind) ? "打开 PDF" : "打开",
          () => this.jump(state, row, true), "zone-library-card-open"));
        card.append(footer);
        if (state.thumbObserver) state.thumbObserver.observe(card);
        else {
          card._zoneInView = true;
          if (thumb) { thumb._zoneInView = true; void this.renderThumbnail(state, thumb, row); }
        }
      }
      return card;
    }

    paintCardMetrics(host, item) {
      const metrics = this.app.metrics;
      const journal = item.isRegularItem() ? metrics?.journal(item) || "" : "";
      const count = item.isRegularItem() ? metrics?.citations(item) || "" : "";
      const signature = journal + "\n" + count;
      if (host.dataset.signature === signature) return;
      host.dataset.signature = signature;
      const doc = host.ownerDocument;
      const tags = this.el(doc, "div", "", "zone-gallery-journals");
      if (journal) {
        tags.tabIndex = 0;
        tags.setAttribute("aria-label", "EasyScholar 期刊标签，可横向滚动");
        for (const tag of journal.split("\t")) {
          const badge = this.el(doc, "span", tag);
          badge.title = "EasyScholar · " + tag;
          tags.append(badge);
        }
      } else tags.append(this.el(doc, "small", "期刊标签 —"));
      const cited = this.el(doc, "span", count === "" ? "被引 —" : "被引 " + Number(count).toLocaleString(), "zone-gallery-cited");
      cited.title = "Crossref 被引数";
      host.replaceChildren(tags, cited);
    }

    galleryMetricItems(win) {
      const state = this.windows.get(this.viewKey(win));
      if (state?.mode !== "gallery") return null;
      return Array.from(state.body.querySelectorAll(".zone-gallery-card"))
        .filter(card => card._zoneInView && card._zoneRow.parent.isRegularItem()).map(card => card._zoneRow.parent);
    }

    updateCardMetrics() {
      for (const state of this.windows.values()) {
        if (state.mode !== "gallery") continue;
        for (const card of state.body.querySelectorAll(".zone-gallery-card")) {
          this.paintCardMetrics(card.querySelector(".zone-gallery-metrics"), card._zoneRow.parent);
        }
      }
    }

    async renderThumbnail(state, thumb, row) {
      if (!row) return;
      thumb._zonePreviewing = true;
      try {
        const file = row.kind === "pdf" ? row.item : await row.item.getBestAttachment();
        if (!thumb.isConnected) return;
        if (!file || !file.isPDFAttachment() || !(await file.fileExists())) {
          thumb.textContent = "无本机 PDF";
          thumb._zonePreviewComplete = true;
          return;
        }
        if (!thumb.isConnected || !thumb._zoneInView) return;
        const preview = state.doc.createXULElement("attachment-preview");
        if (typeof preview.render !== "function") throw new Error("PDF preview is unavailable");
        preview.item = file;
        thumb.replaceChildren(preview);
        await preview.render();
        if (thumb.isConnected && thumb.contains(preview)) {
          if (!preview.hasPreview && preview.dataset.previewStatus !== "success") throw new Error("PDF preview did not render");
          thumb._zonePreviewComplete = true;
        }
      } catch {
        if (thumb.isConnected) {
          thumb.textContent = "可打开 PDF";
          thumb._zonePreviewComplete = true;
        }
      } finally {
        thumb._zonePreviewing = false;
      }
    }

    async jump(state, row, open) {
      const { item } = row;
      const pane = state.win.ZoteroPane;
      if (row.kind === "annotations") {
        await Zotero.Reader.open(item.parentID, { annotationID:item.key });
      } else if (row.kind === "notes") {
        await pane.openNote(item.id, { openInWindow:true });
      } else if (open || row.kind === "pdf") {
        const attachment = item.isAttachment() ? item : await item.getBestAttachment();
        if (attachment) await pane.viewAttachment(attachment.id);
        else await pane.selectItem(item.id);
      } else {
        await pane.selectItem(item.id);
      }
    }

    async saveSummary(state) {
      if (state.saving) return;
      const rows = this.visible(state);
      if (!rows.length) return;
      const libraryID = rows[0].item.libraryID;
      if (!Zotero.Libraries.get(libraryID)?.editable || rows.some(row => row.item.libraryID !== libraryID)) {
        throw new Error("请在同一个有写入权限的文库中汇总。");
      }
      const parents = new Set(rows.map(row => row.parent.isRegularItem() ? row.parent.id : null));
      const parentID = parents.size === 1 ? [...parents][0] : null;
      const collection = state.win.ZoteroPane.getSelectedCollections?.()[0];
      const collectionID = collection?.libraryID === libraryID ? collection.id : null;
      state.saving = true; state.save.disabled = true;
      try {
        let note;
        if (state.mode === "annotations") {
          note = await Zotero.EditorInstance.createNoteFromAnnotations(rows.map(row => row.item), { parentID, collectionID });
        } else {
          note = new Zotero.Item("note");
          note.libraryID = libraryID;
          if (parentID) note.parentID = parentID;
          else if (collectionID) note.addToCollection(collectionID);
          const groups = new Map();
          for (const row of rows) {
            const key = itemKey(row.parent);
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(row);
          }
          const html = [...groups.values()].map(group => "<h2>" + escapeHTML(group[0].title) + "</h2>"
            + group.map(row => {
              const group = Zotero.Libraries.get(row.item.libraryID);
              const prefix = group.libraryType === "group" ? "groups/" + group.groupID : "library";
              const href = "zotero://select/" + prefix + "/items/" + row.item.key;
              return "<h3><a href=\"" + href + "\">" + escapeHTML(row.heading) + "</a></h3><p>"
                + escapeHTML(row.text).replace(/\n/g, "<br/>") + "</p>";
            }).join("")).join("");
          note.setNote("<h1>笔记汇总</h1>" + html);
          await note.saveTx();
        }
        await state.win.ZoteroPane.openNote(note.id, { openInWindow:true });
      } finally {
        state.saving = false;
        if (state.mode && state.save) state.save.disabled = !this.visible(state).length;
      }
    }

    graphViewport(state, camera, label, className) {
      const { doc } = state;
      const shell = this.el(doc, "div", "", "zone-graph-viewport-shell");
      const toolbar = this.el(doc, "div", "", "zone-graph-zoom");
      const surface = this.el(doc, "div", "", "zone-graph-viewport " + className);
      surface.style.cssText = "position:relative;min-height:212px;overflow:hidden;";
      surface.setAttribute("aria-label", label);
      surface.tabIndex = 0;
      const scene = this.el(doc, "div", "", "zone-graph-scene");
      scene.style.cssText = "position:absolute;inset:0;transform-origin:0 0;";
      const canvas = this.el(doc, "canvas");
      canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;";
      canvas.setAttribute("aria-hidden", "true");
      scene.append(canvas);
      surface.append(scene);
      const percentage = this.el(doc, "span");
      const update = () => {
        scene.style.transform = "translate(" + camera.x + "px," + camera.y + "px) scale(" + camera.scale + ")";
        percentage.textContent = Math.round(camera.scale * 100) + "%";
      };
      const zoom = (factor, anchor = { x:surface.clientWidth / 2, y:surface.clientHeight / 2 }) => {
        Object.assign(camera, zoomGraph(camera, factor, anchor));
        update();
      };
      const reset = () => { Object.assign(camera, newCamera()); update(); };
      const less = this.button(doc, "−", () => zoom(.8));
      less.title = "缩小";
      less.setAttribute("aria-label", "缩小");
      const more = this.button(doc, "+", () => zoom(1.25));
      more.title = "放大";
      more.setAttribute("aria-label", "放大");
      toolbar.append(less, percentage, more, this.button(doc, "重置视图", reset));
      toolbar.append(this.el(doc, "small", "Ctrl / ⌘ 滚轮缩放 · 拖动空白处平移"));
      shell.append(toolbar, surface);
      surface.addEventListener("wheel", event => {
        if (!(event.ctrlKey || event.metaKey)) return;
        event.preventDefault();
        const box = surface.getBoundingClientRect();
        zoom(Math.exp(-Math.max(-340, Math.min(340, event.deltaY)) * .002), {
          x:event.clientX - box.left, y:event.clientY - box.top,
        });
      }, cloneInto({ passive:false }, state.win));
      let drag;
      surface.addEventListener("pointerdown", event => {
        if (event.button !== 0 || event.target.closest("button, a")) return;
        drag = { id:event.pointerId, x:event.clientX - camera.x, y:event.clientY - camera.y };
        surface.classList.add("zone-graph-dragging");
        try { surface.setPointerCapture(event.pointerId); } catch { /* Synthetic pointer. */ }
      });
      surface.addEventListener("pointermove", event => {
        if (!drag || event.pointerId !== drag.id) return;
        camera.x = event.clientX - drag.x;
        camera.y = event.clientY - drag.y;
        update();
      });
      const stopDrag = event => {
        if (!drag || event.pointerId !== drag.id) return;
        drag = null;
        surface.classList.remove("zone-graph-dragging");
      };
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) surface.addEventListener(type, stopDrag);
      surface.addEventListener("keydown", event => {
        if (event.target !== surface) return;
        const arrows = { ArrowLeft:[-24,0], ArrowRight:[24,0], ArrowUp:[0,-24], ArrowDown:[0,24] };
        if (arrows[event.key]) {
          const [x,y] = arrows[event.key];
          camera.x += x; camera.y += y; update();
        } else if (event.key === "+") zoom(1.25);
        else if (event.key === "-") zoom(.8);
        else if (event.key === "0") reset();
        else return;
        event.preventDefault();
      });
      update();
      return { shell, surface, scene, canvas };
    }

    graphLegend(doc, online) {
      const legend = this.el(doc, "div", "", "zone-graph-legend");
      const keys = online ? [
        [traceTypes.upstream, "arrow"], [traceTypes.downstream, "arrow"], [traceTypes.related, "dashed"],
      ] : [[localTypes.related,"solid"], [localTypes.author,"dashed"]];
      for (const [relation, kind] of keys) {
        const entry = this.el(doc, "span", relation.label, "zone-graph-key");
        entry.setAttribute("data-edge-style", kind);
        entry.style.setProperty("--zone-edge-color", relation.color);
        legend.append(entry);
      }
      const details = this.el(doc, "details", "", "zone-graph-method");
      details.append(this.el(doc, "summary", "关系说明"));
      if (online) details.append(this.el(doc, "p", "图上显示已加载的关系。参考文献沿用数据库返回顺序，OpenAlex 后续引用按发表年份由新到旧排列。收录数以数据库为准，原文参考文献请查看本 PDF。"));
      const notes = online ? [
        "蓝色箭头从中心文献指向它引用的文献。橙色箭头从后续论文指向它所引用的中心文献。各组标题注明实际数据来源。",
        "绿虚线表示数据库推荐的相似研究。OpenAlex 按题名、摘要和发表来源的语义相似性产生候选，Zone 在数据可用时按共享参考文献数重排。若采用 Semantic Scholar，则显示其推荐结果。绿虚线本身不代表直接引用。",
        "“共享参考文献”只计算数据库已索引、两篇文章都引用的文献数。",
      ] : [
        "蓝色实线来自 Zotero 条目的「相关」关系。",
        "绿色虚线连接文献和共享的作者名称。同名记录可能属于不同作者，点击作者节点可核对身份。",
      ];
      for (const note of notes) details.append(this.el(doc, "p", note));
      const group = this.el(doc, "div", "", "zone-graph-info");
      group.append(legend, details);
      return group;
    }

    paintGraph(state) {
      if (state.authorFinder) { this.paintAuthor(state); return; }
      const { doc, body } = state;
      const records = state.rows.map(row => ({ ...row, label:[row.author || row.title, row.year].filter(Boolean).join(" · ") }));
      const graph = buildGraph(records, state.sharedAuthors);
      const matches = state.query.trim()
        ? new Set(graph.nodes.filter(node => folded([node.label,node.title].join(" ")).includes(folded(state.query.trim()))).map(node => node.id))
        : null;
      const positions = graphPositions(graph);
      state.status.hidden = false;
      state.status.textContent = graph.nodes.length ? records.length + " 篇文献 · " + graph.edges.length + " 条连线"
        + (state.clipped ? " · 显示当前列表前 36 篇，选中目标文献可缩小范围" : "") : "还没有文献可绘制。";
      body.replaceChildren();
      if (!graph.nodes.length) return;
      const { shell, surface, scene, canvas } = this.graphViewport(state, state.graphCamera, "文库关系图", "zone-library-graph-surface");
      const draw = () => {
        if (!surface.isConnected) return;
        const { width, height } = surface.getBoundingClientRect();
        const ratio = state.win.devicePixelRatio || 1;
        canvas.width = width * ratio; canvas.height = height * ratio;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        for (const edge of graph.edges) {
          const [x1, y1] = positions.get(edge.from), [x2, y2] = positions.get(edge.to);
          ctx.globalAlpha = matches && !matches.has(edge.from) && !matches.has(edge.to) ? .19 : .76;
          ctx.strokeStyle = localTypes[edge.type].color;
          ctx.setLineDash(edge.type === "related" ? [] : [4, 4]);
          ctx.beginPath();
          ctx.moveTo(x1 / 960 * width, y1 / 365 * height);
          ctx.lineTo(x2 / 960 * width, y2 / 365 * height);
          ctx.stroke();
        }
      };
      for (const node of graph.nodes) {
        const button = this.button(doc, node.label, () => {
          if (node.type === "article") return this.jump(state, node, false);
          const related = records.filter(row => node.works.includes(row.id));
          const selected = state.win.ZoteroPane.getSelectedItems().map(item => item.id);
          const source = (related.find(row => selected.includes(row.item.id)) || related[0])?.item;
          return this.openAuthor(state, node.label, source);
        }, "zone-graph-node zone-graph-" + node.type);
        const actions = node.type === "article"
          ? [["下载 PDF", () => this.app.fetch([node.item])], ["在线追踪", () => this.trace(node.item, state.win)]]
          : [["查看该作者论文", () => this.openAuthor(state, node.label, records.find(row => node.works.includes(row.id))?.item)],
            ["只高亮图中相关条目", () => {
              state.query = node.label;
              state.filters.querySelector("input[type=search]").value = state.query;
              this.paint(state);
            }]];
        this.nodeMenu(state, button, actions);
        const [x,y] = positions.get(node.id);
        button.style.left = x / 9.6 + "%";
        button.style.top = y / 3.65 + "%";
        if (matches && !matches.has(node.id) && !graph.edges.some(edge => (edge.from === node.id && matches.has(edge.to))
          || (edge.to === node.id && matches.has(edge.from)))) button.classList.add("zone-graph-dim");
        button.title = node.title || node.label;
        scene.append(button);
      }
      body.append(this.graphLegend(doc, false), shell);
      draw();
      state.resizeObserver = new state.win.ResizeObserver(draw);
      state.resizeObserver.observe(surface);
    }

    async trace(item, win = Zotero.getMainWindow()) {
      const [source] = this.app.parentItems([item]);
      if (!source || this.app.settings.get("libraryViewsEnabled") === false) return;
      await Zotero.Items.loadDataTypes([source], ["itemData","creators"]);
      const seed = { title:source.getDisplayTitle(), doi:ZoneBibliometrics.doiKey(source), author:source.firstCreator,
        year:source.getField("date", true)?.match(/\b\d{4}\b/)?.[0] };
      if (!seed.title && !seed.doi) throw new Error("缺少题名和 DOI，无法定位这篇文献。");
      if (this.windows.get(this.viewKey(win))?.mode !== "graph") await this.open("graph", win);
      const state = this.windows.get(this.viewKey(win));
      if (!state || state.mode !== "graph") return;
      state.authorFinder = null;
      state.online = { source, seed, history:[], filter:"all", limit:16, camera:newCamera(), imported:new Map(seed.doi ? [[seed.doi,source]] : []) };
      this.showOnline(state, true);
      return this.loadCenter(state, seed);
    }

    nodeMenu(state, button, actions) {
      button.addEventListener("contextmenu", event => {
        event.preventDefault();
        event.stopPropagation();
        state.nodeMenu?.remove();
        const { doc } = state;
        const set = doc.createXULElement("popupset");
        const menu = doc.createXULElement("menupopup");
        for (const [label, action] of actions) {
          const entry = doc.createXULElement("menuitem");
          entry.setAttribute("label", label);
          entry.addEventListener("command", () => Promise.resolve().then(action).catch(error => this.app.alert(error.message)));
          menu.appendChild(entry);
        }
        set.appendChild(menu);
        doc.documentElement.appendChild(set);
        state.nodeMenu = set;
        menu.addEventListener("popuphidden", () => {
          set.remove();
          if (state.nodeMenu === set) state.nodeMenu = null;
        });
        menu.openPopupAtScreen(event.screenX, event.screenY, true);
      });
    }

    async openAuthor(state, name, source) {
      const search = state.filters.querySelector("input[type=search]");
      const finder = state.authorFinder = { name, source, previousQuery:state.query, identities:[], papers:null, message:"正在查找作者…" };
      search.value = state.query = "";
      this.paint(state);
      try {
        finder.identities = await this.citations.findAuthors(name);
        if (state.authorFinder !== finder) return;
        if (finder.identities.length === 1) return this.loadAuthor(state, finder.identities[0]);
        finder.message = finder.identities.length ? "请选择作者身份。" : "OpenAlex 暂未找到名称完全匹配的作者。";
      } catch (error) { finder.message = error.message; }
      if (state.authorFinder === finder) this.paint(state);
    }

    async loadAuthor(state, author) {
      const finder = state.authorFinder;
      finder.request = author.id;
      finder.papers = null;
      finder.message = "正在读取作者论文…";
      this.paint(state);
      try {
        const papers = await this.citations.authorPapers(author.id);
        if (state.authorFinder !== finder || finder.request !== author.id) return;
        finder.papers = papers;
        finder.message = papers.length ? "OpenAlex · 显示 " + papers.length + " 篇论文" : "该作者暂无可显示的论文。";
      } catch (error) {
        if (finder.request === author.id) finder.message = error.message;
      }
      if (state.authorFinder === finder) this.paint(state);
    }

    paintAuthor(state) {
      const { doc, body, authorFinder:finder } = state;
      const actions = this.el(doc, "div", "", "zone-trace-controls");
      actions.append(this.button(doc, "返回文库关系图", () => {
        state.authorFinder = null;
        state.filters.querySelector("input[type=search]").value = state.query = finder.previousQuery;
        this.paint(state);
      }));
      const heading = this.el(doc, "h3", finder.name + " · 作者论文");
      state.status.hidden = false;
      state.status.textContent = finder.message;
      body.replaceChildren(actions, heading);
      if (finder.source) body.append(this.el(doc, "p", "导入后关联到 " + finder.source.getDisplayTitle(), "zone-library-status"));
      if (finder.identities.length > 1) {
        for (const author of finder.identities) {
          actions.append(this.button(doc, [author.name, author.institution || author.id, author.works + " 篇"].join(" · "),
            () => this.loadAuthor(state, author)));
        }
      }
      const list = this.el(doc, "div", "", "zone-trace-list");
      for (const row of finder.papers || []) {
        if (!folded([row.title, row.year, row.journal].join(" ")).includes(folded(state.query.trim()))) continue;
        const card = this.el(doc, "div", "", "zone-trace-detail");
        card.append(this.el(doc, "strong", row.title));
        const byline = [row.journal,row.year,row.doi].filter(Boolean).join(" · ");
        if (byline) card.append(this.el(doc, "small", byline));
        const download = () => this.downloadPaper(state, row, finder.source);
        card.append(this.button(doc, "导入并下载 PDF", download, "zone-library-primary"));
        this.nodeMenu(state, card, [["导入并下载 PDF", download]]);
        list.append(card);
      }
      body.append(list);
    }

    async downloadPaper(state, row, source) {
      const pane = state.win.ZoteroPane;
      const candidate = ZoneCore.selectedCollection(pane);
      const sourceEditable = source && Zotero.Libraries.get(source.libraryID)?.editable;
      const libraryID = sourceEditable ? source.libraryID
        : candidate && Zotero.Libraries.get(candidate.libraryID)?.editable ? candidate.libraryID : Zotero.Libraries.userLibraryID;
      const collection = candidate?.libraryID === libraryID ? candidate : null;
      const doi = ZoneCore.normalizeDOI(row.doi).toLowerCase();
      const url = ZoneCore.httpURL(row.url || row.pdf);
      if (!doi && !url) throw new Error("此记录缺少 DOI 和可验证的文献链接。");
      const key = [libraryID, collection?.id || 0, source?.id || 0, doi || url].join(":");
      if (this.downloads.has(key)) return this.downloads.get(key);
      const job = (async () => {
        let item;
        const linksDuringImport = doi && sourceEditable && source.libraryID === libraryID;
        if (linksDuringImport) {
          item = await this.app.research.importReference(doi, source, collection);
        } else {
          const query = new Zotero.Search();
          query.libraryID = libraryID;
          query.addCondition(doi ? "DOI" : "url", "is", doi || url);
          const ids = await query.search();
          item = ids.map(id => Zotero.Items.get(id)).find(record => record?.isRegularItem() && !record.deleted);
          if (!item && doi) {
            const translator = new Zotero.Translate.Search();
            translator.setIdentifier({ DOI:doi });
            const available = await translator.getTranslators();
            if (!available.length) throw new Error("未找到可导入的 DOI 记录。");
            translator.setTranslator(available);
            [item] = (await translator.translate({ libraryID, collections:collection ? [collection.id] : [], saveAttachments:false })) || [];
          } else if (!item) {
            if (!row.title || row.title === row.openAlex) throw new Error("此记录没有可导入的题名。");
            item = new Zotero.Item(row.journal ? "journalArticle" : "document");
            item.libraryID = libraryID;
            item.setField("title", row.title);
            item.setField("url", url);
            if (row.year) item.setField("date", String(row.year));
            if (row.journal) item.setField("publicationTitle", row.journal);
            if (row.authors?.length) item.setCreators(row.authors.map(lastName => ({ lastName, fieldMode:1, creatorType:"author" })));
            await item.saveTx();
          }
          if (item && collection && !item.inCollection(collection.id)) {
            item.addToCollection(collection.id);
            await item.saveTx();
          }
        }
        if (!item) throw new Error("未找到可导入的书目信息。");
        if (!linksDuringImport && sourceEditable && source.libraryID === item.libraryID && source.id !== item.id) {
          await Zotero.DB.executeTransaction(async () => {
            if (source.addRelatedItem(item)) await source.save();
            if (item.addRelatedItem(source)) await item.save();
          });
        }
        const online = state.online;
        const workKey = this.citations.key(row);
        if (online && workKey) online.imported.set(workKey, item);
        const pdf = ZoneCore.httpURL(row.pdf);
        if (pdf && !this.app.queue.running) return this.app.retryAccess(item.id, pdf);
        return this.app.fetch([item]);
      })();
      this.downloads.set(key, job);
      try { return await job; }
      finally { this.downloads.delete(key); }
    }

    showOnline(state, visible) {
      for (const node of state.traceLocalControls) node.hidden = visible;
      state.panel.classList.toggle("zone-trace-active", visible);
      state.itemsPane.classList.toggle("zone-list-replaced", visible);
      if (visible && state.panel.parentElement !== state.itemsPane) state.itemsPane.append(state.panel);
      else if (!visible && state.panel.parentElement === state.itemsPane) state.itemsPane.after(state.panel);
      state.query = "";
      const search = state.filters.querySelector("input[type=search]");
      search.value = "";
    }

    async loadCenter(state, seed, fresh = false, camera, limit = 16) {
      const online = state.online;
      online.seed = seed;
      online.limit = limit;
      online.camera = camera || online.camera;
      online.record = null;
      online.focus = null;
      online.error = "";
      online.loading = true;
      const request = online.request = {};
      this.paint(state);
      try {
        const record = await this.citations.get(seed, fresh, limit);
        if (state.online === online && online.request === request) online.record = record;
      } catch (error) {
        if (state.online === online && online.request === request) online.error = error.message;
      } finally {
        if (state.online === online && online.request === request) {
          online.loading = false;
          this.paint(state);
        }
      }
    }

    async recenter(state, work) {
      const online = state.online;
      if (this.citations.key(online.seed) === this.citations.key(work)) return;
      online.history.push({ seed:online.seed, camera:online.camera });
      online.filter = "all";
      this.showOnline(state, true);
      await this.loadCenter(state, work, false, newCamera());
    }

    paintOnline(state) {
      const { doc, body, online } = state;
      const toolbar = this.el(doc, "div", "", "zone-trace-controls");
      const back = this.button(doc, "返回文库关系图", () => {
        state.online = null;
        this.showOnline(state, false);
        return this.refresh(state, true);
      });
      const previous = this.button(doc, "上一个中心", () => {
        const last = online.history.pop();
        if (last) return this.loadCenter(state, last.seed, false, last.camera);
      });
      previous.disabled = !online.history.length || online.loading;
      const refresh = this.button(doc, "重新获取", () => this.loadCenter(state, online.seed, true, online.camera, online.limit));
      refresh.disabled = online.loading;
      toolbar.append(back, previous, refresh);
      const center = online.record?.seed || online.seed;
      const title = this.el(doc, "div", "", "zone-trace-center");
      title.append(this.el(doc, "strong", center.title));
      const byline = [center.author, center.year, center.citationCount != null ? (center.citationSource || "数据库") + " 被引 " + center.citationCount : ""]
        .filter(Boolean).join(" · ");
      if (byline) title.append(this.el(doc, "span", byline));
      body.replaceChildren(toolbar, title);
      state.status.textContent = online.loading ? "正在查询引文网络…" : online.error || "";
      state.status.hidden = !state.status.textContent;
      if (!online.record || online.loading) return;
      const filters = this.el(doc, "div", "", "zone-trace-controls zone-trace-types");
      const all = this.button(doc, "全部关系", () => { online.filter = "all"; this.paint(state); });
      all.setAttribute("aria-pressed", String(online.filter === "all"));
      filters.append(all);
      for (const [kind, type] of Object.entries(traceTypes)) {
        const data = online.record.groups[kind];
        const label = type.label + (data.unavailable ? " · 暂不可用" : " · 已载 " + data.items.length
          + (data.total != null ? " / 收录 " + data.total.toLocaleString() : ""));
        const button = this.button(doc, label, () => { online.filter = kind; this.paint(state); });
        button.title = data.source;
        button.dataset.zoneTraceGroup = kind;
        button.style.setProperty("--zone-trace-color", type.color);
        button.setAttribute("aria-pressed", String(online.filter === kind));
        filters.append(button);
      }
      const canLoad = Object.values(online.record.groups).some(data => !data.unavailable &&
        (data.total == null ? data.items.length >= online.limit : data.total > online.limit));
      if (canLoad && online.limit < 64 && online.limit != null) {
        filters.append(this.button(doc, "加载更多", () =>
          this.loadCenter(state, online.seed, false, online.camera, Math.min(64, online.limit * 2))));
      } else if (canLoad) {
        filters.append(this.el(doc, "span", "已达单组 64 条加载上限，收录数以数据源为准。"));
      }
      body.append(filters);
      const matching = {};
      const matches = row => folded([row.title,row.author,row.doi].join(" ")).includes(folded(state.query.trim()));
      for (const kind of Object.keys(traceTypes)) {
        if (online.filter === "all" || kind === online.filter) matching[kind] = online.record.groups[kind].items.filter(matches);
      }
      const compact = body.clientHeight > 0 && body.clientHeight < 490;
      const plot = this.el(doc, "div", "", "zone-trace-workspace");
      plot.classList.toggle("zone-trace-compact", compact);
      const stage = this.el(doc, "div", "", "zone-trace-stage");
      const legend = this.graphLegend(doc, true);
      if (!compact) stage.append(legend);
      const details = this.el(doc, "aside", "", "zone-trace-detail zone-trace-selection");
      details.setAttribute("aria-label", "文献详情");
      plot.append(stage, details);
      body.append(plot);
      this.renderTraceMap(state, matching, stage);
      if (compact) {
        stage.append(legend);
        body.insertBefore(title, plot.nextSibling);
      }
      const listing = this.el(doc, "div", "", "zone-trace-list");
      for (const [kind, rows] of Object.entries(matching)) {
        const data = online.record.groups[kind];
        const heading = this.el(doc, "h3", traceTypes[kind].label + " · " + data.source);
        listing.append(heading);
        if (!rows.length) {
          const label = data.unavailable ? "服务暂不可用，可重新获取。"
            : data.items.length ? "没有符合筛选条件的记录。" : "数据库未返回条目。";
          listing.append(this.el(doc, "p", label));
        }
        for (const row of rows) {
          const label = [row.year, row.title, row.sharedReferences != null ? "共享 " + row.sharedReferences + " 篇" : ""].filter(Boolean).join(" · ");
          const entry = this.traceNode(state, row, kind, label);
          entry.classList.add("zone-trace-list-entry");
          listing.append(entry);
        }
      }
      body.append(listing);
      this.updateTraceDetails(state);
    }

    updateTraceDetails(state) {
      const { doc, body, online } = state;
      const details = body.querySelector(".zone-trace-selection");
      if (!details || !online?.record) return;
      for (const button of body.querySelectorAll("[data-zone-trace-node]")) {
        const selected = online.focus?.row === button._zoneFocus.row && online.focus?.kind === button._zoneFocus.kind;
        button.setAttribute("aria-pressed", String(selected));
      }
      details.replaceChildren();
      details.style.removeProperty("--zone-trace-color");
      if (!online.focus) {
        details.append(this.el(doc, "small", "点击图中节点查看文献详情。"));
        return;
      }
      const { row, kind } = online.focus;
      details.style.setProperty("--zone-trace-color", traceTypes[kind].color);
      const type = traceTypes[kind];
      const source = online.record.groups[kind].source;
      details.append(this.el(doc, "span", type.label + " · " + source, "zone-trace-detail-type"));
      details.append(this.el(doc, "strong", row.title), this.el(doc, "small", [type.detail, row.author, row.year, row.journal,
        row.citationCount != null ? "被引 " + row.citationCount : "", row.sharedReferences != null ? "共享参考文献 " + row.sharedReferences + " 篇" : ""]
        .filter(Boolean).join(" · ")));
      const actions = this.el(doc, "div", "", "zone-trace-controls");
      const sourceItem = online.imported.get(this.citations.key(online.record.seed)) || online.source;
      if (row.doi || row.url || row.pdf) actions.append(this.button(doc, "导入并下载 PDF",
        () => this.downloadPaper(state, row, sourceItem), "zone-library-primary"));
      const url = row.doi ? "https://doi.org/" + encodeURIComponent(row.doi).replace("%2F", "/") : row.url;
      if (url) actions.append(this.button(doc, "打开文献页面", () => Zotero.launchURL(url)));
      if (row.doi) actions.append(this.button(doc, "导入并关联", async () => {
        const collection = state.win.ZoteroPane.getSelectedCollections?.()[0];
        const imported = await this.app.research.importReference(row.doi, sourceItem, collection);
        if (imported) {
          online.imported.set(this.citations.key(row), imported);
          if (actions.isConnected) actions.append(this.el(doc, "span", "已在 Zotero 文库中"));
        }
      }));
      actions.append(this.button(doc, "以此文献继续追踪", () => this.recenter(state, row), "zone-library-primary"));
      details.append(actions);
    }

    traceNode(state, row, kind, label) {
      const focus = { row, kind };
      const button = this.el(state.doc, "button", label);
      button.type = "button";
      button.title = row.title + " · " + traceTypes[kind].detail;
      button.style.setProperty("--zone-trace-color", traceTypes[kind].color);
      button.dataset.zoneTraceNode = kind;
      button._zoneFocus = focus;
      button.addEventListener("click", () => {
        state.online.focus = focus;
        this.updateTraceDetails(state);
        if (button.classList.contains("zone-trace-list-entry")) {
          state.body.querySelector(".zone-trace-selection")?.scrollIntoView(cloneInto({ block:"nearest" }, state.win));
        }
      });
      if (row.doi || row.url || row.pdf) this.nodeMenu(state, button, [["导入并下载 PDF", () => {
        const online = state.online;
        if (online) return this.downloadPaper(state, row,
          online.imported.get(this.citations.key(online.record?.seed || online.seed)) || online.source);
      }], ["以此文献继续追踪", () => this.recenter(state, row)]]);
      return button;
    }

    renderTraceMap(state, groups, stage) {
      const { doc, online } = state;
      if (!Object.values(groups).some(rows => rows.length)) {
        stage.append(this.el(doc, "p", "当前筛选没有可绘制的关系。", "zone-trace-empty"));
        return;
      }
      const { shell, surface:chart, scene, canvas } = this.graphViewport(state, online.camera, "引文网络图", "zone-trace-chart");
      const sideRows = Math.max(0, groups.upstream?.length || 0, groups.downstream?.length || 0);
      const relatedRows = Math.ceil((groups.related?.length || 0) / 3);
      const sideHeight = Math.max(152, sideRows * 32 + 16);
      const graphHeight = Math.max(226, sideHeight + (relatedRows ? relatedRows * 30 + 25 : 12));
      chart.style.height = graphHeight + "px";
      const center = { x:.5, y:sideHeight / 2 / graphHeight };
      const seed = this.el(doc, "span", online.record.seed.title, "zone-trace-seed");
      seed.title = online.record.seed.title;
      seed.style.cssText = `position:absolute;transform:translate(-50%,-50%);left:50%;top:${center.y * 100}%;`;
      scene.append(seed);
      const edges = [];
      for (const [kind, rows] of Object.entries(groups)) {
        for (const [i, row] of rows.entries()) {
          const bottom = kind === "related";
          const x = kind === "upstream" ? .17 : kind === "downstream" ? .83 : .2 + (i % 3) * .3;
          const y = bottom ? (sideHeight + 20 + Math.floor(i / 3) * 30) / graphHeight
            : (sideHeight - rows.length * 32) / 2 / graphHeight + (i * 32 + 16) / graphHeight;
          const label = [row.author?.split(", ")[0] || row.title, row.year].filter(Boolean).join(" · ");
          const node = this.traceNode(state, row, kind, label);
          node.classList.add("zone-trace-node");
          node.style.position = "absolute";
          node.style.transform = "translate(-50%,-50%)";
          node.style.left = x * 100 + "%";
          node.style.top = y * 100 + "%";
          scene.append(node);
          edges.push({ x,y,kind,node });
        }
      }
      stage.append(shell);
      const draw = () => {
        const rect = chart.getBoundingClientRect();
        const ratio = state.win.devicePixelRatio || 1;
        canvas.width = rect.width * ratio; canvas.height = rect.height * ratio;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.setTransform(ratio,0,0,ratio,0,0);
        for (const { x,y,kind,node } of edges) {
          const root = [rect.width * center.x, rect.height * center.y];
          const outer = [rect.width * x, rect.height * y];
          let [from,to] = kind === "downstream" ? [outer,root] : [root,outer];
          const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
          const cx = Math.cos(angle), cy = Math.sin(angle);
          const trim = node => Math.min((node.offsetWidth / 2 + 3) / Math.max(.01, Math.abs(cx)),
            (node.offsetHeight / 2 + 3) / Math.max(.01, Math.abs(cy)));
          const near = trim(kind === "downstream" ? node : seed);
          const far = trim(kind === "downstream" ? seed : node);
          from = [from[0] + cx * near, from[1] + cy * near];
          to = [to[0] - cx * far, to[1] - cy * far];
          ctx.strokeStyle = traceTypes[kind].color;
          ctx.lineWidth = 1.35;
          ctx.setLineDash(kind === "related" ? [5,4] : []);
          ctx.beginPath(); ctx.moveTo(...from); ctx.lineTo(...to); ctx.stroke();
          if (kind === "related") continue;
          ctx.beginPath();
          ctx.moveTo(to[0] - Math.cos(angle - .48) * 7, to[1] - Math.sin(angle - .48) * 7);
          ctx.lineTo(...to);
          ctx.lineTo(to[0] - Math.cos(angle + .48) * 7, to[1] - Math.sin(angle + .48) * 7);
          ctx.stroke();
        }
      };
      draw();
      state.resizeObserver = new state.win.ResizeObserver(draw);
      state.resizeObserver.observe(chart);
    }
  }

  return { LibraryViews, annotationMatches, boardGroups, buildGraph, zoomGraph };
});
