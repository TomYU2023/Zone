"use strict";
window.addEventListener("DOMContentLoaded", () => {
  const { tools, type, item } = window.arguments[0];
  const word = type === "word";
  const title = document.getElementById("zone-research-title");
  const status = document.getElementById("zone-research-status");
  const filter = document.getElementById("zone-research-filter");
  const reload = document.getElementById("zone-research-reload");
  const list = document.getElementById("zone-research-list");
  title.textContent = document.title = word ? "Zone · Word 已引文献" : "Zone · 参考文献";
  let rows = [];
  function action(container, label, run) {
    const button = document.createElement("button");
    button.textContent = label;
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        const result = await run();
        if (result) button.textContent = result;
      } catch (error) { status.textContent = error.message; }
      finally { button.disabled = false; }
    });
    container.appendChild(button);
  }
  function render() {
    const query = filter.value.trim().toLowerCase();
    const fragment = document.createDocumentFragment();
    for (const row of rows) {
      if (query && ![row.text, row.doi, row.citation].some(value => value?.toLowerCase().includes(query))) continue;
      const article = document.createElement("article");
      const text = article.appendChild(document.createElement("p"));
      text.textContent = row.text;
      const details = article.appendChild(document.createElement("p"));
      details.textContent = row.citation || row.doi || "";
      const actions = article.appendChild(document.createElement("div"));
      actions.className = "row";
      action(actions, "复制", () => {
        Zotero.Utilities.Internal.copyTextToClipboard([row.text, row.doi, row.citation].filter(Boolean).join("\n"));
        return "已复制";
      });
      if (row.doi) {
        action(actions, "打开 DOI", () => { Zotero.launchURL("https://doi.org/" + encodeURIComponent(row.doi).replace("%2F", "/")); });
        action(actions, "导入并关联", async () => {
          await tools.importReference(row.doi, item);
          return "已关联";
        });
      }
      if (row.id) action(actions, "定位条目", async () => {
        const pane = Zotero.getActiveZoteroPane();
        await pane.selectItem(row.id);
        Zotero.getMainWindow().focus();
      });
      fragment.appendChild(article);
    }
    list.replaceChildren(fragment);
  }
  async function load() {
    reload.disabled = true;
    status.textContent = "正在读取…";
    try {
      if (word) {
        const session = tools.wordSession();
        rows = Object.keys(session?.citationsByItemID || {}).flatMap(id => {
          const item = /^\d+$/.test(id) ? Zotero.Items.get(Number(id)) : null;
          if (!item || item.deleted) return [];
          return [{ id: item.id, text: item.getDisplayTitle(), citation: tools.citationText.get(item.id) || "" }];
        });
        status.textContent = session ? `当前 Word 会话 · ${rows.length} 篇` : "请先在 Word 的 Zotero 选项卡插入引用或点击刷新，再返回这里。";
      } else {
        const references = await tools.references(item);
        rows = references.rows;
        status.textContent = rows.length ? `${item.getDisplayTitle()} · ${references.source} · ${rows.length} 条`
          : "Crossref 和本机 PDF 索引暂未提供可识别的参考文献。扫描版 PDF 需要先做 OCR。";
      }
    } catch (error) { rows = []; status.textContent = error.message; }
    finally { render(); reload.disabled = false; }
  }
  filter.addEventListener("input", render);
  reload.addEventListener("click", load);
  void load();
}, { once: true });
