## 装什么

| 文件 | 给谁 | 怎么用 |
|---|---|---|
| `dsh-chrome-extension-1.33.0.zip` | Chrome | 解压到固定目录 → `chrome://extensions` → 开发者模式 → 加载已解压的扩展程序 → 选 `dsh-chrome-extension/` |
| `dsh-chrome-1.33.0.tgz` | DSH | 解压到 `~/.dsh/profiles/desktop/node_modules/dsh-chrome`，再在 `cordis.patch.yml` 里插入 bundle |
| `SHA256SUMS.txt` | 校验 | `Get-FileHash .\dsh-chrome-extension-1.33.0.zip -Algorithm SHA256` 对一下 |

完整步骤（含权限、升级、排查）：[INSTALL.md](https://github.com/qlings/dsh-chrome/blob/main/INSTALL.md)。

## 这一版是什么

`1.33.0` 来自一次「LIMS 检验项分值」低代码任务：要导出 206 个低代码页面规则、做「主表→子表」联动页，并验证页面导出。工具链在三处卡住，这次一起修掉：

- **`eval` 大结果落盘不再假装“全量”**：单条结果上限 2MB。以前超出后按字段深度裁剪，文件只存下裁剪版，回执却写「已落盘（…字，全量）」——本次 14,385,235 字只存下 2,823,920 字，深层 `_visualConfig`/`importRules` 变成“（嵌套过深）”，只能逐页重取。现在落成 `xxx.partial.json`，回执写「裁剪版，非全量 + 原始字数」，并提示分批 / `__dshChunks` 取全量。
- **`downloads` 能看到 JS 触发的下载**：页面“导出”后文件已在 Downloads，旧版仍报 0 条——下载事件只在 CDP attach 之后才开。现在扩展新增 `downloads` 权限，`downloads` 优先 `chrome.downloads.search`（能查动作之前已完成的下载，全浏览器历史），没有才回 CDP 缓冲，回执标来源。
- **截图/`diag` 的页面缩放读数可信**：以前用 `outerWidth/innerWidth` 比值，设计器预览页在 `zoom` 后会被读成“页面缩放 11%”并误发“重复拼接”警告（实际 100%）。现在以 `chrome.tabs.getZoom` 为准，异常比值（<0.2 或 >5）不采用。
- **片段 `mom-lowcode-page` 新增低代码常用操作**：`__lc.field()`（字段定义）、`__lc.createModel()`（add → addList → createmodel 建模型/生成表）、`__lc.masterDetail()`（主表行点击 → 子表字段映射）、`__lc.importButton()`（表格导入按钮配置）。

1.32.0 的「失败回执点名执行标签 / fetch 四类排查 / sourceSearch 计数」、1.31.0 的截图重复内容警告、1.30.0 的 `option.style` 污染修正 / `codeFromFile` / `bodyFromFile` 都包含在内。

## 升级注意

- **扩展与 lib 都改了**：`extension/manifest.json`（新增 `downloads` 权限）、`extension/executor.js`、`lib/actions.js`（宿主侧）。
  1. 在 `chrome://extensions` 点重载（或 popup 的「重载」）→ 目标页 F5；
  2. **重启 DSH**，`eval saveTo` 的 `.partial` 语义才会生效。
- 扩展开启时会申请「读取下载记录」权限（`downloads`），这是本次新增的唯一权限，只用于 `downloads` 动作查最近下载，不上传任何数据。
- 判据：`status` 显示扩展 `v1.33.0`、页面脚本 `1.33.0`；`diag` 的 `cs.pageVersion` 也是 `1.33.0`。
- 片段：`snippets/` 已随包更新；Junction 安装时把 `mom-lowcode-page.js` 同步到 `~/.dsh/chrome/snippets/`。
- `downloads`/`pageZoom` 是扩展侧改动，重载扩展后即生效；`eval saveTo` 裁剪口径是宿主侧，**DSH 重启前不生效**。

## 已知限制

- 扩展只在**和 DSH 同一台机器**上有用，只连 `127.0.0.1`，不联外网。
- Chrome 只支持「加载已解压的扩展程序」，不支持双击 `crx`（原因见 INSTALL.md 附录）。
- 首次使用必须在扩展详情里把「网站访问权限」改成「在所有网站上」，否则不注入脚本。
- `eval` 单条结果硬上限 2MB；更大的结构必须分批/分页取（`saveTo` 会落 `.partial` 并提示）。
- `chrome.downloads` 是**全浏览器历史**，`downloads` 动作不按标签过滤；要精确定位某标签的下载，结合文件名/时间判断。
- 低代码的阶段状态标识仍不建议用 `displayCondition`（判空不可靠），状态展示优先用表格条件颜色。

MIT License © 2026 QLing
