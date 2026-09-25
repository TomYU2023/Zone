"use strict";
window.addEventListener("load", () => {
  const { app, data } = window.arguments[0];
  const root = document.getElementById("zone-request-browser");
  const status = document.getElementById("zone-request-status");
  const back = document.getElementById("zone-request-back");
  const seen = new Map();
  window.zoneSetBlobStatus = state => {
    window.zoneBlobStatus = state;
    status.textContent = state.message;
  };
  let timer, stopped = false, checking = false, sawLogin = false, returnedAfterLogin = false;
  const navigation = window.zoneRequestNavigation = new ZoneRequestNavigation(root, () => {
    back.disabled = !navigation.canGoBack;
    clearTimeout(timer);
    timer = setTimeout(check, 0);
  });
  document.getElementById("zone-request-title").textContent = data.title || "科研通文献求助";
  document.getElementById("zone-request-doi").textContent = "DOI：" + data.doi;
  const load = () => {
    try {
      window.zoneBlobStatus = null;
      const browser = navigation.returnToRoot();
      status.textContent = "正在打开求助填写页…";
      browser.loadURI(Services.io.newURI(data.createURL), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    } catch (error) { status.textContent = "页面未能打开：" + error.message; Zotero.logError(error); }
  };
  document.getElementById("zone-request-return").addEventListener("click", load);
  back.addEventListener("click", () => navigation.back());
  document.getElementById("zone-request-external").addEventListener("click", () => {
    const url = app.C.httpURL(navigation.current.currentURI?.spec);
    if (url) Zotero.launchURL(url);
  });
  const check = async () => {
    if (checking) return;
    clearTimeout(timer);
    if (stopped || window.closed) return;
    checking = true;
    try {
      const browser = navigation.current;
      back.disabled = !navigation.canGoBack;
      const current = browser.browsingContext?.currentWindowGlobal;
      const documentID = current?.innerWindowId;
      const state = app.H.pageState(browser.currentURI?.spec || "");
      if (state === "login") {
        sawLogin = true;
        status.textContent = "请先在此窗口登录科研通，登录后会继续填写 DOI。";
      } else if (state === "home" && sawLogin && !returnedAfterLogin) {
        returnedAfterLogin = true; load();
      } else if (state === "form" && current && !seen.has(documentID)) {
        const result = await current.getActor("ZoneAbleSci").sendQuery("Zone:Prefill", data);
        if (stopped || window.closed || navigation.current !== browser || browser.browsingContext?.currentWindowGlobal !== current) return;
        if (result.status === "filled") {
          status.textContent = "DOI 和条目信息已填入。核对网页内容后，由你点击“立即发布”。";
          seen.set(documentID, status.textContent);
          window.zonePrefillResult = result;
          return;
        }
        if (result.status === "occupied") {
          status.textContent = "页面中已有另一篇文献的信息，已保留。可点击“返回求助填写页”重新打开。";
          seen.set(documentID, status.textContent);
          return;
        }
      } else if (current && seen.has(documentID)) {
        status.textContent = seen.get(documentID);
      } else if (state === "other" && /^https?:/.test(browser.currentURI?.spec || "")) {
        status.textContent = "已打开网页。可返回上一页或回到求助填写页继续。";
      }
    } catch (error) {
      status.textContent = "页面仍在加载；可稍后点击“返回求助填写页”。";
      Zotero.debug("[Zone] AbleSci form check: " + error.message);
    } finally {
      checking = false;
      if (window.zoneBlobStatus && !window.closed) status.textContent = window.zoneBlobStatus.message;
      if (!stopped && !window.closed) timer = setTimeout(check, 800);
    }
  };
  window.addEventListener("unload", event => {
    if (event.target !== document) return;
    stopped = true; clearTimeout(timer);
  });
  load();
  timer = setTimeout(check, 800);
}, { once: true });
