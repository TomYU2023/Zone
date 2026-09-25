/* Visible content pages for the request window. The Zotero shim creates hidden
 * browsers and intentionally does not implement interactive popup navigation. */
"use strict";
var ZoneRequestNavigation = class {
  constructor(root, onChange) {
    this.root = root;
    this.pages = [root];
    this.onChange = onChange;
    this.watch(root);
    const navigation = this;
    window.browserDOMWindow = new class extends nsBrowserAccess {
      _openURIInNewTab(uri, referrerInfo, isExternal, openWindowInfo, triggeringPrincipal, csp, skipLoad) {
        return navigation.open({ uri, referrerInfo, isExternal, openWindowInfo, triggeringPrincipal, csp, skipLoad });
      }
      get tabCount() { return navigation.pages.length; }
    }();
  }

  get current() { return this.pages[this.pages.length - 1]; }
  get canGoBack() { return this.pages.length > 1 || this.current.canGoBack; }

  watch(browser) {
    browser.addEventListener("DOMWindowClose", event => {
      event.preventDefault();
      if (browser !== this.root) this.close(browser);
    });
  }

  open({ uri, referrerInfo, isExternal, openWindowInfo, triggeringPrincipal, csp, skipLoad }) {
    const browser = document.createXULElement("browser");
    for (const [key, value] of Object.entries({ type: "content", flex: "1", maychangeremoteness: "true",
      disableglobalhistory: "true", messagemanagergroup: "zone-ablesci", nodefaultsrc: "true" })) {
      browser.setAttribute(key, value);
    }
    // Gecko must receive the opener and its remoteness BEFORE insertion. It
    // performs the navigation itself for createContentWindowInFrame (skipLoad).
    browser.openWindowInfo = openWindowInfo || null;
    browser.setAttribute("remote", String(skipLoad ? !!openWindowInfo?.isRemote : true));
    const previous = this.current;
    const contextID = previous.getAttribute("usercontextid");
    if (contextID) browser.setAttribute("usercontextid", contextID);
    this.watch(browser);
    this.root.parentElement.appendChild(browser);
    this.pages.push(browser);
    previous.hidden = true;
    previous.removeAttribute("primary");
    browser.setAttribute("primary", "true");
    if (!skipLoad && uri) {
      // Preserve the site's principal, referrer and CSP; don't elevate page links
      // to the system principal used for the explicit toolbar navigation.
      browser.loadURI(uri, { triggeringPrincipal, referrerInfo, csp,
        flags: isExternal ? Ci.nsIWebNavigation.LOAD_FLAGS_FROM_EXTERNAL : 0 });
    }
    this.onChange();
    return browser;
  }

  close(browser) {
    const index = this.pages.indexOf(browser);
    if (index < 1) return;
    this.pages.splice(index, 1);
    browser.remove();
    this.current.hidden = false;
    this.current.setAttribute("primary", "true");
    this.current.focus();
    this.onChange();
  }

  back() {
    if (this.current.canGoBack) this.current.goBack();
    else if (this.current !== this.root) this.close(this.current);
    this.onChange();
  }

  returnToRoot() {
    for (const browser of this.pages.splice(1)) browser.remove();
    this.root.hidden = false;
    this.root.setAttribute("primary", "true");
    this.onChange();
    return this.root;
  }
};
