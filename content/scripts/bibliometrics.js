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
        ratings: { __proto__: null, ...data?.ratings } };
      this.request = request;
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

    async update(items, key, signal, onProgress = () => {}) {
      const journals = new Map();
      const dois = new Set();
      for (const item of items) {
        const name = journalName(item);
        if (name && key && !journals.has(name.toLowerCase())) journals.set(name.toLowerCase(), name);
        const doi = doiKey(item);
        if (doi) dois.add(doi);
      }
      let done = 0;
      const total = journals.size + dois.size;
      onProgress({ done, total });
      const advance = () => onProgress({ done: ++done, total });
      const [journalResult, citationResult] = await Promise.all([
        this.lookup(journals, this.data.journals, async name => {
          const tags = await this.fetchJournal(name, key, signal);
          return tags.length ? tags : undefined;
        }, signal, advance),
        this.lookup(Array.from(dois, doi => [doi, doi]), this.data.counts, async doi => {
          const url = new URL("https://api.crossref.org/works/" + encodeURIComponent(doi));
          const message = (await this.request(url, signal))?.message;
          const count = message?.["is-referenced-by-count"];
          if (String(message?.DOI).toLowerCase() === doi && Number.isSafeInteger(count) && count >= 0) return count;
        }, signal, advance),
      ]);
      return { journals: journalResult, citations: citationResult };
    }

    async lookup(entries, cache, query, signal, advance) {
      const result = { updated: 0, missing: 0, errors: 0, skipped: 0 };
      for (const [key, value] of entries) {
        if (signal?.aborted) break;
        try {
          const found = await query(value);
          if (signal?.aborted) break;
          if (found === undefined) result.missing++;
          else { cache[key] = found; result.updated++; }
        } catch (error) {
          if (signal?.aborted) break;
          result.errors++;
          result.issue ||= error.publicMessage || (error.status ? "HTTP " + error.status : "网络请求失败或超时");
          if (error.stop || [401, 403, 429].includes(error.status)) break;
        } finally {
          if (!signal?.aborted) advance();
        }
      }
      result.skipped = (entries.size ?? entries.length) - result.updated - result.missing - result.errors;
      return result;
    }
  }

  function columns(metrics, pluginID) {
    const render = (data, column, doc, citation) => {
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
      { pluginID, dataKey: "crossref-cited-by", label: "被引数（Crossref）", width: "132", sortReverse: true,
        dataProvider: item => metrics.citations(item),
        renderCell: (_index, data, column, _first, doc) => render(data, column, doc, true) },
    ];
  }

  return { Metrics, columns, doiKey, journalName };
});
