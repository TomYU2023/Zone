const assert = require("node:assert/strict");
const test = require("node:test");
const { CitationNetwork } = require("../content/scripts/citation-network.js");

test("author lookup keeps distinct exact identities and retrieves only the selected author's works", async () => {
  const seen = [];
  const client = new CitationNetwork(async url => {
    seen.push(url);
    return url.pathname === "/authors" ? { results:[
      { id:"https://openalex.org/A1", display_name:"Brian A. Nosek" },
      { id:"https://openalex.org/A2", display_name:"Brian A Nosek" },
      { id:"https://openalex.org/A3", display_name:"Brian Smith" },
    ] } : { results:[{ id:"https://openalex.org/W7", title:"Example paper",
      best_oa_location:{pdf_url:"https://example.org/open.pdf"} }] };
  });
  const identities = await client.findAuthors("Brian A. Nosek");
  assert.deepEqual(identities.map(row => row.id), ["A1", "A2"]);
  const works = await client.authorPapers(identities[1].id);
  assert.equal(seen.at(-1).searchParams.get("filter"), "author.id:A2");
  assert.equal(works[0].pdf, "https://example.org/open.pdf");
});

const work = (id, doi, extra = {}) => ({ id:"https://openalex.org/" + id, doi:"https://doi.org/" + doi,
  title:id, publication_year:2021, cited_by_count:0, authorships:[], ...extra });
const seed = work("W1", "10.1234/seed", { cited_by_count:80, referenced_works:["https://openalex.org/W2","https://openalex.org/W3"],
  related_works:["https://openalex.org/W3","https://openalex.org/W4"] });

test("online tracing distinguishes actual citation directions, evidence overlap, and count zero", async () => {
  const requests = [];
  const network = new CitationNetwork(async url => {
    requests.push(url.href);
    if (url.pathname.includes("/works/https://doi.org/")) return seed;
    if (url.searchParams.get("filter") === "cites:W1") {
      return { meta:{count:80}, results:[work("W5","10.1234/newer")] };
    }
    assert.equal(url.searchParams.get("filter"), "openalex:W2|W3|W4");
    return { results:[work("W4","10.1234/similar",{referenced_works:["https://openalex.org/W3"]}),
      work("W2","10.1234/earlier"),work("W3","10.1234/both")] };
  });
  const record = await network.get({ doi:"10.1234/seed", title:"Seed" });
  assert.equal(requests.length, 3);
  assert.equal(record.groups.upstream.total, 2);
  assert.deepEqual(record.groups.upstream.items.map(row => row.openAlex), ["W2","W3"]);
  assert.equal(record.groups.downstream.total, 80);
  assert.equal(record.groups.downstream.items[0].citationCount, 0);
  assert.deepEqual(record.groups.related.items.map(row => [row.openAlex,row.sharedReferences]), [["W4",1],["W3",null]]);
});

test("Crossref can supplement upstream after a provider failure without presenting its citation count as a list", async () => {
  const network = new CitationNetwork(async url => {
    if (url.hostname === "api.openalex.org") throw new Error("busy");
    if (url.hostname === "api.crossref.org") return { message:{ DOI:"10.1234/seed", reference:[{ DOI:"10.1234/upstream", "article-title":"Source" }],
      "references-count":4, "is-referenced-by-count":17 } };
    if (url.pathname.endsWith("/citations")) return { data:[{ citingPaper:{ paperId:"a".repeat(40), title:"Citing study" } }] };
    if (url.pathname.endsWith("/references")) return { data:null };
    return { recommendedPapers:[] };
  });
  const record = await network.get({ doi:"10.1234/seed", title:"Seed" });
  assert.equal(record.seed.citationCount, 17);
  assert.equal(record.groups.upstream.source, "Crossref");
  assert.equal(record.groups.upstream.total, 4);
  assert.equal(record.groups.downstream.total, null);
  assert.equal(record.groups.downstream.items[0].title, "Citing study");
});

test("citation tracing loads beyond five and requests later citations by publication year", async () => {
  const references = Array.from({ length: 24 }, (_, index) => work("W" + (index + 10), "10.1234/ref-" + index));
  const network = new CitationNetwork(async url => {
    if (url.pathname.startsWith("/works/https://doi.org/")) {
      return { ...seed, cited_by_count:24, referenced_works:references.map(row => row.id), related_works:[] };
    }
    const filter = url.searchParams.get("filter");
    const limit = Number(url.searchParams.get("per-page"));
    if (filter === "cites:W1") {
      assert.equal(url.searchParams.get("sort"), "publication_year:desc");
      const incoming = references.map((_, index) =>
        work("W" + (index + 100), "10.1234/citing-" + index, { publication_year:2026 - index }));
      return { meta:{ count:incoming.length }, results:incoming.slice(0, limit) };
    }
    assert.equal(filter, "openalex:" + references.slice(0, limit).map(row => row.id.split("/").pop()).join("|"));
    return { results:references.slice(0, limit).reverse() };
  });
  const article = { doi:"10.1234/seed" };
  const first = await network.get(article);
  const expanded = await network.get(article, false, 32);
  for (const group of ["upstream", "downstream"]) {
    assert.equal(first.groups[group].items.length, 16);
    assert.equal(first.groups[group].total, 24);
    assert.equal(expanded.groups[group].items.length, 24);
  }
  assert.equal(expanded.groups.upstream.items[0].openAlex, "W10");
  assert.equal(expanded.groups.downstream.items[0].year, 2026);
});
