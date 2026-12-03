"use strict";
window.addEventListener("DOMContentLoaded", async () => {
  const { tools, mode, items } = window.arguments[0];
  const title = document.getElementById("zone-meta-heading");
  const status = document.getElementById("zone-meta-status");
  const apply = document.getElementById("zone-meta-apply");
  const list = document.getElementById("zone-meta-list");
  const chosen = new Map();
  document.getElementById("zone-meta-close").addEventListener("click", () => window.close());
  title.textContent = document.title = ({
    discover:"查找并补全 DOI", repair:"修复文献格式", update:"更新原始元数据", title:"编辑标题富文本", short:"获取短 DOI",
  })[mode];

  function make(parent, tag, text = "") {
    const node = document.createElement(tag);
    node.textContent = text;
    parent.appendChild(node);
    return node;
  }
  function render(plan) {
    const row = make(list, "article");
    const name = make(row, "strong", plan.title);
    const editable = plan.changes.length || plan.creators?.length || plan.newType;
    if (editable) {
      const check = document.createElement("input");
      check.type = "checkbox";
      check.checked = !plan.newType;
      check.setAttribute("aria-label", "应用到 " + plan.title);
      row.insertBefore(check, name);
      if (check.checked) chosen.set(plan.id, plan);
      check.addEventListener("change", () => {
        if (check.checked) chosen.set(plan.id, plan);
        else chosen.delete(plan.id);
        apply.disabled = chosen.size === 0;
      });
      const changes = make(row, "ul");
      for (const field of plan.changes) {
        make(changes, "li", field.label + "：" + (field.before || "（空）") + " → " + (field.after || "（清空）"));
      }
      if (plan.newType) make(changes, "li", "条目类型：" + plan.type + " → " + plan.newType + "（请核对后勾选）");
      if (plan.creators?.length) make(changes, "li", "作者：" + names(plan.beforeCreators) + " → " + names(plan.creators));
    } else if (!plan.warnings.length) make(row, "p", "未发现需要修改的字段。");
    for (const warning of plan.warnings) make(row, "p", warning).className = "status";
  }
  const names = creators => (creators || []).map(author => [author.firstName, author.lastName].filter(Boolean).join(" ")).join("；") || "（空）";

  if (mode === "title") {
    const item = items[0];
    const original = tools.read(item).title;
    const textarea = make(list, "textarea");
    textarea.value = original;
    textarea.setAttribute("aria-label", "标题");
    for (const [label, start, end] of [["粗体","<b>","</b>"], ["斜体","<i>","</i>"],
      ["上标","<sup>","</sup>"], ["下标","<sub>","</sub>"], ["保留大小写",'<span class="nocase">',"</span>"]]) {
      const button = make(list, "button", label);
      button.addEventListener("click", () => {
        const from = textarea.selectionStart, to = textarea.selectionEnd;
        if (from === to) return;
        textarea.setRangeText(start + textarea.value.slice(from, to) + end, from, to, "select");
        textarea.focus();
      });
    }
    status.textContent = "在下方选中标题的一部分，再点击格式按钮。";
    apply.textContent = "保存标题";
    apply.disabled = false;
    apply.addEventListener("click", async () => {
      apply.disabled = true;
      if (!textarea.value.trim()) { status.textContent = "标题不能为空。"; apply.disabled = false; return; }
      const result = await tools.apply([{ id:item.id, type:Zotero.ItemTypes.getName(item.itemTypeID),
        title:item.getDisplayTitle(), changes:[{ key:"title", before:original, after:textarea.value.trim() }] }]);
      status.textContent = result.saved ? "已保存标题。" : result.skipped.join("；");
    });
    return;
  }

  apply.addEventListener("click", async () => {
    apply.disabled = true;
    for (const input of list.querySelectorAll("input")) input.disabled = true;
    const result = await tools.apply([...chosen.values()]);
    status.textContent = `已保存 ${result.saved} 个条目。` + (result.skipped.length
      ? "未保存（条目已变动、不可写或保存失败）：" + result.skipped.join("；") : "");
  });
  const opts = tools.options();
  for (const [i, item] of items.entries()) {
    status.textContent = `正在检查 ${i + 1} / ${items.length}…`;
    if (window.closed) return;
    const plan = await tools.planItem(item, mode, opts).catch(error => ({
      id:item.id, title:item.getDisplayTitle(), changes:[], warnings:[String(error.message)],
    }));
    if (!window.closed) render(plan);
  }
  apply.disabled = chosen.size === 0;
  status.textContent = `已检查 ${items.length} 个条目。` + (chosen.size ? "核对差异后，再应用勾选的修改。" : "暂无预选的可应用修改。");
}, { once:true });
