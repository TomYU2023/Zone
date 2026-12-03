const assert = require("node:assert/strict");
const { test } = require("node:test");

test("hashtag editing normalizes pasted tags without removing existing tags", () => {
  const { parseTags } = require("../content/scripts/research-tools.js");
  assert.deepEqual(parseTags(" #方法，阅读; #方法\n#好文 "), ["#方法", "#阅读", "#好文"]);
});

test("reference rows keep the source order and do not invent authors or DOIs", () => {
  const { referenceRows } = require("../content/scripts/research-tools.js");
  const rows = referenceRows([
    { DOI: "10.1234/ABC", author: "Li", year: "2022", "article-title": "Paper" },
    { unstructured: "A real citation without DOI" },
  ]);
  assert.deepEqual(rows, [
    { doi: "10.1234/abc", text: "Li · 2022 · Paper" },
    { doi: "", text: "A real citation without DOI" },
  ]);
});

test("selection translation honors the service's 500-byte limit without cutting Unicode", () => {
  const { translationChunks } = require("../content/scripts/research-tools.js");
  const text = "测😀".repeat(250);
  const chunks = translationChunks(text);
  assert.equal(chunks.join(""), text);
  assert.ok(chunks.every(chunk => Buffer.byteLength(chunk, "utf8") <= 500));
});

test("the Word column reads session citations, deduplicating repeated display text", () => {
  const { wordCitations } = require("../content/scripts/research-tools.js");
  const a = { properties: { plainCitation: "[1]" } };
  const b = { properties: { plainCitation: "[1, 2]" } };
  assert.equal(wordCitations({ citationsByItemID: { 42: [a, a, b] } }, 42), "[1] · [1, 2]");
  assert.equal(wordCitations({ citationsByItemID: { 42: [a] } }, 43), "");
});
