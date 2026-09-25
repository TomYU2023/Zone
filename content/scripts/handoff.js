(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./core.js"));
  else root.ZoneHandoff = factory(root.ZoneCore);
})(globalThis, function (C) {
  "use strict";
  const origin = "https://www.ablesci.com";
  const createURL = origin + "/assist/create";

  function requestData(meta) {
    const doi = C.itemDOI(meta);
    if (!doi) throw new C.FetchError("missing_metadata", "该条目没有 DOI，请先补充 DOI，再填写科研通求助。");
    return { doi, title: String(meta.title || "").trim(), url: "https://doi.org/" + encodeURI(doi).replace(/#/g, "%23"),
      createURL: createURL + "#zone-doi=" + encodeURIComponent(doi) };
  }

  return { requestData, createURL };
});
