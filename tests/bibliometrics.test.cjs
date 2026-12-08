const assert = require("node:assert/strict");
const { test } = require("node:test");
const { existsSync } = require("node:fs");

function metrics() {
  const path = "../content/scripts/bibliometrics.js";
  assert.ok(existsSync(require("node:path").resolve(__dirname, path)), "Zone does not yet have a metrics module");
  return require(path);
}

const item = (journal, doi) => ({
  isRegularItem: () => true,
  getField: field => ({ publicationTitle: journal, DOI: doi }[field] || ""),
});

test("refresh deduplicates journals and DOI variants, and keeps a verified zero", async () => {
  const URLs = [];
  const M = metrics();
  const cache = new M.Metrics({}, async url => {
    URLs.push(url);
    if (url.hostname === "www.easyscholar.cc") {
      assert.equal(url.searchParams.get("secretKey"), "fixture-key");
      assert.equal(url.searchParams.get("publicationName"), "Example & Research");
      return { code: 200, data: { officialRank: { all: {
        sciif: "4.2", ssci: "Q1", ajg: "4*", fms: "A", ft50: "FT50", utd24: "UTD24", xr: "心理学3区", unused: "ignore"
      } } } };
    }
    assert.equal(url.href, "https://api.crossref.org/works/10.1234%2Fx");
    return { message: { DOI: "10.1234/x", "is-referenced-by-count": 0 } };
  });
  const a = item("Example & Research", "10.1234/X");
  const b = item("example & research", "https://doi.org/10.1234/x");
  await cache.update([a, b], "fixture-key");
  assert.equal(URLs.length, 2);
  const reloaded = new M.Metrics(JSON.parse(JSON.stringify(cache.data)));
  assert.equal(reloaded.journal(b), "IF 4.2\tUTD24\tFT50\tAJG 4*\tFMS A\tSSCI Q1\txr 心理学3区");
  assert.equal(Number(reloaded.citations(a)), 0);
  assert.notEqual(reloaded.citations(a), "");
});

test("citation refresh works without EasyScholar and never overwrites a count with an error", async () => {
  const M = metrics();
  const existing = { journals: {}, counts: { "10.1234/x": 7 } };
  const cache = new M.Metrics(existing, async url => {
    assert.equal(url.hostname, "api.crossref.org");
    throw new Error("request failed");
  });
  const a = item("Example", "10.1234/x");
  const b = item("", "10.1234/y");
  const result = await cache.update([a, b], "");
  assert.equal(result.citations.errors, 2);
  assert.equal(Number(cache.citations(a)), 7);
  assert.equal(cache.citations(b), "");
  assert.equal(result.journals.updated, 0);
});

test("metrics report source-level progress and identify a key rejected by EasyScholar", async () => {
  const M = metrics();
  const events = [];
  const cache = new M.Metrics({}, async url => {
    if (url.hostname === "www.easyscholar.cc") return { code: 40005, data: null };
    return { message: { DOI: "10.1234/x", "is-referenced-by-count": 3 } };
  });
  const result = await cache.update([item("Example", "10.1234/x")], "fixture", undefined, progress => events.push(progress));
  assert.equal(result.journals.issue, "EasyScholar 返回代码 40005");
  assert.deepEqual(events.at(-1), { done: 2, total: 2 });
});

test("automatic metrics retain zero counts, reuse verified negatives, and pick up edited DOIs", async () => {
  const M = metrics();
  const calls = [];
  const cache = new M.Metrics({}, async url => {
    calls.push(url.href);
    if (url.hostname === "www.easyscholar.cc") return { code:200, data:{} };
    const doi = decodeURIComponent(url.pathname.slice("/works/".length));
    return doi.endsWith("/unknown") ? null : { message:{ DOI:doi, "is-referenced-by-count":0 } };
  });
  const oldItems = [item("Example", "10.1234/zero"), item("Example", "10.1234/unknown")];
  await cache.update(oldItems, "fixture", undefined, undefined, { automatic:true });
  assert.equal(calls.length, 3);
  await cache.update(oldItems, "fixture", undefined, undefined, { automatic:true });
  assert.equal(calls.length, 3);
  const changed = [item("Example", "10.1234/new")];
  await cache.update(changed, "fixture", undefined, undefined, { automatic:true });
  assert.equal(calls.length, 4);
  assert.equal(Number(cache.citations(changed[0])), 0);
});

test("an automatic provider cooldown does not block the other source and clears on key changes", async () => {
  const M = metrics();
  let journals = 0;
  let counts = 0;
  const cache = new M.Metrics({}, async url => {
    if (url.hostname === "www.easyscholar.cc") {
      journals++;
      if (url.searchParams.get("secretKey") === "bad") return { code:40005 };
      return { code:200, data:{ officialRank:{ all:{ sciif:"3.0" } } } };
    }
    counts++;
    return null;
  });
  const rows = [item("A", "10.1234/a"), item("B", "10.1234/b")];
  await cache.update(rows, "bad", undefined, undefined, { automatic:true });
  assert.equal(journals, 1);
  assert.equal(counts, 2);
  await cache.update(rows, "bad", undefined, undefined, { automatic:true });
  assert.equal(journals, 1);
  await cache.update(rows, "good", undefined, undefined, { automatic:true });
  assert.equal(journals, 3);
  assert.equal(counts, 2);
  assert.equal(cache.journal(rows[1]), "IF 3.0");
});

test("the automatic source scans just the viewport and eight rows ahead", () => {
  const M = metrics();
  const touched = [];
  const win = {
    Zotero_Tabs:{ selectedType:"library" },
    ZoteroPane:{ itemsView:{
      _treebox:{ getFirstVisibleRow:()=>100, getLastVisibleRow:()=>104 },
      getRowCount:()=>5576,
      getRow(index) {
        touched.push(index);
        return { ref:{ id:index, isRegularItem:()=>index !== 102 } };
      },
    } },
  };
  assert.deepEqual(M.visibleItems([win]).map(entity => entity.id),
    [100,101,103,104,105,106,107,108,109,110,111,112]);
  assert.deepEqual(touched, [100,101,102,103,104,105,106,107,108,109,110,111,112]);
  win.Zotero_Tabs.selectedType = "reader";
  assert.deepEqual(M.visibleItems([win]), []);
});

test("automatic metrics use visible gallery cards while the item table is hidden", () => {
  const M = metrics();
  const win = { Zotero_Tabs:{ selectedType:"library" }, ZoteroPane:{
    get itemsView() { assert.fail("hidden item table was queried"); },
  } };
  assert.deepEqual(M.visibleItems([win], () => [{id:12}, {id:12}, {id:13, deleted:true}, {id:14}]).map(item => item.id), [12,14]);
  assert.deepEqual(M.visibleItems([win], () => []), []);
});

test("Zone keeps the EasyScholar key empty on first install and preserves the user's own saved key", () => {
  const { Settings } = require("../content/scripts/settings.js");
  const prefs = new Map([["extensions.zotero.zoterostyle.easyscholar.secretKey", "other-plugin-fixture"]]);
  const settings = new Settings(prefs);
  settings.migrate();
  assert.equal(settings.get("easyScholarKey") || "", "");
  settings.set("easyScholarKey", "zone-user-fixture");
  settings.migrate();
  assert.equal(settings.get("easyScholarKey"), "zone-user-fixture");
});
