const assert = require("node:assert/strict");
const { test } = require("node:test");

test("translation appends once while preserving hand-written comments", () => {
  const { mergeComment } = require("../content/scripts/reader-enhancements.js");
  const first = mergeComment("自己的观点", "本文研究了消费者的偏好。");
  assert.equal(first, "自己的观点\n\n本文研究了消费者的偏好。");
  assert.equal(mergeComment(first, "本文研究了消费者的偏好。"), first);
  assert.equal(mergeComment("  ", "译文内容"), "译文内容");
  assert.equal(mergeComment("自己的观点\n\n译文：本文研究了消费者的偏好。", "本文研究了消费者的偏好。"), first);
});

test("cross-page selection keeps the sentence across pages and drops publishing furniture", () => {
  const { selectedText } = require("../content/scripts/document-translation.js");
  const page = lines => ({ viewBox:[0, 0, 500, 800], chars:lines.flatMap(([text,y,fontSize]) =>
    [...text].map((c,i) => ({c, fontSize, rect:[i * 4,y,i * 4 + 4,y + fontSize], lineBreakAfter:i === text.length - 1}))) });
  const first = page([["The intensity of the claim increases",224,12],["Corresponding author at: TBS",95,8],
    ["E-mail address: person@example.org",78,8],
    ["https://doi.org/10.1016/x",66,8],["Received 7 April 2020; Accepted 8 May 2021",47,8]]);
  const second = page([["F. Pecot and A. Merchant",746,8],["with more years of claimed longevity.",670,12]]);
  const rects = first.chars.filter(c=>c.lineBreakAfter).map(c=>[0,c.rect[1],c.rect[2],c.rect[3]]);
  const nextPageRects = second.chars.filter(c=>c.lineBreakAfter).map(c=>[0,c.rect[1],c.rect[2],c.rect[3]]);
  assert.equal(selectedText(first, second, {rects,nextPageRects}), "The intensity of the claim increases with more years of claimed longevity.");
  assert.equal(selectedText(first, second, {rects:[rects[1]]}), "");
});

test("summary tags keep a complete idea rather than truncating a lead-in", () => {
  const { summaryTag } = require("../content/scripts/reader-enhancements.js");
  assert.equal(summaryTag("感知信息量采用四条目七点量表测量。"), "感知信息量");
  assert.equal(summaryTag("消费者的偏好随购买场景发生了改变。"), "消费者偏好");
  assert.equal(summaryTag("跨平台在线商品展示方式改变购买时机。"), "跨平台在线商品展示方式改变购买时机");
  assert.equal(summaryTag("大多数现有研究从西方品牌名称的角度探讨了品牌名称的翻译问题，这些品牌名称被翻译成外语，以不同的翻译方法在中国等新兴国家市场进行营销。只有少数研究对不同翻译变体的相对有效性进行了实证研究。"),
    "西方品牌名称在新兴市场的翻译与营销");
  assert.equal(summaryTag("…？"), "");
});

test("reference search keeps DOI identity and extracts a bibliographic title as a query", () => {
  const { referenceQuery } = require("../content/scripts/reference-pane.js");
  assert.deepEqual(referenceQuery("Paper. https://doi.org/10.1016/J.JML.2007.12.005."), { doi:"10.1016/j.jml.2007.12.005", query:"" });
  assert.deepEqual(referenceQuery("  The role of perceived enjoyment  "), { doi:"", query:"The role of perceived enjoyment" });
  assert.deepEqual(referenceQuery("https://arxiv.org/abs/1706.03762"), { arxiv:"1706.03762", doi:"", query:"" });
});

test("Word drag only triggers on released drops inside the document canvas", () => {
  const { shouldCiteWordDrop } = require("../content/scripts/word-drop.js");
  const classes = ["_WwG", "_WwB", "OpusApp"];
  assert.equal(shouldCiteWordDrop({ cancelled:false, pressed:false, classes }), true);
  assert.equal(shouldCiteWordDrop({ cancelled:true, pressed:false, classes }), false);
  assert.equal(shouldCiteWordDrop({ cancelled:false, pressed:true, classes }), false);
  assert.equal(shouldCiteWordDrop({ cancelled:false, pressed:false, classes:["OpusApp"] }), false);
});

test("Zotero 10 Word requests carry the template protocol and preselect citation items", async () => {
  const { ResearchTools } = require("../content/scripts/research-tools.js");
  const calls = [];
  const dialog = async (_url, _options, io) => {
    calls.push(io.citation.citationItems.map(item => item.id));
  };
  const integration = {
    displayDialog:dialog,
    async execCommand(...args) {
      calls.push(args);
      await this.displayDialog("chrome://zotero/content/integration/citationDialog.xhtml", "", { citation:{ citationItems:[{id:12}] } });
    },
  };
  global.Zotero = { isWin:true, Integration:integration };
  try {
    const app = { parentItems:items => items.filter(item => item.id) };
    await ResearchTools.prototype.citeInWord.call({ app }, [{id:12}, {id:13}]);
    assert.deepEqual(calls, [["WinWord", "addEditCitation", "Zone:ActiveWordDocument", 1], [12,13]]);
    assert.equal(integration.displayDialog, dialog);
  } finally { delete global.Zotero; }
});

test("Word row drag automatically commits selected items without opening the citation dialog", async () => {
  const wordDrop = require("../content/scripts/word-drop.js");
  const { ResearchTools } = require("../content/scripts/research-tools.js");
  const data = new Map([["zotero/item","12,13"], ["text/plain","Bibliography"], ["text/html","<div>Bibliography</div>"]]);
  const transfer = {
    types:[...data.keys()], getData:type => data.get(type), clearData:type => data.delete(type),
  };
  const items = [12,13].map(id => ({ id, isRegularItem:() => true }));
  const format = { mode:"bibliography", id:"apa" };
  const quickCopy = {
    getFormatFromURL:() => "configured style", unserializeSetting:() => format,
  };
  const listeners = new Map();
  const win = {
    addEventListener:(type, handler) => listeners.set(type, handler),
    removeEventListener:(type, handler) => { assert.equal(listeners.get(type), handler); listeners.delete(type); },
  };
  let accepted = false;
  const calls = [];
  const integration = {
    displayDialog() { assert.fail("Drag should not open the citation dialog"); },
    async execCommand(...args) {
      calls.push(args);
      const io = {
        citation:{ citationItems:[] },
        accept() { calls.push(this.citation.citationItems.map(item => item.id)); },
      };
      this.displayDialog("chrome://zotero/content/integration/citationDialog.xhtml", "", io);
    },
  };
  global.ZoneWordDrop = wordDrop;
  global.Zotero = {
    isWin:true, Integration:integration, Items:{ get:ids => { assert.deepEqual(ids, [12,13]); return items; } },
    QuickCopy:quickCopy, logError(error) { throw error; },
  };
  const tools = Object.create(ResearchTools.prototype);
  tools.windowHandlers = new Map();
  tools.app = { alive:true, settings:new Map(), parentItems:items => items, alert:assert.fail };
  tools.wordDrop = { hasWordWindow:() => true, canCite:() => accepted };
  try {
    tools.attachWindow(win);
    listeners.get("dragstart")({ dataTransfer:transfer, shiftKey:true });
    assert.equal(data.get("text/plain"), "Bibliography");
    listeners.get("dragend")({ dataTransfer:transfer });
    assert.equal(calls.length, 0);
    listeners.get("dragstart")({ dataTransfer:transfer });
    assert.equal(data.get("zotero/item"), "12,13");
    assert.equal(data.has("text/plain"), false);
    assert.equal(data.has("text/html"), false);
    accepted = true;
    listeners.get("dragend")({ dataTransfer:transfer });
    listeners.get("dragend")({ dataTransfer:transfer });
    assert.deepEqual(calls, [["WinWord", "addCitation", "Zone:ActiveWordDocument", 1], [12,13]]);
    await Promise.resolve();
    tools.detachWindow(win);
    assert.equal(listeners.size, 0);
  } finally {
    delete global.Zotero;
    delete global.ZoneWordDrop;
  }
});
