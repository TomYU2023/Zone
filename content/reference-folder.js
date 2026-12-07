"use strict";

window.addEventListener("DOMContentLoaded", () => {
  const { folders, selected, save, hint = "" } = window.arguments[0];
  const form = document.getElementById("zone-folder-form");
  const filter = document.getElementById("zone-folder-filter");
  const list = document.getElementById("zone-folder-list");
  const button = document.getElementById("zone-folder-save");
  const status = document.getElementById("zone-folder-status");
  let choice = selected;
  let busy = false;
  const render = () => {
    const query = filter.value.normalize("NFKC").toLowerCase().trim();
    const rows = folders.filter(folder => folder.path.normalize("NFKC").toLowerCase().includes(query));
    const fragment = document.createDocumentFragment();
    for (const folder of rows) {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "collection";
      input.value = folder.id;
      input.checked = folder.id === choice;
      input.addEventListener("change", () => {
        choice = folder.id;
        button.disabled = false;
      });
      label.append(input, document.createTextNode(folder.path));
      fragment.append(label);
    }
    list.replaceChildren(fragment);
    button.disabled = !rows.some(folder => folder.id === choice);
    status.textContent = rows.length ? hint : folders.length ? "没有匹配的分类。" : "当前文库没有分类。";
  };
  filter.addEventListener("input", render);
  const cancel = document.getElementById("zone-folder-cancel");
  cancel.addEventListener("click", () => window.close());
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !busy) window.close();
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy || button.disabled) return;
    busy = button.disabled = cancel.disabled = true;
    filter.disabled = list.inert = true;
    status.textContent = "正在保存并关联…";
    try { await save(choice); window.close(); }
    catch (error) { status.textContent = error.message; }
    finally { busy = button.disabled = cancel.disabled = filter.disabled = list.inert = false; }
  });
  render();
  filter.focus();
});
