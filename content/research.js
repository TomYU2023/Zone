"use strict";
window.addEventListener("DOMContentLoaded", () => {
  const { tools, type, item, initial } = window.arguments[0];
  const word = type === "word";
  const title = document.getElementById("zone-research-title");
  const status = document.getElementById("zone-research-status");
  const filter = document.getElementById("zone-research-filter");
  const reload = document.getElementById("zone-research-reload");
  const list = document.getElementById("zone-research-list");
  title.textContent = document.title = word ? "Zone · Word 已引文献" : type === "search" ? "Zone · Reference 检索" : "Zone · 参考文献";
  if (!word) {
    document.getElementById("zone-research-word-actions").hidden = true;
    status.textContent = item.getDisplayTitle();
    tools.app.referencePane.mount(list, item, { initial, auto:type === "references", mode:type === "search" ? "web" : "references" });
    return;
  }
  const sessions = document.getElementById("zone-word-session");
  const save = document.getElementById("zone-word-save");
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
      const available = tools.wordSessions();
      const previous = sessions.value || initial;
      sessions.replaceChildren();
      for (const record of available) {
        const option = document.createElement("option");
        option.value = record.key;
        option.textContent = record.label;
        sessions.appendChild(option);
      }
      const record = available.find(record => record.key === previous)
        || available.find(record => record.active) || available[0];
      if (record) sessions.value = record.key;
      rows = tools.wordItems(record?.session).map(item => ({
        id:item.id, text:item.getDisplayTitle(),
        citation:(record?.session?.citationsByItemID?.[item.id] || [])
          .map(entry => entry?.properties?.plainCitation).filter(Boolean).filter((entry, index, array) => array.indexOf(entry) === index).join(" · "),
      }));
      save.disabled = !rows.length;
      status.textContent = record ? `${record.label} · ${rows.length} 篇`
        : "请先在 Word 的 Zotero 选项卡插入引用或点击刷新，再返回这里。";
    } catch (error) { rows = []; status.textContent = error.message; }
    finally { render(); reload.disabled = false; }
  }
  filter.addEventListener("input", render);
  sessions.addEventListener("change", load);
  save.addEventListener("click", async () => {
    const record = tools.wordSessions().find(entry => entry.key === sessions.value);
    if (!record) return;
    save.disabled = true;
    try {
      const collection = await tools.saveWordCollection(record);
      if (collection) status.textContent = "已保存分类 · " + collection.name;
    } catch (error) { status.textContent = error.message; }
    finally { save.disabled = false; }
  });
  reload.addEventListener("click", load);
  void load();
}, { once: true });
