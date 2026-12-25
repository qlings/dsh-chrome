## 装什么

| 文件 | 给谁 | 怎么用 |
|---|---|---|
| `dsh-chrome-extension-1.41.0.zip` | Chrome | 解压到固定目录 → `chrome://extensions` → 开发者模式 → 加载已解压的扩展程序 → 选 `dsh-chrome-extension/` |
| `dsh-chrome-1.41.0.tgz` | DSH | 解压到 `~/.dsh/profiles/desktop/node_modules/dsh-chrome`，再在 `cordis.patch.yml` 里插入 bundle |
| `SHA256SUMS.txt` | 校验 | `Get-FileHash .\dsh-chrome-extension-1.41.0.zip -Algorithm SHA256` 对一下 |

完整步骤（含权限、升级、排查）：[INSTALL.md](https://github.com/qlings/dsh-chrome/blob/main/INSTALL.md)。

## 这一版是什么

`1.41.0` 汇总上一个公开 Release（`1.38.0`）之后的 `1.39.0`、`1.39.1`、`1.40.0` 和 `1.41.0`。主线是 ESB/Node-RED 的**保存前体检、失败证据和剪贴板取证**：保存前能发现页面比服务端少节点、版本过期、wires 脏和 Dapr 端口绕错；大结果跨分片不再写坏中文；调试窗口的 `captureClipboard` 真正可用，还给 click 回执补上「第 x/y 个匹配」与上下文。

### 1.41.0：eval 截断文案、click 剪贴板/回执、Dapr 直连端口 401

真实任务：排查 ESB「领料接口/picking」的「未授权」。已连线的备料单推送把 `prepareMaterialOrder/finished` 打到 bsm 的应用直连端口 `:9910` → `{"code":401,"msg":"未授权"}`；同请求走 Dapr `:3500` 即 200。改端口后报「编码不能为空」：上游 `msg.payload` 是 `array[1]`，`先完成备料` 直接 `data.businessCode` → `{code:""}`。

- **eval 截断回执**：不再不管阈值都写「超过单次 2MB 上限」。`page.js` / CDP 兜底返回实际 `maxChars`；默认 `maxChars=12000`（eval 默认值）与 `2,000,000`（saveTo / maxChars:0 的硬上限）分开写；提示加 `saveTo` 才会自动取全量。
- **`click captureClipboard` 修好**：executor 之前没把 `captureClipboard` 传给 `inPageClick`，且 hook 装在隔离世界，对页面 MAIN 的 `navigator.clipboard.writeText` 无效。现在点击前用 `chrome.scripting.executeScript({world:'MAIN', allFrames:true})` 临时 hook `navigator.clipboard.writeText` 与 `document.execCommand('copy')`，点完读取并还原；回执标 `clipboardFrom:'main-world-hook'`。inPageClick 另补跨世界 `copy` 事件兜底，顺带补上漏传的 `force:true`。
- **click 回执看得见点的是谁**：带 `index` 写「第 6/46 个匹配」；text 为空的图标按钮退回 `title`/`aria-label`；带 index 或 text 为空时附祖先上下文（例如 Node-RED debug 的日期/节点名）；`autoVisible` 说明自动选中。
- **401 提示补 MOM 特例**：`AUTH_HINT` 说明正文 `{"code":401,"msg":"未授权"}` 时先看是不是直连应用端口（如 `:9910`），服务间/ESB 调用应走 Dapr `:3500`（`dapr-api-token` + `dapr-app-id`）或 `/v1.0/invoke/<app-id>/method/...`。
- **`flow-health` 新增 Dapr 端口体检**：顶层 `daprHttpRequests`；WARN `dapr_url_non_3500`（带 dapr 头却不在 3500）、`dapr_invoke_with_appid`（路径式 invoke 又带 app-id，实测 404）、`dapr_appid_mismatch`（`/api/v1/bsm|inv/` 与 app-id 不匹配）。用 2026-12-25 的 19 个 tab 真实数据跑过：32 个内部调用全走 3500，只报出那个 9910 节点。Python 版 `flow_health.py` 同步。
- `references/mom-backend.md` 补 `bsm → mom-bsm-svc`、直连 9910 的反例、path-invoke 注意事项、3500 `/v1.0/metadata` 的 `mom-opt-svc` 说明与全流 URL 对比法。

### 1.40.0：保存前发现页面缺失服务端节点

- `flow-health` 用同源 `GET /flow/flows` 的 `flows` 与页面导出的 `createCompleteNodeSet()` 按 id 全量比较，返回 `pageVsServer`（`missingOnPage` / `extraOnPage` / `changed`，按 workspace 分组）。页面比服务端少节点时报 **P0 `dangerous_deletions`**：保存提交的是全量 flows，rev 相同也可能静默删掉服务端节点。忽略对象键顺序，避免假阳性。
- 探针「请求体 1200 字」只是预览上限，不是实际大小；排查保存/上传故障读 `postDataLength` / `networkDetail` 的原始总长。

### 1.39.1：大结果跨 TCP 分片不再写坏中文

- `lib/bridge.js` 收齐原始 Buffer 后整包 UTF-8 解码。以前每个 HTTP 分片单独 `text += chunk`，三字节中文正好跨分片时被静默写成 `U+FFFD`，`eval + saveTo` 仍显示成功。

### 1.39.0：`networkLog` 的 frame 过滤与 `flow-health` 版本/连线预检

- `networkLog` 带 `frame` 时保留没有数字 frameId 的 CDP **失败行**（`net::ERR_CONNECTION_RESET` 等），回执写 `unknownFrameKept`；`netlog.selectRows` 新增 `includeUnknownFrame`。普通成功行仍按帧严格过滤。
- `flow-health` 改 async：`RED.nodes.version()` 与服务器 `rev` 不一致报 P0 `stale_revision`；`node.wires` 有值但与导出不一致报 WARN `node_wires_stale`；`exportCheck` 增导出字符/字节数。
- `chrome` SKILL 补 status=0 的三层证据、以及门户 reload 后从 `/esb/html/index.html` 勾行 → 「设计」重开顶层 `/flow/#flow/<ws>` 的步骤。

## 升级注意

- **宿主**：`lib/actions.js`、`lib/extra.js`、`lib/index.js`、`lib/bridge.js` 有更新，安装新包后**重启 DSH**。
- **扩展**：`extension/page.js`、`extension/executor.js`、`extension/netlog.js` 有更新，需在 `chrome://extensions` **重载扩展 + 目标页 F5**；`manifest.json` 的版本号随本版升到 `1.41.0`。
- **片段**：npm tgz 自带 `snippets/`，已有独立副本不会自动覆盖。本版需手动同步 `snippets/flow-health.js`（1.39.0 起持续更新），然后再 `eval snippet:"flow-health"`。
- **无需新增 Chrome 权限**，本版没有新增扩展动作或权限。
- **配套 skill**：`dsh-chrome` 的 `SKILL.md` / `references/mom-backend.md` 已同步。工作机技能 `esb-interface-backup`（多环境说明、调试按钮展开后 index 失真、payload 单元素数组、Dapr 端口体检）、`node-red-flow-edit`（数组入参与 401 端口）、`xterminal-mcp`（`mcp.ps1` 预检 12335）也补了；这些不在 zip/tgz 安装包里。
- **重启 DSH 后建议验证**：
  1. `status`、`diag` 的插件/扩展/页面脚本版本都为 `1.41.0`。
  2. 在 `/flow/` 设计器执行 `eval snippet:"flow-health"`，返回 `ok:true` 且带 `daprHttpRequests` / `pageVsServer` 等字段；有问题时看 `findings`。
  3. 若有带 `dapr-api-token` 的 http request，确认它们走 `:3500`；`dapr_url_non_3500` 应及时修正或忽略。
  4. 对 Node-RED 调试消息的复制按钮用 `click captureClipboard:true`，应能拿到 `clipboard`。

## 已知限制

- 扩展只在同一台机器上有用，只连 `127.0.0.1`，不联外网。
- Chrome 只支持「加载已解压的扩展程序」，不支持双击 `crx`（原因见 INSTALL.md 附录）。
- 首次使用必须在扩展详情里把「网站访问权限」改成「在所有网站上」，否则不注入脚本。
- `flow-health` 的视口/敏感 debug 检查依赖当前活动 tab 和 DOM 布局；`env_ref_not_in_flow` 是警告不是断言，进程级 env 可能已提供；`sensitive_debug` 基于名称/代码关键字，可能有漏报或误报，需结合连线人工确认。
- `dapr_url_non_3500` / `dapr_appid_mismatch` 是启发式 WARN（只认 `bsm`/`inv` 两个模块的 app-id 映射）；非标准网关/自定义服务名可能误报，请人工核对。
- `biReadOnly` / `__db.read` 是保守的客户端预检，不是服务端权限边界；复杂查询或写入请走经核实的只读数据库连接。
- `fr-cells` 只读当前帧；帆软报表异步取数需先等业务元素出现，未匹配（`allFound:false`）不算验收通过。
- `reload` 的 `loaded:true` 只说明新页面加载完成，不代表异步数据已渲染。
- 探针 id 的 `@文档标识` 只在当前页面加载内有效；页面重载后请重新 `networkLog`。不带 `@` 的旧写法无法辨别重载前后同号。
- `vue` 的 `pick` / `findKey` 只能读组件公开的 `$data` / `setupState` / `ctx` 绑定，读不到 `setup()` 里未 `return` 的闭包变量。
- `eval` 默认 `maxChars=12000` 会按字段深度裁剪；`saveTo` / `maxChars:0` 的硬上限是 2,000,000 字，超过仍会落 `.partial` 并标“裁剪版，非全量”。
