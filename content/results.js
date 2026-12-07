"use strict";
window.addEventListener("DOMContentLoaded", () => {
  const app = window.arguments[0];
  window.zoneFilter = "all";
  window.zoneSearch = "";
  document.getElementById("zone-fetch-selected").addEventListener("click", () => app.fetchSelected().catch(error => app.alert(error.message)));
  const help = document.getElementById("zone-help-top");
  help.addEventListener("click", () => {
    try { app.openAbleSci(Number(help.dataset.itemId)); }
    catch (error) { app.alert(error.message); }
  });
  document.getElementById("zone-preferences").addEventListener("click", () => app.openPreferences());
  for (const button of document.querySelectorAll("[data-filter]")) {
    button.addEventListener("click", () => { window.zoneFilter = button.dataset.filter; app.renderResults(window); });
  }
  document.getElementById("zone-search").addEventListener("input", event => { window.zoneSearch = event.target.value; app.renderResults(window); });
  document.getElementById("zone-cancel").addEventListener("click", () => app.cancel());
  document.getElementById("zone-retry").addEventListener("click", () => app.retryFailed());
  document.getElementById("zone-diagnostics").addEventListener("click", () => {
    app.copyDiagnostics(); document.getElementById("zone-diagnostics-label").textContent = "已复制诊断信息";
  });
  app.renderResults(window);
}, { once: true });
