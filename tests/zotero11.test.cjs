const assert = require("node:assert/strict");
const { test } = require("node:test");
const { selectedCollection } = require("../content/scripts/core.js");
const { pageBlocks, captionRegions } = require("../content/scripts/document-translation.js");
const { ResearchTools } = require("../content/scripts/research-tools.js");

test("Zotero 11 collection selection never calls the removed singular API", () => {
  const chosen = { id:12, libraryID:1 };
  const pane = { getSelectedCollections:() => [{id:2,libraryID:3}, {id:5,libraryID:1,deleted:true}, chosen],
    getSelectedCollection:() => { throw new Error("removed"); } };
  assert.equal(selectedCollection(pane, 1), chosen);
  assert.equal(selectedCollection({getSelectedCollection:() => chosen}), chosen);
  assert.equal(selectedCollection(pane, 4), null);
});

function page(lines) {
  return { viewBox:[0,0,600,800], chars:lines.flatMap(([text,y]) => [...text].map((c,i) =>
    ({ c, rect:[50+i*5,y,55+i*5,y+11], paragraphBreakAfter:i===text.length-1 }))) };
}

test("translated blocks retain native PDF text rectangles and leave out publication metadata", () => {
  const blocks = pageBlocks(page([["A translated paragraph.",700],["Received 2 June 2025",690],["A new paragraph.",660]]));
  assert.deepEqual(blocks.map(block => block.text), ["A translated paragraph.","A new paragraph."]);
  assert.deepEqual(blocks.map(block => block.rects[0][1]), [700,660]);
});

test("figure and table captions yield bounded PDF rectangles", () => {
  const regions = captionRegions(page([["The figure is discussed in the main text.",700],
    ["Figure 1. Stimuli",480],["表 2：实验结果",310],["A 12 5",290]]));
  assert.deepEqual(regions.map(({kind,number}) => [kind,number]), [["图","1"],["表","2"]]);
  for (const {rect:[l,b,r,t]} of regions) assert.ok(l>=0 && r<=600 && b>=0 && t<=800 && t>b);
});

test("translation cooldown does not block switching to another provider", async () => {
  const app = { id:"zone@test", settings:{get:key => ({libreTranslateURL:"http://127.0.0.1:5000"})[key]} };
  const research = Object.assign(Object.create(ResearchTools.prototype), { app, translations:new Map() });
  let attempts=0;
  research.requestJSON=async (url, options) => {
    if (url.hostname === "127.0.0.1") {
      assert.equal(url.pathname,"/translate");
      assert.equal(JSON.parse(options.body).target,"zh");
      return { translatedText:"测试文本" };
    }
    attempts++;
    const error = new Error("HTTP 429");
    error.retryAt=Date.now()+60000;
    throw error;
  };
  await assert.rejects(research.translate("A test.",{provider:"mymemory"}), /429/);
  await assert.rejects(research.translate("A second test.",{provider:"mymemory"}), /限流/);
  assert.equal(attempts,1);
  assert.equal(await research.translate("A test.",{provider:"libretranslate"}), "测试文本");
});


test("Google is the key-free default and an explicitly saved provider is retained", async () => {
  const app = { settings:{ get:key => ({fullTextProvider:"auto",translateFrom:"en",translateTo:"zh-CN"})[key] } };
  const research = Object.assign(Object.create(ResearchTools.prototype), { app, translations:new Map() });
  assert.equal(research.translationProvider("mymemory"),"mymemory");
  assert.equal(research.translationProvider(),"google");
  research.requestJSON=async url => {
    assert.equal(url.origin,"https://translate.googleapis.com");
    assert.equal(url.searchParams.get("q"),"A short test.");
    assert.equal(url.searchParams.get("tl"),"zh-CN");
    assert.equal(url.searchParams.get("key"),null);
    return [[["简短","A short"],["测试。"," test."]]];
  };
  assert.equal(await research.translate("A short test."),"简短测试。");
});

test("when Google is rate limited the default tries the free alternate instead of reusing Google", async () => {
  const app = { settings:{ get:() => undefined } };
  const research = Object.assign(Object.create(ResearchTools.prototype), { app, translations:new Map() });
  const hosts = [];
  research.requestJSON = async url => {
    hosts.push(url.hostname);
    if (url.hostname === "translate.googleapis.com") {
      throw Object.assign(new Error("HTTP 429"), { retryAt:Date.now() + 60000 });
    }
    return { responseStatus:200, responseData:{ translatedText:"备用译文" } };
  };
  assert.equal(await research.translate("A paragraph."),"备用译文");
  assert.equal(await research.translate("Another paragraph."),"备用译文");
  assert.deepEqual(hosts, ["translate.googleapis.com", "api.mymemory.translated.net", "api.mymemory.translated.net"]);
});
