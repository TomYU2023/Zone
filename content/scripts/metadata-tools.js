(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./core.js"));
  else root.ZoneMetadataTools = factory(root.ZoneCore);
})(globalThis, function (C) {
  "use strict";
  const fields = ["title", "shortTitle", "DOI", "url", "extra", "date", "language", "volume", "issue",
    "pages", "edition", "publicationTitle", "journalAbbreviation", "ISSN", "ISBN", "publisher",
    "place", "university", "thesisType", "institution", "repository", "series", "numPages"];
  const places = { "北京大学": "北京", "清华大学": "北京", "中国人民大学": "北京", "复旦大学": "上海",
    "上海交通大学": "上海", "浙江大学": "杭州", "南京大学": "南京", "武汉大学": "武汉",
    "大连理工大学": "大连", "东北大学": "沈阳", "辽宁大学": "沈阳", "东北财经大学": "大连",
    "辽宁师范大学": "大连", "沈阳师范大学": "沈阳", "大连海事大学": "大连" };
  const trim = text => typeof text === "string" ? text.trim() : "";
  const onlineTypes = new Set(["journalArticle", "conferencePaper", "preprint", "webpage"]);
  const label = key => ({ DOI:"DOI", title:"标题", shortTitle:"简称", publicationTitle:"刊名", journalAbbreviation:"期刊缩写",
    issue:"期", volume:"卷", pages:"页码", date:"日期", edition:"版次", place:"地点", language:"语言",
    university:"大学", thesisType:"学位类型", extra:"其他", creators:"作者", itemType:"条目类型" })[key] || key;

  function value(item, field) {
    try { return trim(item.getField(field)); } catch { return ""; }
  }

  function extractDOI(data) {
    return C.itemDOI({ doi: data.DOI, extra: data.extra, url: data.url }) || C.normalizeDOI(data.url);
  }

  function shortDOI(value) {
    return trim(value).match(/^(?:(?:doi:\s*)|(?:https?:\/\/(?:dx\.)?doi\.org\/))?(10\/[\da-z]+)$/i)?.[1] || "";
  }

  function collectDOIs(items, format = "prefix") {
    const found = new Map();
    let missing = 0;
    for (const item of items) {
      const doi = extractDOI({ DOI: value(item, "DOI"), extra: value(item, "extra"), url: value(item, "url") });
      if (!doi) missing++;
      else if (!found.has(doi.toLowerCase())) found.set(doi.toLowerCase(), doi);
    }
    const output = doi => format === "raw" ? doi : format === "url" ? "https://doi.org/" + doi : "doi: " + doi;
    return { text: [...found.values()].map(output).join("\n"), missing, count: found.size };
  }

  function numeral(raw) {
    const text = raw.trim();
    if (/^(?:修订(?:版)?|revised(?: edition)?)$/i.test(text)) return /修订/.test(text) ? "修订版" : "Revised Edition";
    const token = text.replace(/\s*(?:ed\.|edition)$/i, "");
    const words = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
    const n = words.indexOf(token.toLowerCase());
    if (n >= 0) return String(n + 1);
    const digits = token.match(/^(?:第\s*)?(\d+)(?:st|nd|rd|th|版|卷)?$/i);
    if (digits) return String(Number(digits[1]));
    const c = token.match(/^第?([一二三四五六七八九十])(?:版|卷)?$/);
    if (c) return String("一二三四五六七八九十".indexOf(c[1]) + 1);
    if (/^(?=[IVXLCDM]+$)M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/i.test(token)) {
      const weights = { I:1,V:5,X:10,L:50,C:100,D:500,M:1000 };
      const list = [...token.toUpperCase()].map(x => weights[x]);
      return String(list.reduce((sum, val, i) => sum + (val < (list[i + 1] || 0) ? -val : val), 0));
    }
    return raw;
  }

  function dateISO(raw) {
    const match = raw.match(/^(\d{4})[./年-](\d{1,2})(?:[./月-](\d{1,2})日?)?月?$/);
    if (!match) return raw;
    const [, y, m, d] = match;
    if (Number(m) < 1 || Number(m) > 12 || (d && (Number(d) < 1 || Number(d) > new Date(Date.UTC(Number(y), Number(m), 0)).getUTCDate()))) return raw;
    return [y, m.padStart(2, "0"), ...(d ? [d.padStart(2, "0")] : [])].join("-");
  }

  function localFields(current, opts, type, toSentenceCase = value => value) {
    const changes = {};
    const set = (field, next) => { if (next !== current[field] && (current[field] || next)) changes[field] = next; };
    if (opts.clean) for (const [field, original] of Object.entries(current)) {
      if (/^(?:null|undefined|N\/A|not available)$/i.test(original)) set(field, "");
      else if (field !== "extra" && /[\t\r\n]| {2,}/.test(original)) set(field, original.replace(/\s+/g, " ").trim());
    }
    if (opts.extra && current.extra) {
      const rows = current.extra.split(/\r?\n/);
      const structured = rows.filter(row => /^[\w -]+:\s*\S/.test(row)).map(row => row.trim());
      const other = rows.filter(row => !/^[\w -]+:\s*\S/.test(row));
      set("extra", [...structured.sort((a,b) => a.localeCompare(b)), ...other].join("\n").trim());
    }
    const doi = extractDOI(current);
    if (doi) set("DOI", doi);
    if (opts.layout) {
      for (const field of ["title", "shortTitle"]) {
        const text = (changes[field] ?? current[field] ?? "").trim();
        if (!text) continue;
        const title = text.replace(/\u3000/g, " ").replace(/(?<!\.)[。.]$/, "");
        let next = opts.case && !/[<>\p{Script=Han}]/u.test(title) ? toSentenceCase(title) : title;
        if (opts.formula && !/[<>]/.test(title)) {
          next = next.replace(/\b(?:H2O|CO2|NO2|SO2|CH4|NH3|TiO2|Cu2O|Fe2O3|H2O2)\b/g,
            formula => formula.replace(/\d+/g, number => "<sub>" + number + "</sub>"))
            .replace(/\b(?:Fe|Co|Cu|Zn|Ni|Mn|Cr|Ca|Mg|Al)([123][+-])(?![\d\w])/g,
              (formula, charge) => formula.slice(0, -charge.length) + "<sup>" + charge + "</sup>");
        }
        set(field, next);
      }
      for (const field of ["volume", "issue"]) {
        const raw = current[field] || "";
        if (/^\d+$/.test(raw)) set(field, raw.replace(/^0+(?=\d)/, ""));
      }
      if (current.pages) {
        set("pages", current.pages.replace(/(\d)\s*[‐‑–—～~－]\s*(\d)/g, "$1-$2")
          .replace(/(\d)\s*\+\s*(\d)/g, "$1,$2").replace(/(^|[-,;]\s*)0+(?=\d)/g, "$1"));
      }
      if (current.date) set("date", dateISO(current.date));
      if (current.edition) set("edition", numeral(current.edition));
      if (type === "book" && current.volume && !/^\d+$/.test(current.volume)) set("volume", numeral(current.volume));
      if (type === "thesis") {
        if (current.university && /\p{Script=Han}/u.test(current.university)) set("university", current.university.replace(/\(/g, "（").replace(/\)/g, "）"));
        if (current.thesisType) {
          const raw = current.thesisType;
          if (/^硕士(?:论文)?$/.test(raw)) set("thesisType", "硕士学位论文");
          if (/^博士(?:论文)?$/.test(raw)) set("thesisType", "博士学位论文");
          if (/^(?:master'?s?|msc|ma)$/i.test(raw)) set("thesisType", "Master thesis");
          if (/^(?:ph\.?d\.?|doctorate|doctoral)$/i.test(raw)) set("thesisType", "Doctoral dissertation");
        }
        if (!current.place && current.university) {
          const place = opts.places?.[current.university] || places[current.university];
          if (place) set("place", place);
        }
      }
      const alias = opts.journals?.[current.publicationTitle];
      if (alias?.name) set("publicationTitle", alias.name);
      if (alias?.abbr && !current.journalAbbreviation) set("journalAbbreviation", alias.abbr);
    }
    if (opts.language && !current.language && current.title) {
      if (/\p{Script=Han}/u.test(current.title) && !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(current.title)) set("language", "zh-CN");
      else if (/^[\x00-\x7F]+$/.test(current.title) && /[a-z]{3}/i.test(current.title)) set("language", "en");
    }
    return changes;
  }

  function matchTitle(records, cite) {
    const title = C.normalizeTitle(cite.title);
    if (!title || (!cite.creator && !cite.year)) return;
    const matches = new Map();
    for (const record of records || []) {
      if (C.normalizeTitle(record.title?.[0]) !== title) continue;
      const years = ["published", "published-print", "published-online", "issued"].map(field => String(record[field]?.["date-parts"]?.[0]?.[0] || ""));
      if (cite.year && !years.includes(String(cite.year))) continue;
      if (cite.creator && C.normalizeTitle(record.author?.[0]?.family) !== C.normalizeTitle(cite.creator)) continue;
      const doi = C.normalizeDOI(record.DOI).toLowerCase();
      if (doi) matches.set(doi, record);
    }
    if (matches.size === 1) return matches.values().next().value;
  }

  function crossrefFields(record) {
    const parts = (record.published || record.issued)?.["date-parts"]?.[0];
    return { DOI:C.normalizeDOI(record.DOI), title:record.title?.[0], shortTitle:record["short-title"]?.[0],
      publicationTitle:record["container-title"]?.[0], journalAbbreviation:record["short-container-title"]?.[0],
      ISSN:record.ISSN?.[0], ISBN:record.ISBN?.[0], volume:record.volume, issue:record.issue,
      pages:record.page || record["article-number"], publisher:record.publisher, language:record.language,
      date:parts?.filter(part => Number.isInteger(part) && part > 0).map((part, i) => String(part).padStart(i ? 2 : 4, "0")).join("-") };
  }

  class MetadataTools {
    constructor(app) { this.app = app; }

    options() {
      const flag = (name, initial) => this.app.settings.get(name) ?? initial;
      const mappings = (name, journal) => Object.fromEntries(String(flag(name, "")).split(/\r?\n/)
        .map(line => line.split("|").map(part => part.trim())).filter(row => row[0] && row[1])
        .map(([key, val, abbr]) => [key, journal ? { name:val, abbr } : val]));
      return { clean:flag("metaClean", true), layout:flag("metaLayout", true), language:flag("metaLanguage", true),
        extra:flag("metaExtra", false), formula:flag("metaFormula", false),
        abbreviation:flag("metaAbbreviation", true),
        duplicate:flag("metaDuplicates", true), case:flag("metaTitleCase", false), authors:flag("metaAuthors", false),
        overwrite:flag("metaOverwrite", false), lookUp:flag("metaFindDOI", true), type:flag("metaChangeType", false),
        places:mappings("metaPlaces", false), journals:mappings("metaJournals", true) };
    }

    read(item) {
      return Object.fromEntries(fields.map(key => [key, value(item, key)]));
    }

    async crossref(current, item, opts) {
      const doi = extractDOI(current);
      if (doi) {
        const get = async doi => {
          const message = (await this.app.research.requestJSON(new URL("https://api.crossref.org/works/" + encodeURIComponent(doi))))?.message;
          if (C.normalizeDOI(message?.DOI).toLowerCase() === doi.toLowerCase()) return message;
        };
        const record = await get(doi);
        if (opts.type && Zotero.ItemTypes.getName(item.itemTypeID) === "preprint") {
          const journalDOI = record?.relation?.["is-preprint-of"]?.find(related => related["id-type"] === "doi")?.id;
          const journal = journalDOI ? await get(journalDOI) : null;
          if (journal?.type === "journal-article") return journal;
        }
        return record;
      } else if (opts.lookUp && current.title) {
        const creator = item.getCreators().find(entry => entry.lastName)?.lastName;
        const year = current.date.match(/\b(?:19|20)\d{2}\b/)?.[0];
        if (!creator && !year) return;
        const url = new URL("https://api.crossref.org/works");
        url.searchParams.set("query.bibliographic", [current.title, creator, year].filter(Boolean).join(" "));
        url.searchParams.set("rows", "8");
        const matches = (await this.app.research.requestJSON(url))?.message?.items;
        return matchTitle(matches, { title:current.title, creator, year });
      }
    }

    async resolveShortDOI(short) {
      const data = await this.app.research.requestJSON(new URL("https://doi.org/api/handles/" + short));
      return C.normalizeDOI(data?.values?.find(entry => entry.type === "HS_ALIAS")?.data?.value);
    }

    async translated(bookISBN) {
      const translate = new Zotero.Translate.Search();
      translate.setIdentifier({ ISBN:bookISBN });
      const translators = await translate.getTranslators();
      if (!translators.length) return;
      translate.setTranslator(translators);
      const [record] = await translate.translate({ libraryID:false, saveAttachments:false }) || [];
      return record;
    }

    async checkDuplicate(item, doi, title) {
      if (!doi && !title) return false;
      const search = new Zotero.Search();
      search.libraryID = item.libraryID;
      search.addCondition(doi ? "DOI" : "title", "is", doi || title);
      return (await search.search()).some(id => id !== item.id && Zotero.Items.get(id)?.isRegularItem());
    }

    async planItem(item, mode, opts) {
      const current = this.read(item);
      const type = Zotero.ItemTypes.getName(item.itemTypeID);
      const plan = { id:item.id, title:item.getDisplayTitle(), type, changes:[], warnings:[] };
      if (item.deleted || !Zotero.Libraries.get(item.libraryID)?.editable) {
        plan.warnings.push("条目所在文库不可写");
        return plan;
      }
      const edits = mode === "repair" ? localFields(current, opts, type, text => Zotero.Utilities.sentenceCase(text)) : {};
      if (mode === "repair" && opts.abbreviation && current.publicationTitle && !current.journalAbbreviation && !edits.journalAbbreviation) {
        const title = edits.publicationTitle || current.publicationTitle;
        try {
          const cache = { default:{ "container-title":Object.create(null) } };
          Zotero.Cite.getAbbreviation(null, cache, "default", "container-title", title);
          const abbreviation = cache.default["container-title"][title];
          if (abbreviation && abbreviation !== title) edits.journalAbbreviation = abbreviation;
        } catch { plan.warnings.push("Zotero 的本地期刊缩写表不可用"); }
      }
      if (mode === "short") {
        const doi = extractDOI(current);
        if (doi) {
          const short = new URL("https://shortdoi.org/" + doi.split("/").map(encodeURIComponent).join("/"));
          short.searchParams.set("format", "json");
          const record = await this.app.research.requestJSON(short);
          const alias = shortDOI(record?.ShortDOI);
          if (alias && C.normalizeDOI(record?.DOI).toLowerCase() === doi.toLowerCase()) {
            const other = current.extra.split(/\r?\n/).filter(line => !/^\s*short-doi\s*:/i.test(line));
            edits.extra = [...other.filter(line => line.trim()), "short-doi: " + alias].join("\n");
          } else plan.warnings.push("DOI 服务未返回匹配的短 DOI");
        } else plan.warnings.push("缺少可用于生成别名的长 DOI");
      } else if (mode === "update" || mode === "discover") {
        try {
          const short = shortDOI(current.DOI) || shortDOI(current.url);
          const long = short ? await this.resolveShortDOI(short) : "";
          const lookup = long ? { ...current, DOI:long } : current;
          if (mode === "discover" && extractDOI(lookup)) edits.DOI = extractDOI(lookup);
          else if (type === "book" && current.ISBN && mode === "update") {
            const record = await this.translated(current.ISBN);
            if (record) for (const key of ["title", "shortTitle", "publisher", "place", "date", "edition", "volume", "numPages", "language", "ISBN"]) {
              if (trim(record[key]) && (!current[key] || opts.overwrite)) edits[key] = trim(record[key]);
            }
            if (!record) plan.warnings.push("未查到对应 ISBN");
          } else if (onlineTypes.has(type) || extractDOI(current)) {
            const record = await this.crossref(lookup, item, opts);
            if (record) {
              const values = crossrefFields(record);
              if (mode === "discover") edits.DOI = values.DOI;
              else {
                for (const [key, val] of Object.entries(values)) {
                  if (trim(val) && (!current[key] || opts.overwrite || key === "DOI")) edits[key] = trim(val);
                }
                if (opts.type && ["preprint", "webpage"].includes(type) && record.type === "journal-article") plan.newType = "journalArticle";
                if (record.author?.length && (!item.getCreators().length || opts.overwrite)) {
                  plan.creators = record.author.filter(author => author.family || author.name).map(author => ({
                    creatorType:"author", firstName:author.given || "", lastName:author.family || author.name,
                    fieldMode:author.name && !author.family ? 1 : 0,
                  }));
                }
              }
            } else plan.warnings.push("未找到可核对的唯一 DOI 或元数据");
          } else plan.warnings.push("该条目没有可用于更新的 DOI 或 ISBN");
        } catch (error) { plan.warnings.push(error.message); }
      }
      if (mode === "repair" && opts.authors) {
        const transform = name => name && (name === name.toLowerCase() || name === name.toUpperCase())
          ? name.toLowerCase().replace(/(^|[ '\-])(\p{L})/gu, (_, gap, letter) => gap + letter.toUpperCase()) : name;
        const previous = item.getCreators();
        const next = previous.map(author => author.fieldMode ? author : { ...author, firstName:transform(author.firstName), lastName:transform(author.lastName) });
        if (JSON.stringify(next) !== JSON.stringify(previous)) plan.creators = next;
      }
      if (mode === "repair" && opts.duplicate && await this.checkDuplicate(item, edits.DOI || extractDOI(current), current.title)) {
        plan.warnings.push("文库中存在相同 DOI 或标题的条目，请人工检查重复项");
      }
      if (mode === "repair" && type === "webpage" && extractDOI(current)) plan.warnings.push("网页条目含 DOI，可用「更新原始元数据」核对类型");
      if (mode === "repair" && type === "journalArticle" && /^https?:\/\/(?:www\.)?arxiv\.org\//i.test(current.url)) plan.warnings.push("来源为 arXiv，请核对预印本和正式发表版本");
      const typeID = plan.newType ? Zotero.ItemTypes.getID(plan.newType) : item.itemTypeID;
      for (const [key, after] of Object.entries(edits)) {
        const id = Zotero.ItemFields.getID(key);
        if (after !== current[key] && id && Zotero.ItemFields.isValidForType(id, typeID)) {
          plan.changes.push({ key, label:label(key), before:current[key], after });
        } else if (key === "DOI" && after && after !== current.DOI && !Zotero.ItemFields.isValidForType(id, typeID)) {
          plan.changes.push({ key:"extra", label:"其他 · DOI", before:current.extra, after:[current.extra, "DOI: " + after].filter(Boolean).join("\n") });
        }
      }
      if (plan.creators?.length) plan.beforeCreators = item.getCreators();
      return plan;
    }

    async apply(plans) {
      let saved = 0;
      const skipped = [];
      for (const plan of plans) {
        const item = Zotero.Items.get(plan.id);
        if (!item || item.deleted || !Zotero.Libraries.get(item.libraryID)?.editable
          || Zotero.ItemTypes.getName(item.itemTypeID) !== plan.type
          || plan.changes.some(change => value(item, change.key) !== change.before)
          || (plan.beforeCreators && JSON.stringify(item.getCreators()) !== JSON.stringify(plan.beforeCreators))) {
          skipped.push(plan.title);
          continue;
        }
        try {
          if (plan.newType) item.setType(Zotero.ItemTypes.getID(plan.newType));
          for (const { key, after } of plan.changes) item.setField(key, after);
          if (plan.creators?.length) item.setCreators(plan.creators);
          await item.saveTx();
          saved++;
        } catch (error) {
          await item.reload(undefined, true).catch(() => {});
          skipped.push(plan.title + "（" + error.message + "）");
        }
      }
      return { saved, skipped };
    }

    copyDOIs(items) {
      const result = collectDOIs(items, this.app.settings.get("doiCopyFormat") || "prefix");
      if (result.count) Zotero.Utilities.Internal.copyTextToClipboard(result.text);
      this.app.alert(result.count
        ? `已复制 ${result.count} 个 DOI。` + (result.missing ? `另有 ${result.missing} 个条目无 DOI，可用「查找并补全 DOI」。` : "")
        : "选中的条目没有可提取的 DOI。");
      return result;
    }

    open(mode, items) {
      const dialog = Zotero.getMainWindow().openDialog("chrome://zone/content/metadata.xhtml", "",
        "chrome,centerscreen,resizable,width=840,height=660", { tools:this, mode, items });
      this.app.windows.add(dialog);
      return dialog;
    }
  }

  return { MetadataTools, collectDOIs, localFields, matchTitle };
});
