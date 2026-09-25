import { pageState, fillAbleSci } from "chrome://zone/content/form-prefill.mjs";
import { captureBlobDownloads } from "chrome://zone/content/blob-download.mjs";

export function prepareRequestWindow(win, captureBlob) {
  // Size/popup features make Gecko try to create Firefox's browser.xhtml, which
  // Zotero doesn't ship. Keep the native open/opener semantics, but let our
  // visible in-window browser handle these pages. Retain privacy features.
  const nativeOpen = win.open;
  Cu.exportFunction(function (url, target, features) {
    if (captureBlob?.(url)) return null;
    const retained = String(features || "").split(/[\s,]+/)
      .filter(value => /^(?:noopener|noreferrer)(?:=|$)/i.test(value)).join(",");
    return nativeOpen.call(win, url, target, retained);
  }, win, { defineAs: "open" });
}

export function prefillDocument(doc, data) {
  const state = pageState(doc.documentURI);
  return state === "form" ? { state, ...fillAbleSci(doc, data) } : { state, status: "wrong_page" };
}

export class ZoneAbleSciChild extends JSWindowActorChild {
  handleEvent(event) {
    if (event.type === "DOMWindowCreated") {
      const capture = captureBlobDownloads(this.contentWindow, (name, data) => this.sendQuery(name, data));
      prepareRequestWindow(this.contentWindow, capture);
    }
  }
  receiveMessage({ name, data }) {
    if (name === "Zone:Prefill") return prefillDocument(this.document, data);
    return null;
  }
}
