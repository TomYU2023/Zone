"use strict";
var chromeHandle;
var app;
var appScope;

function install() {}
function uninstall() {}

async function startup({ id, version, rootURI }) {
  const aomStartup = Cc["@mozilla.org/addons/addon-manager-startup;1"].getService(Ci.amIAddonManagerStartup);
  chromeHandle = aomStartup.registerChrome(Services.io.newURI(rootURI + "manifest.json"), [["content", "zone", rootURI + "content/"]]);
  const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
  const cloneInto = (value, target) => Components.utils.cloneInto(value, target);
  appScope = { Zotero, Services, ChromeUtils, IOUtils, PathUtils, TextDecoder, DOMParser, URL, setTimeout, clearTimeout, cloneInto };
  try {
    for (const name of ["core", "settings", "engine", "handoff", "transport", "render", "ui", "bibliometrics",
      "research-tools", "metadata-tools", "workflow-tools", "zone"]) Services.scriptloader.loadSubScript(rootURI + "content/scripts/" + name + ".js", appScope);
    app = new appScope.ZoneApp({ id, version, rootURI });
    Zotero.zone = app;
    await app.startup();
  } catch (error) {
    Zotero.logError(error);
    if (app) await app.shutdown();
    delete Zotero.zone; app = null; appScope = null;
    chromeHandle?.destruct(); chromeHandle = null;
    throw error;
  }
}

function onMainWindowLoad({ window }) { app?.workflow?.renderFavorites(window); }
function onMainWindowUnload({ window }) { app?.workflow?.closeWindow(window); }

async function shutdown(_data, reason) {
  if (reason === APP_SHUTDOWN) { app?.cancel(); app?.metricsController?.abort(); return; }
  if (app) await app.shutdown();
  if (Zotero.zone === app) delete Zotero.zone;
  app = null; appScope = null;
  chromeHandle?.destruct(); chromeHandle = null;
}
