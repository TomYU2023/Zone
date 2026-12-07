(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./core.js"));
  else root.ZoneCitationNetwork = factory(root.ZoneCore);
})(globalThis, function (C) {
  "use strict";
  const kinds = ["upstream", "downstream", "related"];
  const defaultLimit = 16;
  const alexFields = "id,doi,title,publication_year,cited_by_count,authorships,referenced_works,primary_location,best_oa_location,type";
  const semanticFields = "paperId,title,externalIds,url,year,authors,citationCount,referenceCount";
  const normalize = text => String(text || "").normalize("NFKC").toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, "");
  const doi = value => C.normalizeDOI(value).toLowerCase();
  const openID = value => String(value || "").match(/(?:^|\/)W\d+$/i)?.[0]?.replace("/", "").toUpperCase() || "";
  const paperID = value => /^[a-f\d]{40}$/i.test(value) ? value : "";
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const outcome = (value, source, total = null) => ({ items:value, source, total });
  const unavailable = source => ({ ...outcome([], source), unavailable:true });

  function workRecord(value, openAlex) {
    const record = openAlex ? {
      openAlex:openID(value?.id),
      doi:doi(value?.doi),
      url:C.httpURL(value?.id),
      pdf:C.httpURL(value?.best_oa_location?.pdf_url),
      type:value?.type || "",
      authors:(value?.authorships || []).map(entry => entry.author?.display_name).filter(Boolean),
      author:(value?.authorships || []).slice(0,3).map(entry => entry.author?.display_name).filter(Boolean).join(", "),
      year:count(value?.publication_year), citationCount:count(value?.cited_by_count),
      journal:value?.primary_location?.source?.display_name || "",
      references:Array.isArray(value?.referenced_works) ? value.referenced_works.map(openID).filter(Boolean) : null,
    } : {
      semantic:paperID(value?.paperId),
      doi:doi(value?.externalIds?.DOI),
      url:C.httpURL(value?.url),
      author:(value?.authors || []).slice(0,3).map(entry => entry.name).filter(Boolean).join(", "),
      year:count(value?.year), citationCount:count(value?.citationCount),
    };
    const title = String(value?.title || "").trim();
    if (!title && !record.doi && !record.openAlex && !record.semantic) return null;
    return { ...record, title:title || record.doi || record.openAlex || record.semantic };
  }

  function list(values, convert) {
    const unique = new Map();
    for (const value of values || []) {
      const record = convert(value);
      if (!record) continue;
      const key = record.doi || record.openAlex || record.semantic || normalize(record.title);
      if (key && !unique.has(key)) unique.set(key, record);
    }
    return [...unique.values()];
  }

  function commonReferences(seed, item) {
    if (!Array.isArray(seed) || !Array.isArray(item)) return null;
    const earlier = new Set(seed);
    return [...new Set(item)].filter(id => earlier.has(id)).length;
  }

  class CitationNetwork {
    constructor(request) {
      this.request = request;
      this.cache = new Map();
    }

    key(seed) { return doi(seed.doi) || openID(seed.openAlex) || paperID(seed.semantic) || normalize(seed.title); }

    async findAuthors(name) {
      const url = new URL("https://api.openalex.org/authors");
      url.searchParams.set("search", name);
      url.searchParams.set("select", "id,display_name,works_count,last_known_institutions");
      url.searchParams.set("per-page", "12");
      const response = await this.request(url);
      return (response?.results || []).filter(row => normalize(row.display_name) === normalize(name)).map(row => ({
        id:String(row.id || "").match(/A\d+$/u)?.[0] || "", name:row.display_name, works:row.works_count,
        institution:row.last_known_institutions?.[0]?.display_name || "",
      })).filter(row => row.id);
    }

    async authorPapers(id) {
      if (!/^A\d+$/u.test(id)) throw new Error("作者标识无效。");
      const url = new URL("https://api.openalex.org/works");
      url.searchParams.set("filter", "author.id:" + id);
      url.searchParams.set("sort", "cited_by_count:desc");
      url.searchParams.set("select", alexFields.replace(",referenced_works", ""));
      url.searchParams.set("per-page", "24");
      return list((await this.request(url))?.results, row => workRecord(row, true));
    }

    get(seed, fresh = false, limit = defaultLimit) {
      const identity = this.key(seed);
      const key = identity && identity + ":" + limit;
      if (!key) throw new Error("请选择有标题、DOI 或数据库标识的文献。");
      const old = this.cache.get(key);
      if (!fresh && old && Date.now() - old.time < 10 * 60 * 1000) return old.job;
      const job = this.load(seed, limit);
      if (this.cache.size >= 30) this.cache.delete(this.cache.keys().next().value);
      this.cache.set(key, { job, time:Date.now() });
      job.catch(() => { if (this.cache.get(key)?.job === job) this.cache.delete(key); });
      return job;
    }

    async load(seed, limit) {
      let record;
      try { record = await this.openAlex(seed, limit); }
      catch { record = { seed, groups:{} }; }
      const missing = kinds.filter(kind => !record.groups[kind] || record.groups[kind].unavailable);
      const fallback = await Promise.all(missing.map(kind => this.secondary(kind, record.seed, limit).catch(() => null)));
      for (const [index, kind] of missing.entries()) record.groups[kind] = fallback[index] || unavailable("数据库");
      if (!record.groups.upstream.items.length && record.seed.doi) {
        try {
          const crossref = await this.crossref(record.seed.doi, limit);
          if (crossref.group.items.length || record.groups.upstream.unavailable) record.groups.upstream = crossref.group;
          if (record.seed.citationCount == null && crossref.citationCount != null) {
            record.seed = { ...record.seed, citationCount:crossref.citationCount, citationSource:"Crossref" };
          }
        } catch { /* Keep provider status when Crossref is unavailable. */ }
      }
      return record;
    }

    async openAlex(seed, limit) {
      const prefix = "https://api.openalex.org/works";
      const alexID = openID(seed.openAlex);
      const selectedDOI = doi(seed.doi);
      let work;
      if (alexID || selectedDOI) {
        const url = new URL(prefix + "/" + (alexID || "https://doi.org/" + encodeURIComponent(selectedDOI)));
        url.searchParams.set("select", alexFields + ",related_works");
        work = await this.request(url);
      } else if (seed.title && !seed.semantic) {
        const url = new URL(prefix);
        url.searchParams.set("search", seed.title);
        url.searchParams.set("per-page", "8");
        url.searchParams.set("select", alexFields + ",related_works");
        const exact = ((await this.request(url))?.results || []).filter(row => normalize(row.title) === normalize(seed.title)
          && (!seed.year || row.publication_year === Number(seed.year)));
        if (exact.length === 1) work = exact[0];
      }
      const identified = workRecord(work, true);
      if (!identified?.openAlex) return { seed, groups:{} };
      const current = { ...seed, ...identified, doi:selectedDOI || identified.doi, citationSource:"OpenAlex" };
      const earlier = identified.references || [];
      const similar = (work.related_works || []).map(openID).filter(id => id && id !== identified.openAlex);
      const ids = [...new Set([...earlier.slice(0,limit), ...similar.slice(0,limit)])];
      const neighborsURL = new URL(prefix);
      neighborsURL.searchParams.set("filter", "openalex:" + ids.join("|"));
      neighborsURL.searchParams.set("per-page", String(ids.length));
      neighborsURL.searchParams.set("select", alexFields);
      const incomingURL = new URL(prefix);
      incomingURL.searchParams.set("filter", "cites:" + identified.openAlex);
      incomingURL.searchParams.set("sort", "publication_year:desc");
      incomingURL.searchParams.set("per-page", String(limit));
      incomingURL.searchParams.set("select", alexFields.replace(",referenced_works", ""));
      const [neighbors, incoming] = await Promise.allSettled([
        ids.length ? this.request(neighborsURL) : Promise.resolve({ results:[] }),
        current.citationCount === 0 ? Promise.resolve({ results:[], meta:{ count:0 } }) : this.request(incomingURL),
      ]);
      const groups = {};
      if (neighbors.status === "fulfilled" && Array.isArray(neighbors.value?.results)) {
        const rows = new Map(neighbors.value.results.map(row => [openID(row.id),row]));
        const find = ids => list(ids.slice(0,limit).map(id => rows.get(id)).filter(Boolean), row => workRecord(row, true));
        const references = find(earlier);
        const related = find(similar).map(row => ({ ...row, sharedReferences:commonReferences(identified.references, row.references) }))
          .sort((a,b) => (b.sharedReferences ?? -1) - (a.sharedReferences ?? -1));
        groups.upstream = references.length || !earlier.length ? outcome(references, "OpenAlex", earlier.length) : null;
        groups.related = related.length || !similar.length ? outcome(related, "OpenAlex", similar.length) : null;
      }
      if (incoming.status === "fulfilled" && Array.isArray(incoming.value?.results)) {
        groups.downstream = outcome(list(incoming.value.results, row => workRecord(row, true)),
          "OpenAlex", count(incoming.value.meta?.count) ?? current.citationCount);
      }
      return { seed:current, groups };
    }

    async secondary(kind, seed, limit) {
      const id = paperID(seed.semantic) || (seed.doi ? "DOI:" + encodeURIComponent(doi(seed.doi)) : "");
      if (!id) return null;
      const url = new URL(kind === "related"
        ? "https://api.semanticscholar.org/recommendations/v1/papers/forpaper/" + id
        : "https://api.semanticscholar.org/graph/v1/paper/" + id + (kind === "upstream" ? "/references" : "/citations"));
      url.searchParams.set("fields", semanticFields);
      url.searchParams.set("limit", String(limit));
      const result = await this.request(url);
      const rows = kind === "related" ? result?.recommendedPapers
        : result?.data?.map(record => record[kind === "upstream" ? "citedPaper" : "citingPaper"]);
      return Array.isArray(rows) ? outcome(list(rows, row => workRecord(row, false)), "Semantic Scholar") : null;
    }

    async crossref(value, limit) {
      const result = await this.request(new URL("https://api.crossref.org/works/" + encodeURIComponent(value)));
      const work = result?.message;
      if (doi(work?.DOI) !== value) throw new Error("Crossref 未识别此 DOI。");
      const references = list((work.reference || []).slice(0,limit), row => {
        const id = doi(row.DOI);
        const title = row["article-title"] || row["volume-title"] || row.unstructured || id;
        return title ? { title, doi:id, author:row.author || "", year:row.year || "", journal:row["journal-title"] || "" } : null;
      });
      return { group:outcome(references, "Crossref", count(work["references-count"])), citationCount:count(work["is-referenced-by-count"]) };
    }
  }

  return { CitationNetwork };
});
