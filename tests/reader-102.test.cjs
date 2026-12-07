const assert = require("node:assert/strict");
const { test } = require("node:test");
const { selectedCollection } = require("../content/scripts/core.js");
const { pageBlocks, alignedSegments } = require("../content/scripts/document-translation.js");
const { ResearchTools } = require("../content/scripts/research-tools.js");

test("Zotero's reader-only pane is not queried for its collection", () => {
  assert.equal(selectedCollection({ collectionsView:null, getSelectedCollections() { throw Error("no tree"); } }, 1), null);
});

test("a translated sentence only marks matching source glyphs on each affected line", () => {
  const source = ["First sentence. Second", "sentence continues."];
  const chars = source.flatMap((line,row) => [...line].map((c,i) => ({
    c, rect:[i*5,100-row*20,i*5+5,110-row*20], lineBreakAfter:i===line.length-1,
  })));
  const [block] = pageBlocks({chars});
  const result = alignedSegments(block,{ text:"第一句。第二句没有断开。", segments:[
    {source:"First sentence.",text:"第一句。"},
    {source:"Second sentence continues.",text:"第二句没有断开。"},
  ]});
  assert.deepEqual(result[1].rects, [[80,100,110,110],[0,80,95,90]]);
  assert.equal(result[1].precise,true);
  assert.deepEqual(alignedSegments(block,{text:"译文",segments:[{source:"Unrelated text",text:"译文"}]})[0],
    {translated:"译文",text:block.text,rects:block.rects,precise:false});
});

test("Google alignment is optional and retains original segment text", async () => {
  const research=Object.assign(Object.create(ResearchTools.prototype),{ app:{settings:{get:() => undefined}},translations:new Map() });
  research.requestJSON=async () => [[["第一句。","First sentence."],["第二句。"," Second sentence."]]];
  assert.equal(await research.translate("First sentence. Second sentence."),"第一句。第二句。");
  assert.deepEqual(await research.translate("First sentence. Second sentence.",{alignment:true}), {
    text:"第一句。第二句。",segments:[{source:"First sentence.",text:"第一句。"},{source:" Second sentence.",text:"第二句。"}],
  });
});

test("figure extraction recognizes spaced publisher captions and excludes running text above", () => {
  const { captionRegions } = require("../content/scripts/document-translation.js");
  const lines = [["Paragraph lines in a two-column journal that precede the figure image.",420,true],
    ["The second body line looks similar to the ordinary text in this column.",407,true],
    ["F I G U R E 1 The conceptual framework continues",250,false],["on the next line.",240,true],
    ["Tables 1–3 are referenced in the body.",120,true]];
  const chars=lines.flatMap(([text,y,paragraph],row)=>[...text].map((c,i)=>({
    c, fontSize:row<2 ? 11 : 8, rect:[45+i*3,y,48+i*3,y+8],
    lineBreakAfter:i===text.length-1, paragraphBreakAfter:paragraph && i===text.length-1,
  })));
  const regions=captionRegions({viewBox:[0,0,600,800],chars});
  assert.equal(regions.length,1);
  assert.match(regions[0].caption,/^Figure 1 .*next line/);
  assert.equal(regions[0].rect[3],404);
  assert.ok(regions[0].rect[1]<240);
});
