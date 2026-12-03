# Zone

Zone 是一款面向 Zotero 10 的插件，支持 PDF 获取、ResearchGate 搜索、科研通 DOI 求助预填、期刊标签与被引数。

## 安装

1. 从本仓库的 Releases 页面下载最新 `.xpi` 文件。
2. 在 Zotero 中打开“工具 → 插件”。
3. 选择“Install Plugin From File…”并安装下载的 `.xpi`。

## 兼容性

- Zotero 10.0（含 Beta）至 10.0.*

## 文献指标

1. 在 Zotero 设置的「Zone → 通用偏好」中填写 EasyScholar 密钥并保存。
2. 在文库中选择一篇或多篇文献，右键点击「Zone · 更新期刊标签与被引数」。
3. 如果列未出现在文献列表里，右键表头并勾选「期刊标签」和「被引数（Crossref）」。

期刊标签按期刊名向 EasyScholar 查询，例如 IF、SSCI、AJG、FMS、FT50、UTD24。被引数按 DOI 向 Crossref 查询，无需密钥，可以按列排序。不同数据库的收录范围不同，被引数可能与其他平台有差别。没有匹配结果时列内留空，服务明确返回的 0 会显示为 0。指标结果保存在 Zotero 的本机配置目录，不修改文献的标签或 Extra 字段。

## 版本与许可证

- 1.3.4 恢复 Zotero 10 Beta 安装时必填的更新地址声明。通过 XPI 手动安装。
- 1.3.3 新增期刊标签和被引数。
- [MIT 许可证](LICENSE)
