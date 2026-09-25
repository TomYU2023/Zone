const origin = "https://www.ablesci.com";

  function pageState(url) {
    try {
      const parsed = new URL(url);
      if (parsed.origin !== origin) return "other";
      if (/^\/assist\/create\/?$/.test(parsed.pathname)) return "form";
      if (/^\/site\/(?:login|email-login|signup)/.test(parsed.pathname)) return "login";
      if (["/", "/assist", "/assist/", "/assist/index"].includes(parsed.pathname)) return "home";
    } catch { /* A page is still loading. */ }
    return "other";
  }

  function fillAbleSci(doc, data) {
    if (pageState(doc.documentURI || doc.URL) !== "form") return { status: "wrong_page" };
    // These are the actual fields observed in the signed-in AbleSci request form.
    const query = doc.getElementById("onekey");
    const doi = doc.getElementById("Assist-doi");
    if (!query || !doi) return { status: "not_ready" };
    const current = String(doi.value || "").trim();
    const queryValue = String(query.value || "").trim();
    if ((current && current.toLowerCase() !== data.doi.toLowerCase())
        || (queryValue && queryValue.toLowerCase() !== data.doi.toLowerCase())) return { status: "occupied" };
    const filled = [];
    for (const [id, value] of [["onekey", data.doi], ["Assist-doi", data.doi],
      ["Assist-title", data.title], ["Assist-url", data.url]]) {
      const field = doc.getElementById(id);
      if (!field || !value || String(field.value || "").trim()) continue;
      field.value = value;
      field.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true }));
      field.dispatchEvent(new doc.defaultView.Event("change", { bubbles: true }));
      filled.push(id);
    }
    // Never click search/publish, submit the form, change points, or accept terms.
    return { status: "filled", fields: filled, doi: doi.value };
  }

export { pageState, fillAbleSci };
