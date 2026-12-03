const assert = require("node:assert/strict");
const { test } = require("node:test");
const item = fields => ({ getField: field => fields[field] || "", isRegularItem: () => true });

test("Only DOI copies unique DOI values in selection order, with no empty lines", () => {
  const { collectDOIs } = require("../content/scripts/metadata-tools.js");
  const result = collectDOIs([
    item({ DOI: "https://doi.org/10.1080/ABC" }),
    item({ extra: "DOI: 10.1080/abc" }),
    item({ url: "https://publisher.example/doi/full/10.1007/def" }),
    item({ title: "No DOI" }),
  ], "prefix");
  assert.deepEqual(result, { text: "doi: 10.1080/ABC\ndoi: 10.1007/def", missing: 1, count: 2 });
});

test("metadata repair preserves identifier zeros, suffixes and publication year precision", () => {
  const { localFields } = require("../content/scripts/metadata-tools.js");
  const current = { title: "研究方法。", pages: "0012 ～ 0018", volume: "007",
    issue: "03", date: "2024", edition: "III", DOI: "doi:10.1234/ABC.12" };
  const next = localFields(current, { layout: true, language: true, clean: true }, "book");
  assert.deepEqual(next, { title: "研究方法", pages: "12-18", volume: "7", issue: "3", edition: "3",
    DOI: "10.1234/ABC.12", language: "zh-CN" });
});

test("title lookup requires corroboration and refuses multiple exact DOI matches", () => {
  const { matchTitle } = require("../content/scripts/metadata-tools.js");
  const record = { DOI: "10.1234/x", title: ["A Common Title"], published: { "date-parts": [[2020]] }, author: [{ family: "Li" }] };
  assert.equal(matchTitle([record], { title: "A Common Title", year: "", creator: "" }), undefined);
  assert.equal(matchTitle([record, { ...record, DOI: "10.1234/y" }], { title: "A Common Title", year: "2020", creator: "Li" }), undefined);
  assert.equal(matchTitle([record], { title: "A common title", year: "2020", creator: "LI" }), record);
});

test("terminal failure fallback ignores success, cancellation and non-requestable entries", () => {
  const { helpCandidates } = require("../content/scripts/workflow-tools.js");
  const rows = [{ itemID:1, status:"downloaded" }, { itemID:2, status:"cancelled" },
    { itemID:3, status:"no_pdf_link" }, { itemID:4, status:"read_only" }, { itemID:5, status:"network" }];
  assert.deepEqual(helpCandidates(rows, new Set([1,2,3,4]), id => id !== 4), [3]);
});
