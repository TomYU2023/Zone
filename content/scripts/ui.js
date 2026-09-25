(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ZoneUI = factory();
})(globalThis, function () {
  "use strict";
  function group(status) {
    if (status === "downloaded") return "downloaded";
    if (["exists", "missing_local"].includes(status)) return "skipped";
    if (["working", "queued"].includes(status)) return "pending";
    return "attention";
  }
  function snapshot(queue) {
    const results = queue.results || [];
    const completedIDs = new Set(results.map(x => x.itemID));
    const pending = [];
    if (queue.running) {
      for (const item of [queue.current, ...(queue.pending || [])]) {
        if (!item || completedIDs.has(item.id) || pending.some(x => x.itemID === item.id)) continue;
        pending.push({ itemID: item.id, title: item.getDisplayTitle?.() || "", status: item === queue.current ? "working" : "queued" });
      }
    }
    const rows = [...results, ...pending];
    const counts = { all: Math.max(queue.seen?.size || 0, rows.length), downloaded: 0, skipped: 0, attention: 0, pending: pending.length };
    for (const result of results) counts[group(result.status)]++;
    return { rows, counts, completed: results.length, percent: counts.all ? Math.round(results.length / counts.all * 100) : 0 };
  }
  function filter(rows, category = "all", query = "") {
    const text = query.trim().toLocaleLowerCase();
    return rows.filter(row => (category === "all" || group(row.status) === category)
      && (!text || (row.title || "").toLocaleLowerCase().includes(text)));
  }
  return { group, snapshot, filter };
});
