(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./core.js"));
  else root.ZoneHandoff = factory(root.ZoneCore);
})(globalThis, function (C) {
  "use strict";
  const origin = "https://www.ablesci.com";
  const createURL = origin + "/assist/create";

  function requestData(meta) {
    const doi = C.itemDOI(meta);
    const title = String(meta.title || "").trim();
    if (!doi && !title) throw new C.FetchError("missing_metadata", "请先给文献补充 DOI 或标题。");
    return { text:doi || title, label:doi ? "DOI" : "标题", createURL };
  }

  return { requestData, createURL };
});
