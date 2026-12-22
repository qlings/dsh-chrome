## 装什么

| 文件 | 给谁 | 怎么用 |
|---|---|---|
| `dsh-chrome-extension-1.36.0.zip` | Chrome | 解压到固定目录 → `chrome://extensions` → 开发者模式 → 加载已解压的扩展程序 → 选 `dsh-chrome-extension/` |
| `dsh-chrome-1.36.0.tgz` | DSH | 解压到 `~/.dsh/profiles/desktop/node_modules/dsh-chrome`，再在 `cordis.patch.yml` 里插入 bundle |
| `SHA256SUMS.txt` | 校验 | `Get-FileHash .\dsh-chrome-extension-1.36.0.zip -Algorithm SHA256` 对一下 |

完整步骤（含权限、升级、排查）：[INSTALL.md](https://github.com/qlings/dsh-chrome/blob/main/INSTALL.md)。

## 这一版是什么

`1.36.0` 汇总上一个公开 Release（`1.34.0`）之后的全部改动：既包含 `1.35.0` 对 Node-RED 流程编辑体验的修复，也包含 `1.36.0` 新增的帆软报表只读核验、探针 id 防重和 Vue 回执说明。

### 1.36.0：帆软报表、只读核验、探针与 Vue

- **`reload` 等同一标签的新一轮加载完成**：收到新页面 `loading` 再看到 `complete` 才返回 `loaded:true`，并用 `accepted` / `started` / `loaded` 区分调用完成与页面真正加载；超时（`RELOAD_TIMEOUT`）和标签关闭（`TAB_CLOSED`）分开报。`timeoutMs` 默认 20 秒，上限 80 秒。`loaded:true` 只代表页面加载，报表异步取数还要另等业务内容。
- **`status` 区分轮询间隙、在途命令与失联**：新增 `pollState`：`ready` / `busy` / `between` / `stale` / `never`。`busy`（有任务在途）和 `between`（两次轮询间隙）不算离线，`rescue` 不再误触发。
- **只读报表单元格片段 `fr-cells`**：`eval` 传 `snippet:"fr-cells", vars:{ids:[...]}` 可读当前帧 1–150 个单元格（`B7` 或 `B7-0-0`）；返回文本、`cv`、编辑线索、可见性、是否可能溢出或错误等。只读当前帧的当前 DOM。
- **BI 查询只读预检**：`fetch` 新增 `biReadOnly:true`，只接受单条受限 `SELECT` / `WITH SELECT`，固定请求地址与请求体，拒绝自定义头/体/地址、写或管理语句和非常用函数；`mom-db` 片段新增 `__db.read(sql)`。预检只是防误操作，仍须使用只读账号；旧 `bi:true` / `__db.query` 保持兼容，不提供只读保证。
- **探针 id 带页面文档标识**：`networkLog` 的探针 id 形如 `f0:p27@<doc>`。页面重载后用旧 id 查 `networkDetail` / `replay` 会明确报 `PROBE_STALE` 并列出当前同号记录，不再静默命中另一条请求；`unique` / `collapse` 折叠行的 id、rid、probeDoc 指向最新一次。旧的不带 `@文档标识` 写法继续兼容。
- **Vue 回执更准确**：`pick` 没命中时说明 `vue` 只能读组件公开的 `$data` / `setupState` / `ctx` 绑定，`setup()` 内部没有 `return` 的局部变量读不到、`findKey` 也找不到；`call` 返回 `undefined` / `null` 时标明方法已执行、空返回 ≠ 失败，请以页面 DOM / `networkLog` / `dialog` 验证副作用。

### 1.35.0：也已包含在本版本

- `codeFromFile` / `eval` 自动去掉末尾空白与分号；`EVAL_SYNTAX` 提示按表达式执行或用 IIFE。
- `diag` 与 `NO_CONTENT_SCRIPT` 区分普通页和设计器：设计器/低代码页有未保存内容时不要 F5，先用 `eval`（页面世界）或同源新标签。
- `screenshot` 的 `unit:"css"` 在页面缩放非 100% 时自动临时切 100% → 截图 → 恢复，避免重复拼图。
- 新增 `node-red-flow-edit` skill 和只读流程体检片段 `flow-health`（检查 tab、重复入口、导出 wires 等）。

SKILL 同步更新：`fr-cells`、`biReadOnly` / `__db.read`、`reload` / `status` 新语义、探针 `@文档标识` 与 `PROBE_STALE`、Vue `pick` / `call` 说明，以及 `flow-health`。

## 升级注意

- **扩展和宿主都要更新**：
  - 扩展侧：`extension/page.js`、`extension/executor.js`、`extension/probe.js`、`extension/netlog.js`，新增 `extension/probe-ids.js`、`extension/reload.js` → 到 `chrome://extensions` 重载扩展，再刷新目标页（F5）。
  - 宿主侧：`lib/actions.js`、`lib/extra.js`、`lib/bridge.js`、`lib/index.js`、`lib/rescue.js`，新增 `lib/bi-read.js` → **重启 DSH** 后生效。
- **片段**：`snippets/mom-db.js` 已更新，新增 `snippets/fr-cells.js`；使用本地源码目录 / Junction 的会直接读取仓库文件，已有独立副本的安装请对照 `~/.dsh/chrome/snippets/` 同步（保留自己的定制）。
- **无需新增 Chrome 权限**。
- **重启 DSH 后建议验证**：
  1. `status` 显示扩展 `v1.36.0`、页面脚本版本 `1.36.0`；`diag` 的 `cs.pageVersion` 也是 `1.36.0`。
  2. `networkLog` 的探针行带 `@文档标识`；拿到 `rid` 后调 `networkDetail` 能取回同一条记录。
  3. `vue` 传 `call` 时，无返回值的方法回执显示 `→ undefined` 并提示空返回≠失败。
  4. `fetch` 传 `biReadOnly:true, query:"SELECT 1 AS ok"` 只读查询成功；写语句被拒为 `BI_READ_ONLY`。
  5. 用 `fr-cells` 读取一个可见单元格，核对 `allFound` 与文本。

## 已知限制

- 扩展只在**和 DSH 同一台机器**上有用，只连 `127.0.0.1`，不联外网。
- Chrome 只支持「加载已解压的扩展程序」，不支持双击 `crx`（原因见 INSTALL.md 附录）。
- 首次使用必须在扩展详情里把「网站访问权限」改成「在所有网站上」，否则不注入脚本。
- `biReadOnly` / `__db.read` 是保守的客户端预检，不是服务端权限边界；复杂查询或写入请走经核实的只读数据库连接。
- `fr-cells` 只读当前帧；帆软报表异步取数需先等业务元素出现，未匹配（`allFound:false`）不算验收通过。
- `reload` 的 `loaded:true` 只说明新页面加载完成，不代表异步数据已渲染。
- 探针 id 的 `@文档标识` 只在当前页面加载内有效；页面重载后请重新 `networkLog`。不带 `@` 的旧写法无法辨别重载前后同号。
- `vue` 的 `pick` / `findKey` 只能读组件公开的 `$data` / `setupState` / `ctx` 绑定，读不到 `setup()` 里未 `return` 的闭包变量。
- `eval` 单条结果硬上限 2MB；更大的结构必须分批/分页取（`saveTo` 会落 `.partial` 并提示）。
