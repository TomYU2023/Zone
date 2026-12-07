const assert = require("node:assert/strict");
const { test } = require("node:test");
const manifest = require("../manifest.json");

test("the Zotero 10 and 11 manifest provides the required HTTPS update URL", () => {
  const zotero = manifest.applications.zotero;
  assert.match(zotero.update_url ?? "", /^https:\/\/.+/);
  assert.equal(zotero.strict_min_version, "9.999");
  assert.equal(zotero.strict_max_version, "11.*");
});
