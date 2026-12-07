const assert = require("node:assert/strict");
const { test } = require("node:test");
const { matchCitation, ReferencePane, workRow, collectionPaths } = require("../content/scripts/reference-pane.js");

const citation = "Kunz, Werner, Bernd Schmitt, and Anton Meyer (2011), “How Does Perceived Firm Innovativeness Affect the Consumer?” Journal of Business Research, 64 (8), 816–22.";
const row = { text:"How does perceived firm innovativeness affect the consumer?", doi:"10.1016/j.jbusres.2010.10.005", year:2011 };

test("a PDF citation resolves only to one corroborated DOI match", () => {
  assert.equal(matchCitation(citation, [row]), row);
  assert.equal(matchCitation(citation, [{...row, year:2021}]), null);
  assert.equal(matchCitation(citation, [row, {...row, doi:"10.1016/different"}]), null);
  assert.equal(matchCitation(citation, [{...row, text:"How consumer evaluations change"}]), null);
  assert.equal(matchCitation("Gupta, P. (2018). A review.", [{...row, text:"A review",year:2018}]), null);
});

test("an explicitly printed DOI bypasses the metadata search", async () => {
  const pane = new ReferencePane({});
  pane.search = () => { throw new Error("no lookup needed"); };
  assert.deepEqual(await pane.resolveCitation(citation, "https://doi.org/10.1016/j.jbusres.2010.10.005"), {doi:row.doi});
});

test("hover matches cache in-flight and resolved titles", async () => {
  const pane = new ReferencePane({});
  let calls = 0;
  pane.search = async () => { calls++; return [row]; };
  assert.deepEqual(await Promise.all([pane.resolveCitation(citation), pane.resolveCitation(citation)]), [row,row]);
  assert.equal(await pane.resolveCitation(citation), row);
  assert.equal(calls, 1);
});

test("citation cards retain full author names, venue, citing count zero and safe abstract text", () => {
  assert.deepEqual(workRow({title:["A Paper"], DOI:"10.1000/paper", author:[{given:"Li",family:"Wang"},{name:"Research Team"}],
    "container-title":["A Journal"], published:{"date-parts":[[2024]]}, "is-referenced-by-count":0,
    abstract:"<jats:p>A &amp; B.</jats:p><jats:p>Second paragraph.</jats:p>"}), {
    text:"A Paper", doi:"10.1000/paper", authors:"Li Wang, Research Team", journal:"A Journal",
    year:2024, count:0, abstract:"A & B.\n\nSecond paragraph.", byline:"Li Wang, Research Team · 2024 · A Journal", url:null,
  });
});

test("nested collection names show their breadcrumb", () => {
  const collections = [{id:1,name:"A"},{id:2,parentID:1,name:"Papers"},{id:3,name:"B"},{id:4,parentID:3,name:"Papers"}];
  assert.deepEqual(collectionPaths(collections).map(({id,path})=>[id,path]), [[1,"A"],[2,"A / Papers"],[3,"B"],[4,"B / Papers"]]);
});

test("Crossref rich text is decoded and duplicate abstract headings are stripped", () => {
  const data = workRow({
    title:["Trust &amp; co&#x2011;operation&nbsp;with brands"], DOI:"10.1000/html",
    "container-title":["Behavior &amp; Methods"],
    abstract:"<jats:title>Abstract</jats:title><jats:p>AbstractAbstractThis study uses &ldquo;real&rdquo; data.</jats:p><jats:p>Ideas &amp; methods.</jats:p>",
  });
  assert.equal(data.text, "Trust & co‑operation with brands");
  assert.equal(data.journal, "Behavior & Methods");
  assert.equal(data.abstract, "This study uses “real” data.\n\nIdeas & methods.");
  assert.equal(workRow({title:["A title"], abstract:"Abstracted details remain."}).abstract, "Abstracted details remain.");
});

test("automatic citation translations skip dismissed cards and source/target identity", async () => {
  const calls = [];
  const values = {translateFrom:"en", translateTo:"zh-CN"};
  const pane = new ReferencePane({settings:{get:key=>values[key]},research:{translate:async text=>{calls.push(text);return "译文";}}});
  assert.equal(await pane.translateVisible("Orphaned card", () => false), "");
  assert.equal(await pane.translateVisible("English title", () => true), "译文");
  values.translateTo = "en-US";
  assert.equal(await pane.translateVisible("English abstract", () => true), "");
  assert.deepEqual(calls, ["English title"]);
});

test("the Reference list extracts the title and journal of a printed citation without guessing a DOI", () => {
  const { printedReference } = require("../content/scripts/reference-pane.js");
  const cited = printedReference('Bellezza, F.S. and Apel, M.B. (2001), “The effects of imagery and pleasantness on recalling brand names”, Journal of Mental Imagery, Vol. 25 No. 3-4, pp. 47-62.');
  assert.equal(cited.text, "The effects of imagery and pleasantness on recalling brand names");
  assert.equal(cited.journal, "Journal of Mental Imagery");
  assert.equal(cited.year, 2001);
  assert.equal(cited.doi, undefined);
  assert.equal(printedReference("10.1108/10878570010378645"), null);
});

test("Reference queries the and variant of an ampersand journal despite a previous empty lookup", async () => {
  const asks = [];
  const metrics = {
    data:{journals:{}},
    due:(_source,key)=>key==="journal of product and brand management",
    useScholarKey:()=>{},
    fetchJournal:async name=>{ asks.push(name); return name.includes(" and ") ? ["IF 7.1"] : []; },
    lookup:async (entries,source,query)=>{
      for(const [key,value] of entries) metrics.data[source][key]=await query(value);
      return {updated:1,missing:0,errors:0};
    },
  };
  const pane=new ReferencePane({alive:true,metrics,settings:{get:()=> "test"}, saveMetrics:async()=>{}});
  assert.deepEqual(await pane.journalBadges("Journal of Product &amp; Brand Management"), ["IF 7.1"]);
  assert.deepEqual(asks, ["Journal of Product & Brand Management","Journal of Product and Brand Management"]);
});

test("PDF bibliography parsing keeps unnumbered citations and excludes the publisher's cited-by page", () => {
  const { pdfReferences } = require("../content/scripts/research-tools.js");
  const input = "Mentions here are outside the bibliography.\nReferences\n" +
    "Chan, A.K.K. and Huang, Y.Y. >1997), ```Brand naming in China:a linguistic approach'', Example Journal, Vol. 15, pp. 227-34. " +
    "Crystal, D. >2001), Language and the Internet, Cambridge University Press.\n23\n" +
    "\fThis article has been cited by:\n1. An unrelated citing article. https://doi.org/10.1234/citing";
  const list = pdfReferences(input);
  assert.equal(list.length, 2);
  assert.match(list[0].text, /^Chan.*\(1997\).*“Brand naming/);
  assert.match(list[1].text, /^Crystal/);
  assert.ok(list.every(row => !row.text.includes("cited by") && !row.doi));
});

test("the current-PDF filter matches author-year shorthand despite initials and punctuation", () => {
  const { matchesReferenceFilter } = require("../content/scripts/reference-pane.js");
  const query = "Chan and Huang 1997)";
  assert.ok(matchesReferenceFilter("Chan, A.K.K. and Huang, Y.Y. (1997), Brand naming in China", query));
  assert.equal(matchesReferenceFilter("Chan and Huang (2019), A different work", query), false);
  assert.equal(matchesReferenceFilter("Chan and Wang (1997), Another work", query), false);
});
