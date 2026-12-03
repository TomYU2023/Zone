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
