const test = require("node:test");
const assert = require("node:assert/strict");
const { LibraryViews, annotationMatches, boardGroups, buildGraph, zoomGraph } = require("../content/scripts/library-views.js");

test("a graph download with a verified URL also records reciprocal Zotero relations", async () => {
  const relations = [];
  const source = { id:10, libraryID:1, addRelatedItem(item) { relations.push([this.id, item.id]); return true; }, async save() {} };
  const paper = { id:11, libraryID:1, isRegularItem:() => true, addRelatedItem:source.addRelatedItem, save:source.save };
  global.ZoneCore = require("../content/scripts/core.js");
  global.Zotero = {
    Items:{ get:() => paper },
    Libraries:{ get:() => ({ editable:true }), userLibraryID:1 },
    Search:class { addCondition() {} async search() { return [paper.id]; } },
    DB:{ executeTransaction:async action => action() },
  };
  try {
    const app = { queue:{ running:false }, async fetch(items) {
      assert.deepEqual(relations, [[10,11],[11,10]]);
      assert.deepEqual(items, [paper]);
      return [{ status:"downloaded" }];
    } };
    const controller = { app, downloads:new Map(), citations:{ key:row => row.url } };
    const state = { win:{ ZoteroPane:{} }, online:{ imported:new Map() } };
    const row = { title:"Verified record", url:"https://openalex.org/W123" };
    const result = await LibraryViews.prototype.downloadPaper.call(controller, state, row, source);
    assert.equal(result[0].status, "downloaded");
    assert.equal(state.online.imported.get(row.url), paper);
  } finally {
    delete global.Zotero;
    delete global.ZoneCore;
  }
});

test("annotation filtering searches the quote, comment, source title and tags while normalizing legacy stars", () => {
  const row = { title:"Brand attitude", text:"A sample quote", comment:"样本测试", tags:["*研究对象"], color:"#2ea8e5" };
  assert.equal(annotationMatches(row, "quote 研究对象", "#2ea8e5", "研究对象"), true);
  assert.equal(annotationMatches(row, "态度", "", ""), false);
  assert.equal(annotationMatches(row, "样本", "#ffd400", ""), false);
  assert.equal(annotationMatches(row, "attitude", "", ""), true);
});

test("board grouping preserves cards and distinguishes unmarked reading status", () => {
  const rows = [{ id:1, tags:["/unread"], year:"2020" }, { id:2, tags:["读过"], year:"2020" }, { id:3, tags:[], year:"" }];
  assert.deepEqual([...boardGroups(rows, "status")].map(([label, group]) => [label, group.map(x => x.id)]),
    [["待读", [1]], ["已读", [2]], ["未标记", [3]]]);
  assert.deepEqual([...boardGroups(rows, "year")].map(([label, group]) => [label, group.length]), [["2020",2],["年份未知",1]]);
});

test("graph deduplicates reciprocal Zotero relations, separates shared authors and ignores off-scope edges", () => {
  const records = [
    { id:"1:A", label:"A", related:["1:B","2:C"], authors:["Alice Zheng","Dan"] },
    { id:"1:B", label:"B", related:["1:A"], authors:["Alice Zheng","Erin"] },
    { id:"1:C", label:"C", related:[], authors:["Chuck"] },
  ];
  const graph = buildGraph(records, true);
  assert.equal(graph.nodes.filter(x => x.type === "article").length, 3);
  assert.equal(graph.nodes.find(x => x.type === "author").label, "Alice Zheng");
  assert.equal(graph.edges.filter(x => x.type === "related").length, 1);
  assert.equal(graph.edges.filter(x => x.type === "author").length, 2);
  assert.equal(buildGraph(records, false).nodes.length, 3);
});

test("graph zoom preserves the point under the cursor and clamps the viewport", () => {
  const camera = { x:18, y:-12, scale:1 };
  const anchor = { x:143, y:97 };
  const next = zoomGraph(camera, 2, anchor);
  assert.equal(next.scale, 2);
  assert.equal((anchor.x - camera.x) / camera.scale, (anchor.x - next.x) / next.scale);
  assert.equal((anchor.y - camera.y) / camera.scale, (anchor.y - next.y) / next.scale);
  assert.equal(zoomGraph(next, 99, anchor).scale, 4);
  assert.equal(zoomGraph(next, .1, anchor).scale, .45);
});
