"use strict";
window.addEventListener("load", () => {
  const { app, itemID, title, url } = window.arguments[0];
  const status = document.getElementById("zone-access-status");
  document.getElementById("zone-access-title").textContent = title;
  document.getElementById("zone-access-host").textContent = new URL(url).host;
  document.getElementById("zone-access-browser").loadURI(Services.io.newURI(url), {
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal()
  });
  const button = document.getElementById("zone-access-retry");
  window.zoneAccessReady = true;
  if (window.zoneAccessAutomaticBusy) {
    button.disabled = true;
    status.textContent = "正在自动读取页面并下载 PDF，无需点击继续按钮…";
  }
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      status.textContent = "正在等待当前网页加载、读取 PDF 链接并保存…";
      const result = (await app.retryAccess(itemID, url, document.getElementById("zone-access-browser")))[0];
      status.textContent = result ? app.statusLabel(result.status) : "任务未开始。";
    } catch (error) { status.textContent = error.message; }
    finally { if (!window.closed) button.disabled = false; }
  });
}, { once: true });
