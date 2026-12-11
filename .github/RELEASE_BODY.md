## 装什么

| 文件 | 给谁 | 怎么用 |
|---|---|---|
| `dsh-chrome-extension-1.34.0.zip` | Chrome | 解压到固定目录 → `chrome://extensions` → 开发者模式 → 加载已解压的扩展程序 → 选 `dsh-chrome-extension/` |
| `dsh-chrome-1.34.0.tgz` | DSH | 解压到 `~/.dsh/profiles/desktop/node_modules/dsh-chrome`，再在 `cordis.patch.yml` 里插入 bundle |
| `SHA256SUMS.txt` | 校验 | `Get-FileHash .\dsh-chrome-extension-1.34.0.zip -Algorithm SHA256` 对一下 |

完整步骤（含权限、升级、排查）：[INSTALL.md](https://github.com/qlings/dsh-chrome/blob/main/INSTALL.md)。

## 这一版是什么

`1.34.0` 来自一次「BOM 同步接口」排查：在 MOM（`219.129.104.18`）核对产品 BOM 新增/编辑接口，并从 ESB `BOMAdd` 的调试窗口取出 ERP 最近一次 14 行报文与合并后 9 行，定位「同物料多次出现被合并 / 主表失败仍插子表」。全程只读，工具链在五处卡住，这次一起修掉：

- **`click` 能取复制按钮写进剪贴板的文本（`captureClipboard:true`）**：Node-RED 调试窗口只显示 `array[14]`/`object`，完整 JSON 只能靠每条消息的复制按钮。以前程序化 `.click()` 不触发，也没有剪贴板动作；现在点击前 hook `navigator.clipboard.writeText` / `document.execCommand('copy')`，回执带 `clipboard`，`esb-interface-backup` §2.2 有完整配方。
- **`networkLog unique:true` 折叠行保留最新请求的 `#id`**：以前保留第一条的 id，回执写“只留最后一次”，但拿去 `networkDetail` 取到的是最早那条报文（实测 `#8052.150` 是 09:12 的，最新是 09:28 的 `#8052.357`）。现在折叠行的 `id/rid` 更新到最新，`firstId` 留第一条。
- **`sourceSearch` 0 命中会自动补扫**：页面 110 个脚本，默认只扫 80 个；目标 `sequenceNumber` 在没扫到的 `node-content.js` 里，回执却写“命中 0 处”。现在首批 0 命中时自动补扫到 200 个，并提示“已自动补扫”；扫完仍 0 命中会明说“已扫完全部 N 个”。
- **`read` 新增 `sink:false`**：门户壳页正文少时，`read` 会自动下沉到正文更长的 Node-RED iframe，读到的不是指定帧；`sink:false` 强制读本帧、不下沉。
- **`mom-db` 片段支持 schema**：MOM v5 业务表常在 `hiamom` 而不是 `public`；新增 `__db.tablesFull()` / `__db.schemas()`，`columns()`/`comments()` 支持第二个 `schema` 参数。

SKILL 同步补充：`unique` 折叠 id 口径、`sourceSearch` 0 命中先看扫了多少、3500 不通时走 7077 同源网关（`authFrom` + `moduleCode` 常可省）、ESB 调试报文入口。

## 升级注意

- **扩展和宿主都改了**：
  - 扩展侧：`extension/page.js`（`captureClipboard`、`sink:false`）、`extension/netlog.js`（unique 最新 id）→ `chrome://extensions` 点重载 → 目标页 F5。
  - 宿主侧：`lib/actions.js`、`lib/extra.js`、`lib/index.js` → **重启 DSH** 后才生效。
- **片段**：`snippets/mom-db.js` 已随包更新；Junction 安装会直接用仓库文件，否则同步到 `~/.dsh/chrome/snippets/`。
- **重启 DSH 后建议验四条**：
  1. `click` 复制按钮加 `captureClipboard:true`，回执出现“剪贴板：…”；
  2. `read` 传 `frame:0, sink:false`，读壳页本身而不是 iframe；
  3. `sourceSearch` 在 BOM 操作页搜 `sequenceNumber`，默认自动补扫并命中；
  4. `networkLog unique` 折叠行拿 `#id` 去 `networkDetail`，应是最后一次报文。
- 判据：`status` 显示扩展 `v1.34.0`、页面脚本 `1.34.0`；`diag` 的 `cs.pageVersion` 也是 `1.34.0`。

## 已知限制

- 扩展只在**和 DSH 同一台机器**上有用，只连 `127.0.0.1`，不联外网。
- Chrome 只支持「加载已解压的扩展程序」，不支持双击 `crx`（原因见 INSTALL.md 附录）。
- 首次使用必须在扩展详情里把「网站访问权限」改成「在所有网站上」，否则不注入脚本。
- `captureClipboard` 依赖页面自己写剪贴板（复制按钮/`execCommand('copy')`）；页面用自定义 IPC/下载代替复制时取不到。
- `sourceSearch` 自动补扫只在**首批 0 命中**时触发，最多 200 个脚本；仍不够就显式传 `maxFiles:200` 或 `scripts:[...]`。
- `networkLog unique` 折叠行的时间是首尾时刻，`#id` 是最新一次；要逐条看用 `collapse:false`。
- `eval` 单条结果硬上限 2MB；更大的结构必须分批/分页取（`saveTo` 会落 `.partial` 并提示）。
