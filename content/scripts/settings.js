(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./core.js"));
  else root.ZoneSettings = factory(root.ZoneCore);
})(globalThis, function (C) {
  "use strict";
  const prefix = "extensions.zotero.zone.";
  const globalKey = "extensions.zotero.findPDFs.resolvers";
  const legacyKey = "extensions.zotero.zoneresolvers";
  // Exact ordered preset shipped in the user's original 1.0.1 XPI.
  const originalMirrors = ["www.wellesu.com", "www.tesble.com", "sci-hub.se", "sci-hub.st", "sci-hub.ru",
    "sci-hub.wf", "sci-hub.ee", "sci-hub.ren", "sci-hub.box", "sci-hub.red"].map(host => `https://${host}/{doi}`);
  const defaults = { autoDownload: true, builtin: true, scihub: true, researchgate: true, timeout: 20,
    mirrors: ["https://www.sci-hub.ru/{doi}", "https://www.sci-hub.st/{doi}"] };
  const equal = (a, b) => ["name", "url", "method", "mode", "selector", "attribute", "automatic", "index"].every(key => a[key] === b[key])
    && JSON.stringify(a.mappings || {}) === JSON.stringify(b.mappings || {});
  class Settings {
    constructor(prefs, warn = () => {}) { this.prefs = prefs; this.warn = warn; }
    get(key) { return this.prefs.get(prefix + key, true); }
    set(key, value) { this.prefs.set(prefix + key, value, true); }
    migrate() {
      if (this.get("schemaVersion") === 2) { this.migrateDefaultMirrors(); return; }
      let legacy = [];
      try {
        const raw = this.prefs.get(legacyKey, true);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (!Array.isArray(parsed)) throw new Error("旧镜像配置不是数组");
          legacy = parsed.filter(x => x && x.name === "Sci-Hub" && typeof x.url === "string");
          this.set("legacyResolversBackup", raw);
        }
      } catch (error) { this.warn(error.message); }
      if (legacy.length) {
        try { this.set("mirrors", JSON.stringify(C.parseMirrors(legacy.map(x => x.url).join("\n")))); }
        catch (error) { this.warn(error.message); }
        this.set("autoDownload", legacy.some(x => x.automatic === true));
        // The previous version records its installed resolvers in its own preference.
        // Back up the entire global value before removing only identical recorded entries.
        const raw = this.prefs.get(globalKey, true);
        try {
          if (raw) {
            const parsed = JSON.parse(raw);
            const list = Array.isArray(parsed) ? parsed : [parsed];
            const remaining = list.filter(x => !x || !legacy.some(old => equal(x, old)));
            if (remaining.length !== list.length) {
              this.set("globalResolversBackup", raw);
              this.prefs.set(globalKey, JSON.stringify(remaining), true);
            }
          }
        } catch (error) { this.warn("旧版全局配置无法解析，已保留原值：" + error.message); }
      }
      for (const [key, value] of Object.entries(defaults)) {
        if (this.get(key) === undefined) this.set(key, Array.isArray(value) ? JSON.stringify(value) : value);
      }
      this.set("schemaVersion", 2);
      this.migrateDefaultMirrors();
    }
    migrateDefaultMirrors() {
      const version = Number(this.get("mirrorDefaultsVersion")) || 0;
      if (version >= 2) return;
      const raw = this.get("mirrors");
      try {
        const parsed = JSON.parse(raw || "[]");
        if (!Array.isArray(parsed)) throw new Error("镜像配置不是数组");
        const mirrors = C.parseMirrors(parsed.join("\n"));
        // Respect manual edits made after the single-default migration in 1.2.2.
        if (version < 1 && mirrors.length === 1 && mirrors[0] === "https://sci-hub.se/{doi}") {
          this.set("mirrorsBeforeDefaultsUpdate", raw);
          this.set("mirrors", JSON.stringify(defaults.mirrors));
        } else if (JSON.stringify(mirrors) === JSON.stringify(originalMirrors)) {
          // 1.2.2 incorrectly treated the original ten-address preset as custom.
          this.set("mirrorsBeforeDefaultsUpdateV2", raw);
          this.set("mirrors", JSON.stringify(defaults.mirrors));
        }
      } catch (error) { this.warn("镜像默认值更新未改动原配置：" + error.message); }
      // A later manual change must not be overwritten on the next startup.
      this.set("mirrorDefaultsVersion", 2);
    }
    read() {
      let mirrors;
      try {
        const parsed = JSON.parse(this.get("mirrors") || "[]");
        if (!Array.isArray(parsed)) throw new Error("镜像配置不是数组");
        mirrors = C.parseMirrors(parsed.join("\n"));
      } catch (error) { throw new C.FetchError("config", "请在 Zone 设置中修正镜像地址：" + error.message); }
      return { autoDownload: this.get("autoDownload") === true, builtin: this.get("builtin") === true,
        scihub: this.get("scihub") === true, researchgate: this.get("researchgate") === true,
        timeout: Math.min(120, Math.max(5, Number(this.get("timeout")) || 20)), mirrors };
    }
    save(values) {
      const mirrors = C.parseMirrors(values.mirrors);
      if (values.scihub && !mirrors.length) throw new C.FetchError("config", "启用 Sci-Hub 时请填写至少一个镜像地址。");
      const timeout = Number(values.timeout);
      if (!Number.isInteger(timeout) || timeout < 5 || timeout > 120) throw new C.FetchError("config", "超时需为 5–120 秒的整数。");
      if (!values.builtin && !values.scihub && !values.researchgate) throw new C.FetchError("config", "请至少启用一个全文来源。");
      for (const key of ["autoDownload", "builtin", "scihub", "researchgate"]) this.set(key, values[key] === true);
      this.set("timeout", timeout); this.set("mirrors", JSON.stringify(mirrors));
      return this.read();
    }
  }
  return { Settings, defaults };
});
