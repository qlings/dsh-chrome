## 装什么

| 文件 | 给谁 | 怎么用 |
|---|---|---|
| `dsh-chrome-extension-1.30.0.zip` | Chrome | 解压到固定目录 → `chrome://extensions` → 开发者模式 → 加载已解压的扩展程序 → 选 `dsh-chrome-extension/` |
| `dsh-chrome-1.30.0.tgz` | DSH | 解压到 `~/.dsh/profiles/desktop/node_modules/dsh-chrome`，再在 `cordis.patch.yml` 里插入 bundle |
| `SHA256SUMS.txt` | 校验 | `Get-FileHash .\dsh-chrome-extension-1.30.0.zip -Algorithm SHA256` 对一下 |

完整步骤（含权限、升级、排查）：[INSTALL.md](https://github.com/qlings/dsh-chrome/blob/main/INSTALL.md)。

## 这一版是什么

`1.30.0` 来自一次「MOM 低代码页面收尾」：改单选、调弹窗排版、查默认页签、核对三 sheet 数据。页面本身好改，工具链在几个小地方反复卡：

- **图标按钮 text 定位**：`click text:"搜索"` 以前点不到——按钮 innerText 为空，可读名在 `title` / `data-tooltip` / `aria-label` / `svg <title>`。现在 text 匹配把这几个都算进去。
- **`selectRow`**：按 `rowText` 找表格行，自动点行内 radio/checkbox 并校验；不用再手动点 `input[type=radio]`（outline 还会跳过 opacity:0 的框）。
- **截图缩放**：80% 时 `unit:"css"` 仍可能把 1440 内容补到 1800 画布。`unit:"auto"` / `"zoom100"` 改为**临时切 100% → 截图 → 恢复原缩放**，回执注明已恢复。
- **`reload bypassCache`**：设计器预览读旧规则时，一条命令硬刷新。
- **`fetch bi:true`**：MOM BI 查询预设，自动 `POST /api/v1/bi/querydata`、`{query,paramter:""}`、取 `m5_token`，不用再手拼 body 和鉴权头。
- **片段**：`mom-lowcode-page` 新增 `__lc.fc()`（看 form-create 字段/formData）；新增 `mom-db.js`（`__db.query/count/distinct/one`，带 RESET/42P01/42703 提示）。
- **技能**：低代码经验写进 `mom-lowcode-page-preview`；新增数据库 skill `mom-database-ops`；插件开发/发版合并为 `dsh-chrome-optimize`（Git、版本同步、重载扩展、推 GitHub、发版）。

1.29.0 的 `option.style` 设计器污染修正、`codeFromFile`/`bodyFromFile`、1.28.0 的看门狗/`rescue`、1.27.0 的截图尺寸自证都包含在内。

## 升级注意

- **扩展与 lib 都改了**（`extension/page.js`、`lib/actions.js`、`lib/extra.js`、`lib/index.js`）：
  1. 在 `chrome://extensions` 点重载（或 popup 的「重载」）→ 目标页 F5；
  2. **重启 DSH**，`selectRow` / `screenshot unit:"auto"` / `fetch bi:true` 等新动作/参数才会出现在工具里。
- 判据：`status` 显示扩展 `v1.30.0`、页面脚本 `1.30.0`；`diag` 的 `cs.pageVersion` 也是 `1.30.0`。
- 片段：`snippets/` 已随包更新；Junction 安装时把 `mom-db.js`、`mom-lowcode-page.js` 同步到 `~/.dsh/chrome/snippets/`。
- `unit:"auto"` 会短暂改页面缩放，截完自动恢复；如果恢复失败，回执会明确提示。

## 已知限制

- 扩展只在**和 DSH 同一台机器**上有用，只连 `127.0.0.1`，不联外网。
- Chrome 只支持「加载已解压的扩展程序」，不支持双击 `crx`（原因见 INSTALL.md 附录）。
- 首次使用必须在扩展详情里把「网站访问权限」改成「在所有网站上」，否则不注入脚本。
- `selectRow`、`fetch bi:true`、`screenshot unit:"zoom100"` 是宿主侧改动，**DSH 重启前不生效**；`click` 的 title/svg 匹配是扩展侧，重载扩展后即生效。
- 低代码的阶段状态标识仍不建议用 `displayCondition`（判空不可靠），状态展示优先用表格条件颜色。

MIT License © 2026 QLing
