# 更新记录

每个版本都说清楚「哪次真实任务卡住了」和「现在怎么解」。按版本倒序。

## 1.41.0 改了什么（eval 截断误报 2MB；click 剪贴板与回执；MOM 直连端口 401）

任务：2026-12-25 在 `192.168.0.3:7077` 排查 ESB「领料接口/picking」的「未授权」。已连线的备料单推送分支把 `POST /api/v1/bsm/prepareMaterialOrder/finished` 打到 bsm 的应用直连端口 `:9910`，回 `{"code":401,"msg":"未授权"}`；同请求走 Dapr `:3500` 即 200。改端口后又报「编码不能为空」：上游 `msg.payload` 是 `array[1]`，`先完成备料` 直接 `data.businessCode` → `{code:""}`。排查中还踩到了 eval 截断误报和调试窗复制抓不到。

| 卡点 | 当时 | 现在怎么解 |
|---|---|---|
| eval 返回 17,240 字被按字段裁剪，回执却写「超过单次 2MB 上限」 | 实际是 `eval` 默认 `maxChars=12000` 触发的深度裁剪；2MB 是 saveTo/maxChars:0 的硬上限，回执显示又是另一个 6000 字上限 | `page.js` / `buildEvalResult` 的裁剪结果都带 `maxChars`；`lib/actions.js` 回执按实际值写 `maxChars=N（eval 默认值）` 或 `（2,000,000 字硬上限）`，提示 `saveTo` 会自动取全量；SKILL 写清三个阈值 |
| `click captureClipboard:true` 在 Node-RED 调试窗口一直「未捕获到」 | 1.34.0 起 lib 传了 `captureClipboard`，但 executor 从没传给 `inPageClick`；且 hook 装在隔离世界，页面 MAIN 的 `navigator.clipboard.writeText` 不经过它（手工在 MAIN 装 hook 就能抓到） | executor 点击前用 `chrome.scripting.executeScript({world:'MAIN',allFrames:true})` 临时 hook `navigator.clipboard.writeText` / `document.execCommand('copy')`，点完读取并还原；回执标 `clipboardFrom:'main-world-hook'`。inPageClick 补跨世界 `copy` 事件兜底。顺带补上漏传的 `force:true` |
| 带 `index` 点了按钮只回「已点击 `<button>「」`」，看不出点中哪条 debug 消息 | 合并后的 debug 消息上下文没进回执，图标按钮 innerText 为空；展开消息树后 3 条消息的 6 个复制按钮变成 46 个，index 落到了嵌套空值行（`__copied` 是字面量 `"null"`） | `inPageClick` 的 clicked 新增 `title/aria/context`（最近的祖先生文）；`lib/actions.js` 带 index 写「第 x/y 个匹配」，text 空时退到 title/aria，带 index 或 text 为空时附「上下文：…」；`autoVisible` 说明自动选中 |
| 401 提示只说「抄页面请求头 / authFrom」 | MOM 的 ESB/服务间调用 401 常是直连了应用端口，不是用户 token 问题 | `AUTH_HINT` 补：正文 `{"code":401,"msg":"未授权"}` 且在 MOM 时先查 `:9910` 这类应用端口，服务间调用应走 Dapr `:3500` 或 `/v1.0/invoke/<app-id>/method/...` |
| `flow-health` 看不出「dapr 头齐全但直连了应用端口」 | 19 个 tab 的 32 个内部调用全走 3500，无告警；唯一那个 9910 没被报 | 新增 `daprHttpRequests` 和三类 WARN：`dapr_url_non_3500`、`dapr_invoke_with_appid`（两种写法叠加实测 404）、`dapr_appid_mismatch`（bsm→mom-bsm-svc / inv→mom-inventory-svc） |

自测：`node --check` 过 `extension/page.js extension/executor.js lib/actions.js lib/extra.js lib/index.js snippets/flow-health.js`；`node --test tests/*.test.mjs` 全量 23 个文件、45 项通过（新增 eval 截断文案、click 回执 index/上下文、clipboard MAIN-world hook 与序列化自包含、flow-health Dapr 端口检查等用例）；用保存的真实 `flow-flows.json` 跑过 `flow_health.py`，旧 9910 URL 确实报 `dapr_url_non_3500`。同步了 `~/.dsh/chrome/snippets/flow-health.js`。

升级注意：改 `extension/page.js`、`extension/executor.js`（**重载扩展 + 页面 F5**）；改 `lib/actions.js`、`lib/extra.js`、`lib/index.js`（**宿主 lib，重启 DSH 生效**）；`snippets/flow-health.js` 同步当前本机后重新 `eval snippet:"flow-health"` 即可。SKILL 与 `references/mom-backend.md` 同步更新；`esb-interface-backup`、`node-red-flow-edit`、`xterminal-mcp` 这三个用户技能也按本次实测补了文档/脚本。已把版本号升到 1.41.0，未 push、未发版。

## 1.40.0 改了什么（flow-health 保存前发现页面缺失服务端节点；探针长度取证）

任务：ESB「订单计划_定时推送」点保存一直报「服务器没有响应」。排查发现页面 `RED.nodes.createCompleteNodeSet()` 只有 696 条、服务端 700 条；当前 tab 在页面里 0 个节点、服务端有 4 个，`dirty=true` 且页面 `rev` 与服务端完全相同。保存是全量快照，若链路恢复后直接点保存，会静默删掉服务端那 4 个节点。同时网络探针回执只显示“请求体 1200 字”预览，实际请求体是 372,744 字符（约 395KB UTF-8），差点被误判成小报文。

| 卡点 | 当时 | 现在怎么解 |
|---|---|---|
| 保存前只查 rev/dirty/wires，看不出页面会删服务端节点 | `flow-health` 只比较 `rev` 与连线；本次 `rev` 相等、页面当前流程为空、服务端却有 4 个节点，所有旧告警都不会提示数据会被删 | `flow-health` 用同源 GET `/flow/flows` 的 `flows` 与页面导出按 `id` 做全量比较，返回 `pageVsServer`（`missingOnPage/extraOnPage/changed` 计数、明细最多 50 条、按 workspace 分组、当前活动流程 `serverNodes/pageNodes/missingOnPage`）；页面缺服务端节点时报 P0 `dangerous_deletions`。比较值做键排序规范化，忽略对象属性顺序，避免假阳性 |
| 把探针预览长度当成实际请求大小 | `networkDetail` 只存请求体前 1200 字，回执/预览看起来像“整个请求就这么大”；实际保存提交的是全量 flows | `chrome` SKILL §4 明确：预览的 1200 字不是实际大小，排保存/上传故障读 `postDataLength` 或 `networkDetail` 的原始总长；并补充 372,744 字符/约 395KB 的实卡 |

自测：`node --check snippets/flow-health.js lib/bridge.js lib/index.js extension/page.js`；`node --test tests/flow-health.test.mjs` 6/6（新增两个测试：同 rev 缺 4 节点触发 P0 `dangerous_deletions`；extra/changed 分类与键顺序无关）；显式列出全部 `tests/*.test.mjs` 跑全量，40 项通过。

升级注意：本版只改 `snippets/flow-health.js`、测试和 `SKILL.md` 版本号；需要把新片段同步到 `~/.dsh/chrome/snippets/flow-health.js`（保留用户定制），重新调用片段即生效，无需重启 DSH。1.39.1 的宿主 `lib/bridge.js` 整包 UTF-8 修复已在上一提交，仍需**重启 DSH** 才在当前进程生效。本地版本已升到 1.40.0，未 push、未发版。

## 1.39.1 改了什么（大结果跨 TCP 分片时中文被写坏）

任务：在 ESB「项目新增」部署时，把 `RED.nodes.createCompleteNodeSet()` 的大对象经 `eval + saveTo` 导出用于逐节点比对和上传。编辑器里节点名原本是“组织前端参数”，落盘 JSON 里却成了“��织前端参数”。用 ASCII `\uXXXX` 转义后再落盘则完全正常，说明页面数据本身没坏，损坏发生在扩展回传后的宿主桥读取阶段。

| 卡点 | 当时 | 现在怎么解 |
|---|---|---|
| 大量中文的 `eval` 结果落盘后偶发出现 `U+FFFD`，备份/部署载荷可能静默写坏且 `saveTo` 仍回成功 | `readJson` 对每个 HTTP `data` 分片直接 `text += chunk`，Buffer 被逐片按 UTF-8 解码；三个字节的中文正好跨 TCP 分片时无法还原。原始结果越大越容易命中 | `readJson` 先收集原始 Buffer，`end` 后用 `Buffer.concat(chunks).toString('utf8')` 整包解码；新增 `bridge.test.mjs` 第 9 组，把 `/result` 请求体故意劈在“组”的 UTF-8 字节中间，断言回传中文与后续文本完整、不含替换字符 |

自测：`node --check lib/bridge.js tests/bridge.test.mjs`；`node --test tests/bridge.test.mjs` 通过（含新增跨分片 UTF-8 回归）；显式列出全部 `tests/*.test.mjs` 跑全量，22 个文件、38 项通过。`chrome` skill §0.6 补充旧宿主应急 ASCII 转义落盘及语义校验方法；`node-red-flow-edit`、`xterminal-mcp`、`mes-interface-doc` 同步更新本次部署/字段类型经验。

升级注意：本次代码只改宿主 `lib/bridge.js`，**重启 DSH 后生效**；不改扩展 `extension/`，无需重载扩展或刷新业务页。已提升版本号到 1.39.1，未 push、未发版。当前会话仍运行旧宿主代码，未重启前处理大对象备份仍须按 `chrome` skill 的 ASCII 转义与回读校验执行。

## 1.39.0 改了什么（networkLog 的 frame 过滤漏 CDP 失败行；flow-health 查 rev 漂移 / node.wires）

任务：在 ESB `orderPlan/sync` 改完 95 个节点后点保存，一直提示「部署失败: 服务器没有响应」。`ajaxError` 是 `status=0`，`networkLog frame:91 filter:flows` 只剩一条探针 GET，CDP 里明明有的 `POST /flow/flows` 失败行没出现；`flow-health` 也只查 wires/dirty，不知道页面 rev 已经过期、node.wires 与导出不一致。门户 reload 后设计器 iframe 还消失了。

| 卡点 | 当时 | 现在怎么解 |
|---|---|---|
| iframe 里 `networkLog` 按 `frame` 过滤看不到失败的 POST | CDP 的 frameId 是字符串，和 `frames` 的数字 frameId 不是一套编号，CDP 行没有数字 frameId，被 `frame:91` 一律滤掉；其实 `Network.loadingFailed` 已经记了 `failed` / `ms` | `netlog.selectRows` 新增 `includeUnknownFrame`；`networkLog` 传了 `frame` 时保留 CDP 的 `failed` 行并在 `unknownFrameKept` 报条数，回执说明「frame 过滤只作用于带数字 frameId 的探针行」。普通 CDP 成功行仍按 frame 严格过滤，要精确到帧仍看探针行 f 标记 |
| 保存失败前看不出版本已过期 / wires 脏 | `flow-health` 只看 dirty 与导出 wires；`RED.nodes.version()` 可能是旧页面值（本次 4480… 而服务器 6a64…），删 S01 后 `node.wires` 还指向旧 id、PG 新节点 wires 为空 | 片段改 async：`await fetch('/flow/flows')` 比较 `rev`，不一致给 P0 `stale_revision`；比较每个节点 `node.wires` 与 `createCompleteNodeSet()`（WARN `node_wires_stale`）；`exportCheck` 返回 `exportPayloadChars/Bytes`，`versionCheck` 返回 client/server |
| 失败请求被当成没发 / 重新找设计器找不到帧 | `networkLog` 的 `POST 失败 … ✗ net::ERR_CONNECTION_RESET` 没有 HTTP status，容易被读成没发；reload 门户后只剩首页，原 iframe 消失 | `chrome` skill 补 §4.3：status=0 的三层证据（去 frame 查 networkLog、`$(document).ajaxError`、chrome logs，再查服务端日志）；§3 补 `esb/html/index.html` 勾行 → 点「设计」打开顶层 `/flow/#flow/<ws>` 的重开步骤。仅文档 |

自测：`node --check` 过 `extension/netlog.js`、`extension/executor.js`、`lib/extra.js`、`lib/index.js`、`snippets/flow-health.js`；`node --test tests/*.test.mjs` 全量通过（新增 includeUnknownFrame 与 CDP frame 过滤回归、stale_revision / node_wires_stale / 导出体积断言）。片段已同步 `~/.dsh/chrome/snippets/flow-health.js` 并在打开的 Node-RED 设计器实跑（versionCheck.ok=true、无 330 条误报）。需重载扩展的改动和未生效的宿主 lib 见下。

升级注意：改 `extension/netlog.js`、`extension/executor.js`（**重载扩展 + 页面 F5**）与 `lib/extra.js`、`lib/index.js`（**宿主 lib，重启 DSH 生效**）；`snippets/flow-health.js` 同步当前本机后重新 `eval snippet:"flow-health"` 即可（现在返回 Promise，chrome eval 会自动等）。`SKILL.md`、`node-red-flow-edit`、`esb-interface-backup`、`xterminal-mcp`、`u9c-modoc-order`、`mom-database-ops` 文档为本次实测补课。未 push、未发版。


## 1.38.0 改了什么（flow-health：重开空白、未配置 env、敏感 debug 三体检）

任务：在 ESB `orderPlan/sync` 设计器里整图重建并保存。19 个节点已保存成功，但重新打开接口一片空白；定位后发现节点坐标被导入叠加到 `x=4080～5320、y=4460～4960`，默认视图 `scale=1、scroll=[0,0]` 什么都看不到。随后运行又遇到 `U9C_CLIENT_SECRET 未配置`，用户新增的 debug 还把登录原样 Token 打到了调试窗口。原有 `flow-health` 只查 wires/入口，这些坑都检查不到。

| 卡点 | 当时 | 现在怎么解 |
|---|---|---|
| 保存后重开空白，疑似节点丢失 | 只能手点节点查 `x/y`、对比 `scroll()/scale()`、和别的接口坐标 | 新增 `P0 active_flow_offscreen`：按 `#red-ui-workspace-chart` 实际视口逐个 `getBoundingClientRect()`，活动流程有节点但 0 个可见就报告；返回 `viewport`（nodeCount/renderedCount/visibleCount/scale/scroll/chartRect）。离群坐标另报 `WARN offset_coordinates`（x/y 都 >2000 的疑似导入偏移） |
| 导入代码后 `env.get` 取不到密钥 | 只看代码有 `env.get`，运行时到保存后才报 `CONFIG_ERROR` | 扫描当前流程 Function 的 `env.get("...")`，与流程 `env` 的 name 对照，未声明列 `WARN env_ref_not_in_flow`；返回 `envRefs/flowEnvNames/unresolvedEnvRefs`（只有名字，绝不输出 env 值）。进程环境可在服务端满足，故是 WARN 不是绝对失败 |
| 用户给认证链加 debug 后回包含 JWT | 原检查只统计 HTTP header 里的敏感头；整帧 `read` 把 Token 打了出来 | 对活动流程按连线查 debug 上游；HTTP Request 名称/URL 命中 `Login/OAuth2/Token` 或 Function 含 token/secret/password 时列 `WARN sensitive_debug`，返回 `sensitiveDebug:[{node,from}]`。只提示，不删除用户的 debug |

自测：新增 `tests/flow-health.test.mjs`，覆盖离屏 P0、离群坐标、未声明 env、敏感 debug、正常可见流程无误报、原视觉连线不在导出 wires 的 P0 回归；`node --test tests/*.test.mjs` 全绿（22 个测试文件，37 项顶层测试）。已把 `snippets/flow-health.js` 同步到 `~/.dsh/chrome/snippets/flow-health.js`，在已打开的 Node-RED 设计器实跑返回 `ok:true`。

顺带修复打包：`scripts/build.ps1` 之前漏复制 `snippets/`，而 `package.json.files` 与 `lib/actions.js` 都依赖发布包里的 `snippets/` 提供内置片段。现在 tgz 包含 `snippets/` 并断言 `flow-health.js` 在内；否则 npm 安装包首次调用内置片段会找不到文件，本次新 `flow-health` 也不会随包生效。

升级注意：只改 `snippets/flow-health.js` 和对应文档/测试，不改扩展 `extension/` 也不改宿主 `lib/`；已同步当前本机片段，无需重载扩展或重启宿主。其他机器把新片段复制到 `~/.dsh/chrome/snippets/flow-health.js` 即可。

## 1.37.0 改了什么（MOM 元数据查询助手：可空、默认、索引与约束）

任务：批量做 MOM 内部接口文档时，需要核对 DTO 之外的 DB 真约束。`information_schema.columns`、部分 `pg_class` 宽查询和 `__db.tablesFull()` 被 BI 网关重置，只能每次手写 `pg_attribute`/`pg_attrdef`/`pg_index`/`pg_constraint`；旧 `columns()` 只有列名和类型。

| 卡点 | 当时 | 现在怎么解 |
|---|---|---|
| 列可空/默认/注释需要手拼系统表 | `information_schema.columns` 失败，只能多轮小查询拼 | `mom-db.js` 新增 `__db.columnsFull('表名','schema?')`：返回 schema/attnum/name/type/nullable/default_value/comment |
| 索引/唯一/约束看不到 | 只能在外部脚本里反复查 `pg_index`/`pg_constraint` | 新增 `__db.indexes(...)`（含 is_unique/is_primary/is_valid/is_partial/definition）和 `__db.constraints(...)`（PK/UNIQUE/FK/CHECK 等） |
| BI 偶发重置无重试与诊断 | 小范围等值查询失败就直接 `Failed to fetch` | 元数据 helper 用单表 `pg_catalog` 等值查询，自动重试 1 次；仍失败时报“已重试1次…确认只读权限/缩小schema表范围”并保留底层错误；另加标识符安全引用的 `__db.rowCounts(...)` |

自测：`node --check snippets/mom-db.js`；新增 `tests/mom-db-catalog.test.mjs` 覆盖导出、pg_catalog SQL、单引号/双引号转义、一次重试成功、重试耗尽诊断与 rowCounts 返回数字；原有 `tests/report.test.mjs` 的 BI 只读预检比对保持通过。片段在已登录 MOM 标签只读实际调用 `columnsFull/indexes/constraints/rowCounts('bd_materialclassify','public')` 冒烟。

升级注意：本次仅改 `snippets/mom-db.js`、`SKILL.md`、`CHANGELOG.md` 和版本号（package/manifest/page/lib 同步）；把仓库 `snippets/mom-db.js` 同步到 `~/.dsh/chrome/snippets/mom-db.js` 后重新调用 `mom-db` 片段即可，无需重载扩展或重启宿主。未改扩展交互、未新增 Chrome 权限。

补充（2026-12-23，生产制造单报工接口文档任务）：

- `fetch` 的 `authFrom` 以前会吞掉读取 localStorage 的 eval 错误（`.catch(() => null)`），`tabId` 已关闭时报成“取不到令牌……本次读的是活动标签”；现在保留 `TAB_NOT_FOUND` / `EVAL_*` 等真实 errorCode，直接报给调用方。
- `type` 把填值参数写成 `text`（应为 `value`）时，旧逻辑会把空串写进输入框，看起来像“Vue 受控输入填不进去”；现在直接返回 `BAD_ARGS` 并提示改用 `value`，不会调用扩展。
- `SKILL.md` / `references/tables-dialogs.md` 补 MOM `HSingleTable` 选行、筛选按钮、`type` 参数和请求体核验配方；新增 `tests/type-guard-auth.test.mjs`。

## 1.36.0 改了什么（帆软报表验证、探针 id 防重与 Vue 回执）

- 状态区分轮询间隙、在途命令和失联。短暂间隙免救援。
- 刷新只在同一标签出现新一轮加载和完成事件后确认成功。超时及关闭单独返回。
- 新增 fr-cells 读取指定格，biReadOnly 与 __db.read 提供查询预检。原有调用保留。
- 本地升级需重载扩展和宿主，同步两个片段后再验证。无需新增 Chrome 权限。
- 探针 id 增加页面文档标识（`f0:p27@<doc>`）：页面重载后旧 id 查 networkDetail / replay 报 PROBE_STALE，不再静默命中新请求；collapse / unique 折叠行取最新一条的 id。旧的不带 @ 写法仍可用。
- `vue` 的 pick 没命中时说明只读公开绑定（setup 未 return 的闭包变量读不到）；`call` 返回 undefined / null 时标明「方法已执行，空返回 ≠ 失败」，以 DOM / 接口验证副作用。

## 1.35.0 改了什么（一次「Node-RED 流程编辑」任务：末尾分号、连线导出、F5 丢现场、css 重复图）

任务：在 ESB `BOMAdd` 设计器里按设计改节点/连线，只改不保存。过程中被 4 个工具链问题拖住：
`codeFromFile` 末尾分号直接语法错、`addLink` 传原始对象导致导出 `wires:[[]]`（部署后流程卡死、网关 504）、
`diag` 对未保存设计器也建议 F5、`screenshot unit:"css"` 在 80% 缩放下仍出重复图。

| 卡点 | 当时 | 现在怎么解 |
|---|---|---|
| `codeFromFile` 末尾分号 `EVAL_SYNTAX` | 文件以 `})();` 结尾，`page.js` 内部是 `return (代码)`，分号进括号直接语法错误；只能改成 `})()` 再跑 | `page.js` eval 前去掉末尾空白/分号；`EVAL_SYNTAX` 加提示「eval 按表达式执行，去掉末尾分号；多语句用 IIFE」；SKILL §0.6 补 `codeFromFile` 用法，schema 同步 |
| Node-RED 改流程没有 skill，连线导出为空 | `RED.nodes.addLink` 传了原始节点对象：画布有线，但 `createCompleteNodeSet()` 里 split/join 的 `wires` 是 `[[]]`；部署后流程 dead-end，17:25 请求卡到 openresty 504 | 新增 skill `node-red-flow-edit`：强制用 `RED.nodes.node(id)` 代理连线、用 `createCompleteNodeSet()` 做导出级校验、只改不保存；`chrome`/`esb-interface-backup`/`mes-interface-doc` 加交叉引用 |
| `diag` 对 content script 缺失一律建议 F5 | 当前页是开着未保存流程的设计器，F5 会丢现场；只能绕开提示 | `executor.js` verdict、`lib/actions.js` 的 `NO_CONTENT_SCRIPT`、`diag` 回执统一改成：普通页可按 F5；设计器/低代码页有未保存内容时不要 F5，先用 eval（页面世界） |
| `unit:"css"` 在非 100% 缩放下重复拼图 | 80% 缩放 + `unit:"css"` 截出 1800×936 里印了两份，只能重拍 `zoom100`；只给事后 warning | `screenshot` 的 `unit:"css"` 和 `auto` 一样：缩放≠100% 时自动临时切 100% → 截图 → 恢复；回执标 `autoCssZoom` 说明；有临时切 100% 时不再报重复 warning |

自测：`node --check` 过 `extension/page.js`、`extension/executor.js`、`lib/actions.js`、`lib/index.js`；`node --test tests/*.test.mjs` 16 个文件全过（新增 eval 尾分号、screenshot css 自动切 100% 用例）；
重载扩展后在普通页冒烟 `eval` 末尾带分号的 IIFE（已成功）；`screenshot css` 的宿主侧逻辑由单测覆盖，实际截图待重启 DSH 后验证。
`node-red-flow-edit` 为纯 skill，不需要重启。

升级注意：改了 `extension/page.js`、`extension/executor.js`（**重载扩展 + 页面 F5**）、`lib/actions.js`、`lib/index.js`（宿主侧，**重启 DSH 生效**）、`SKILL.md`、`CHANGELOG.md`；新增 skill `node-red-flow-edit`（无需重启）。
`codeFromFile` 自动去尾分号是扩展侧，已随扩展重载生效；`screenshot css` 自动切 100% 是宿主侧，重启前仍走旧逻辑。

2026-12-17 文档/片段同步（版本仍 1.35.0）：`SKILL.md` 统一上述行为（`codeFromFile` 自动去尾分号、`unit:"css"` 自动切 100%、`diag` 不对未保存设计器建议 F5），并新增只读流程体检片段 `snippets/flow-health.js`；`esb-interface-backup` 增加 `scripts/flow_health.py` 与 §2.4。

## 1.34.0 改了什么（一次「BOM 同步接口」排查：调试报文、unique id、sourceSearch 漏扫、schema）

任务：核对 MOM（`219.129.104.18`）产品 BOM 新增/编辑接口，并从 ESB `BOMAdd` 的调试窗口取出 ERP 最近一次 14 行报文与合并后 9 行，定位「同物料多次出现被合并 / 主表失败仍插子表」。全程只读。

| 卡点 | 当时 | 现在怎么解 |
|---|---|---|
| 调试窗口的完整报文拿不到 | 调试行只显示 `array[14]`/`object`；`eval` 里 `.click()` 复制按钮不触发，工具也没有剪贴板动作 | `click` 新增 `captureClipboard:true`：点击前 hook `navigator.clipboard.writeText` / `document.execCommand('copy')`，回执带 `clipboard`；配合 `esb-interface-backup` §2.2 的「第二个复制按钮（fa-clipboard）+ index:1」配方 |
| `networkLog unique` 的 `#id` 不是最新 | 折叠行显示 `#8052.150`（09:12），最新是 `#8052.357`（09:28）；按回执 id 去 `networkDetail` 取到的是最早那条报文 | `uniqueRows` 合并时把 `id/rid` 更新为最新，`firstId` 留第一条；测试补断言；schema/SKILL 同步 |
| `sourceSearch` 0 命中误判 | 页面 110 个脚本，默认只扫 80 个；目标 `sequenceNumber` 在没扫到的 `node-content.js` 里，回执却写「命中 0 处」 | 首批 0 命中时自动补扫到 200 个并提示「已自动补扫」；扫完仍 0 命中明说「已扫完全部 N 个」；SKILL 补「0 命中先看扫了多少」 |
| `read frame=0` 被自动下沉 | 门户壳页正文少，`read` 自动改读正文更长的 Node-RED iframe，读到的不是指定帧 | `read` 新增 `sink:false`，强制读本帧、不下沉；SKILL §1 同步 |
| 3500 不通时只会 pwsh 直连 | 外网直连 Dapr 3500 返回 502，但 7077 门户同源可代理 `/api/v1` | SKILL 补「7077 同源网关 + authFrom，moduleCode 常可省」；`mom-backend` 同步 |
| MOM 表在 `hiamom`，`public` 查不到 | `information_schema.columns where table_schema='public'` 返回空；手写 `pg_class`/`pg_namespace` 才发现 | 片段 `mom-db` 新增 `tablesFull/schemas`，`columns/comments` 支持第二个 `schema` 参数；`mom-database-ops` 补 schema 发现 |

自测：`node --check` 过 `extension/page.js`、`extension/netlog.js`、`lib/actions.js`、`lib/extra.js`、`lib/index.js`、`snippets/mom-db.js`；`node --test tests/*.test.mjs` 16 个测试文件全过；`mom-db` 片段在已登录 MOM 页冒烟（`tablesFull('%bom%')` 返回 `hiamom`、`columns('bsm_pm_bom_info','hiamom')` 正常）。

升级注意：改了 `extension/page.js`、`extension/netlog.js`（**重载扩展 + 页面 F5**）、`lib/actions.js`、`lib/extra.js`、`lib/index.js`（宿主侧，**重启 DSH 生效**）、`snippets/mom-db.js`（同步 `~/.dsh/chrome/snippets/`）、`SKILL.md`；`package.json`/`manifest.json` 随版本号变更。宿主侧生效前，`click captureClipboard`、`read sink:false`、`sourceSearch` 自动补扫、`unique` 最新 id 都不会生效。

## 1.33.0 改了什么（一次「LIMS 检验项分值」低代码任务：大结果落盘、导出验证、截图缩放）

任务：在 MOM 低代码平台做「检验项分值维护」「车间检验分值统计」两个页面，中间要用 `eval saveTo` 导出 206 个页面规则，并点页面「导出」验证下载。

| 卡点 | 当时 | 现在怎么解 |
|---|---|---|
| `eval saveTo` 大结果被裁剪却标“全量” | 返回值 14,385,235 字，超过单次 2MB 上限被按字段深度裁剪；文件只存下 2,823,920 字，回执仍写「已落盘（…字，全量）」，深层的 `_visualConfig`/`importRules` 变成“（嵌套过深）”，只能逐页重取 | 结果被裁剪时落成 `xxx.partial.json`，回执写「裁剪版，非全量」+ 原始字数，并提示分批/`__dshChunks` 取全量 |
| `downloads` 查不到 JS 触发的下载 | 点页面「导出」后文件已出现在 Downloads，`downloads` 仍报 0 条——下载事件只在 CDP attach 之后才开 | manifest 加 `downloads` 权限；`downloads` 优先 `chrome.downloads.search`（含动作前已完成的下载、全浏览器历史），没有才回 CDP 缓冲，回执标来源 |
| 截图 `pageZoom` 读歪 | `zoom value:1` 后截图回执报「页面缩放 11%」并误发“重复拼接”警告，实际 100% | `pageZoom` 以 `chrome.tabs.getZoom` 为准，`outerWidth/innerWidth` 只作兜底，异常比值（<0.2 或 >5）不采用；`diag` 同步 |
| 低代码常用动作每次手写 | 建 9 个模型要手工拼 add/addList/createmodel；主表行点击联动、导入按钮结构深、易漏键 | 片段 `mom-lowcode-page.js` 新增 `__lc.field()`、`__lc.createModel()`、`__lc.masterDetail()`、`__lc.importButton()` |

自测：`node --check` 过 `lib/actions.js`、`extension/executor.js`、`snippets/mom-lowcode-page.js`；`node --test tests/*.test.mjs` 全过；片段在已登录 MOM 页 `eval snippet` 冒烟（方法齐全）。

升级注意：改了 `extension/manifest.json`（新增 `downloads` 权限）、`extension/executor.js`（**重载扩展**）、`lib/actions.js`（宿主侧，**重启 DSH 生效**）、`snippets/mom-lowcode-page.js`（同步 `~/.dsh/chrome/snippets/`）、`SKILL.md`；`package.json`/`page.js`/`lib/index.js` 随版本号变更。

## 1.32.0 改了什么（一次「备品备件入库是否调 ESB」的排查：打错标签、fetch 误判、文档缺口）

任务：在 MOM 门户里核对备品备件入库页与 ESB 流程 `EAM_NC_OutApply`，判断入库会不会给 ESB 发请求、申请类型为什么没传给 WMS。全程只读。

| 卡点 | 当时 | 现在怎么解 |
|---|---|---|
| 动作打到了别的标签上 | 活动标签被一个腾讯文档页抢走：同一条 `fetch('/flow/flow/…')` 报 Failed to fetch、`authFrom` 说 `m5_token` 是空的、`read frame=27` 报 FRAME_STALE——三条回执都只有错误本身，看不出「打错标签」，白排查一轮 | 失败回执点名「执行页：标签 #id《标题》URL」：`fetch`/`replay` 的 authFrom 缺失、`fetch` 失败分支、扩展侧 FRAME_STALE 都补上；并提示「不带 tabId 的动作一律落活动标签，先 tabs 再操作」 |
| `Failed to fetch` 只往跨端口 CORS 上引 | 实际是「执行页跨站」（门户页在、请求却从文档页发出），按旧提示会去查 3500 网关 | 提示先给执行页，再按四类排：跨站/跨端口、活动标签不是目标站、CSP `connect-src`、网络不通；同源同站仍失败才用 `pwsh Invoke-WebRequest` 直连 |
| `sourceSearch` 回执自相矛盾 | 出现「在 106/106 个脚本里搜」+「扫过 80 个」——page 侧清单只留前 80 条 | 计数一律用 `scanned`，清单被截断时注明「清单只列前 80」 |
| 文档缺口 | `networkLog` 的 `frame` 过滤、活动标签语义、ESB 设计器读法都没写，靠现场试出来 | SKILL §0/§4 补：`networkLog frame:<id>`、活动标签规则、`/flow/` 流程要用 `eval fetch /flow/flow/<id>`（并指向 skill `esb-interface-backup`） |

自测：`node --check` 过 `lib/extra.js`、`extension/executor.js`、`extension/page.js`、`lib/index.js`；`node --test tests/*.test.mjs` 全过。

升级注意：改了 `lib/extra.js`（宿主侧，**重启 DSH 生效**）、`extension/executor.js`（重载扩展 + 页面 F5）、`SKILL.md`；`package.json`/`manifest.json`/`page.js`/`lib/index.js` 随版本号变更。

## 1.31.0 改了什么（一次「MES 接口文档」任务：截图重复内容、CORS、空缓冲、0 字正文）

任务：在 MOM（河北东丽 5.0.x）上核对组织机构/人员的查询与修改接口，产出对外接口文档；全程只读。

| 卡点 | 当时 | 现在怎么解 |
|---|---|---|
| 80% 缩放下 `unit:"css"` 截图印出 2~3 份页面 | 只提示「黑边」，没提重复内容，差点把重复图当页面异常去查 | 新增警告：`unit:"css"` 且 `pageZoom≠1` 时点名「可能重复拼接，改用 zoom100」；SKILL §5.1 同步写清 |
| 跨端口（3500 Dapr 网关）`fetch` 只回 `Failed to fetch` | 提示语只讲连接重置/SQL 拦截，容易误判成网关挂了 | `Failed to fetch` 单独给 CORS 提示（host/端口不同 → 用 pwsh 直连）；SKILL §4 补一条 |
| 刚接管的已打开标签 `networkLog` 缓冲为空 | 提示只说「请求还没发生」，实际是探针注入前的请求没记 | 空缓冲提示补「先点刷新/触发一次查询或 F5」；SKILL §4 同步 |
| `read` 在业务 iframe 回「正文 0 字」但 outline 有元素 | 反复 read 同一帧，白耗一轮 | read 回执直接给下一步（screenshot / frames 核对帧）；SKILL §1 同步 |

文档侧：`references/mom-backend.md` 新增「§2.1 Dapr 入口（3500，不需要 Bearer）」与一套「只校验 Authorization」的部署数据点。

自测：`node --check` 三个改动的 lib 文件通过；`node --test tests/*.test.mjs` 全过。

升级注意：改了 `lib/actions.js`、`lib/extra.js`（宿主侧，**重启 DSH 生效**）、`SKILL.md`、`references/mom-backend.md`；`extension/manifest.json`、`extension/page.js` 只随版本号变更，需重载扩展 + F5。

## 1.30.0 改了什么（一次「低代码页面收尾」：默认页签、图标按钮、截图缩放）

任务：MOM 低代码「检化验过程管理 + 标准时长维护」收尾——改单选、调弹窗排版、查默认页签、核对三 sheet 数据。

| 卡点 | 当时 | 现在怎么解 |
|---|---|---|
| `click text:"搜索"` 点不到图标按钮 | 按钮 innerText 为空，可读名在 aria-label/title/svg title；outline 显示“搜索”，click 却 NOT_FOUND | `text` 匹配补 `title`、`data-tooltip`、`aria-labelledby`、`svg > title` |
| 设计器预览一直是旧规则 | 保存 `content_json` 后普通刷新仍可能吃缓存 | `reload` 的 `bypassCache` 在 schema 里显式暴露（执行层本来就支持） |
| 80% 缩放 `unit:"css"` 仍补白/黑边 | 实测 1440 内容补到 1800 画布；`css` 只改输出尺寸，CDP 仍按缩放抓 | `unit:"auto"`/`"zoom100"` 改为**临时切 100% → 截图 → 恢复原缩放**，回执注明已恢复 |
| 表格单选框在 outline 里看不到 | radio/checkbox 是 opacity:0，只能手点 DOM | 新增 `selectRow`：按 `rowText` 找行，点行内 radio/checkbox 并校验 |
| 弹窗 formData 查不到 | 预览里 `__vueParentComponent` 被裁掉，只能靠发现 `__fc_api__` | 片段 `__lc.fc()` 扫描页面所有 form-create 实例，返回字段与 formData |
| BI 查询每次手写 url/body/auth | `paramter` 容易拼错，body 要自己 JSON.stringify | `fetch` 新增 `bi:true`：自动 `POST /api/v1/bi/querydata`、`{query,paramter:""}`、取 `m5_token` |
| 数据库操作经验散在会话里 | 每次重建 SQL 雷区/系统列/视图规范 | 新片段 `mom-db.js`（`__db.query/count/distinct/one`，RESET/42P01/42703 提示）+ 新 skill `mom-database-ops` |
| 低代码坑（option.style 污染设计器、displayCondition 无 field 不生效、text 内容在 children） | 反复试错 | 写进 skill `mom-lowcode-page-preview` §9.2 + §11 |

自测：`node --check` 全部修改文件通过；`node --test tests/*.test.mjs` 全过。
升级注意：`extension/page.js`、`lib/actions.js`、`lib/extra.js`、`lib/index.js`、`snippets/mom-db.js`、`snippets/mom-lowcode-page.js`、`SKILL.md`、`CHANGELOG.md`；扩展改动需在 `chrome://extensions` 重载并 F5，宿主改动需重启 DSH。

## 1.29.0 改了什么（一次「MOM 低代码页面」任务：页面能建，工具链在拖后腿）

任务：在 MOM v5 低代码里搭「检化验过程管理总览 + 标准时长维护」，只到设计器可预览。
页面本身跑通了，但过程中反复被工具链挡住：

| 卡点 | 当时 | 现在怎么解 |
|---|---|---|
| 每次写 4–7KB 内联 JS 造页面 | 表格/页签/弹层的 rule JSON 全靠手写 eval，改一处要重贴整段 | 新增随包分发的 `snippets/mom-lowcode-page.js`：`__lc.savePage/table/tabs/dialog/hourCol/buttons`，只存草稿并回预览地址（不发布） |
| BI 接口偶发 `net::ERR_CONNECTION_RESET` | 没有错误正文，只能人工重发；分不清是 SQL 错还是网关拦 | `fetch` 对连接重置自动重试（GET/HEAD/OPTIONS 默认 1 次，写请求默认 0，`retry:N` 显式开）；失败回执点明「网关/WAF、空串比较、语句过长」 |
| 大 SQL/长脚本只能内联 | `fetch` 的 body、`eval` 的 code 都是命令参数，几 KB 起 | 新增 `bodyFromFile` / `codeFromFile`，从本机文件读 |
| `emulate` 只传宽高直接 `BAD_ARGS` | 必须猜到还要传 `device:"custom"` | 只传 `width/height` 时自动按 `custom` |
| 页面缩放≠100% 时截图黑边/尺寸警告 | 每次手动加 `unit:"css"` | 新增 `unit:"auto"`：缩放≠100% 自动用 css 尺寸 |
| 单选表格点行文字不勾选 | 回执说「已点击」，实际行没选中；要点行首 radio input 才行 | `click` 检测到单选行没变 `current-row` 时，回执直接提示改点行首 radio input / 整行 tr / 查 rowKey |
| 低代码经验只留在会话里 | 下次换个人还得重新摸 | SKILL 新增 §12「MOM 低代码页面（做到可预览）与 BI SQL 雷区」；另建 skill `mom-lowcode-page-preview` |

自测：16 个测试文件全过（`node --test tests/*.test.mjs`，含 fetch 401/超时/批量、skill 解析）；改动文件 `node --check` 通过。
扩展侧（click 提示）需在 `chrome://extensions` 重载扩展并 F5；宿主侧需重启 DSH 后生效。

## 1.28.0 改了什么（一次「生产页面点编辑就卡死」的排查：工具自己被拖垮了 10 次）

任务：查「数据转储 → 编辑」为什么一点整页卡死（页面侧最后确认是前端死循环，另案）。
页面没什么可查的——**排查过程**反而被工具链挡了四道：

| 卡点 | 当时 | 现在怎么解 |
|---|---|---|
| 一条卡住的命令拖垮整个工具 | 页面死循环时，注入 / CDP 命令挂在 SW 里；轮询是 `await handleCommand` 串行的，默认看门狗 90 秒 → 桥侧显示「扩展未连接」，`status` / `logs` 全查不了。10 分钟里掉了 10 次，每次只能人工杀扩展进程 | 看门狗**按动作分级**：页面类 20 秒、导出/流程等长动作按自己的预算（`wait` 按它要求的时长），带 `timeoutMs` 的按「它 + 8 秒」，总上限 90 秒；超时立刻回 `COMMAND_WATCHDOG` 并让轮询复活 |
| 卡死的调试会话挡住后续命令 | 页面卡住后 `Debugger.enable` / `attach` 一直不返回，再操作就报「Another debugger is already attached」 | 看门狗触发时**自动 `detach`** 该标签的 CDP 会话（`detach` 是浏览器层操作，渲染进程卡死也能完成） |
| 最该看证据时 `networkLog` / `logs` 整条超时 | 这两个动作要 `attach + enable` 再逐帧读页面探针；页面一卡，两次都会永远挂着，命令 20 秒后整条超时，什么都拿不到 | attach 给 2.5 秒、探针给 1.5 秒**硬上限**；超时就只回 CDP 缓冲，回执标 `probeUnavailable` / `cdpAttachSkipped` 并提示「页面探针没响应，这次只有 CDP 部分」 |
| 扩展假死只能人工救 | 当时靠「找 `--extension-process` 杀掉」+「开 `chrome-extension://<id>/popup.html` 执行 `chrome.runtime.reload()`」两步手工恢复 | 新增 `action=rescue`：先叫醒（让 Chrome 打开扩展页）→ 不行再硬救（结束扩展进程让它重建）；`hard:false` 只叫醒。走宿主侧，扩展假死时也能执行 |
| 文档没写这类故障 | 只知道「PAGE_BUSY 等 1~2 秒重试」，遇到同步死循环会一直重试 | SKILL 新增 §8.1「页面主线程卡死 / 疑似死循环」：症状、判据、Chrome 158 里能做什么/不能做什么、恢复顺序、生产防呆 |

自测：`node --test tests/*.test.mjs` 16 个文件全过；真机冒烟——把一个标签页 `setTimeout(()=>{while(true){}})` 冻住后，
`networkLog` 4 秒返回 CDP 行（attach 2.5s + 探针 1.5s 到点降级），`eval` 20 秒回 `COMMAND_WATCHDOG`，
之后 `status` 仍显示扩展在线（改动前会掉线一分半以上）。

> 升级注意：`extension/background.js`、`extension/executor.js`、`extension/page.js`（版本号）、`lib/actions.js`、`lib/extra.js`、`lib/index.js`
> 和新增的 `lib/rescue.js` 都有改动 → **重载扩展 + 目标页 F5 + 重启 DSH**（`rescue` 在宿主侧，必须重启 DSH 才会出现）。
> 判据：`diag` 的 `cs.pageVersion` 与 `status` 的扩展版本都是 `1.28.0`。

## 1.27.0 改了什么（一次「MOM 批次追溯页面截图黑边」的复盘）

任务：给间歇生产做一套批次追溯 HTML 页面，验收要 1920 宽的截图。业务 SQL 很快写完，时间全花在**截图尺寸对不上**和**测试页打不开**：

| 卡点 | 当时 | 现在怎么解 |
|---|---|---|
| 截图尺寸不透明 | `clip 1920×1080` 出图 3840×2160，页面只画 2880×1620，右下 25% 黑边；回执只写“大小 981KB”，`detail.width` 仍报 1920 | 截图回执写「CSS 1920×999 / 文件 3840×1998 px · DPR · 页面缩放」；`detail` 同时给 `pixelWidth/pixelHeight/cssWidth/cssHeight/dpr/pageZoom`；文件像素与 CSS 差 >2px 时给黑边警告 |
| 页面缩放叠加 | Windows 显示缩放 + Chrome 页面缩放 75%，`innerWidth=1920 / outerWidth=1440`；`Page.captureScreenshot` 按设备像素出图，paint 按缩放 | 新增 `unit:"css"`：按 clip 的 CSS 尺寸输出；`diag` 打印视口/外框/DPR/页面缩放，缩放≠100% 时提示 |
| `emulate` 假成功 | 报“custom 1920×1080 @1x”，实际 `innerWidth=2560, innerHeight=1440, dpr=0.75`（override 宽高是缩放前数值） | `emulate` 回读 `innerWidth/innerHeight/dpr`，按页面缩放补偿 CSS 尺寸；回执写“请求/实际”；新增 `zoom` 动作改浏览器页面缩放 |
| `query text` 被静默忽略 | `query text:"间歇生产"` 返回 613 个匹配，含 `html/head/script`（`inPageQuery` 只收 selector，默认 `*` 扫全页） | `query` 支持 `text`/`exact`，只回“自己直接写着这段字”的可见元素；排除 script/style/head；文字被拆到子节点时取最深一层 |
| 截图超时/重复页头 | 页面重渲染时 `Page.captureScreenshot` 20 秒不回；一次底部拼出重复页头 | `captureRegion` 超时自动退回“不跨视口”再试一次；视口截图默认 `captureBeyondViewport=false`，减少合成层拼接残影 |
| `blob:` 测试页不可用 | `read` 报 `NO_CONTENT_SCRIPT`，页面内 `fetch('/api/...')` 报 `Failed to fetch`，只能截图 | `open`/`navigate` 对 `blob:`/`file:` 直接预警；SKILL 补「同源页 `document.open/write/close`」配方与 Vue 重渲染注意 |
| 交付图要固定 CSS 尺寸 | 只能拿 3840 图再手工裁/缩 | `screenshot unit:"css"` 直接出 CSS 像素；元素截图/局部裁剪同样支持 |

自测：`tests/page.test.mjs` 新增 `inPageQuery(text/exact/script 排除)`；`tests/extra.test.mjs` 补 emulate 实际视口/尺寸不一致/zoom；`tests/cdp.test.mjs` 补视口截图 `captureBeyondViewport=false`。全部 16 个测试文件通过。

> 升级注意：`extension/page.js`、`extension/executor.js`、`extension/cdp.js`、`lib/actions.js`、`lib/extra.js`、`lib/index.js` 都有改动 →
> **重载扩展 + 目标页 F5 + 重启 DSH**。判据：`diag` 的 `cs.pageVersion` 与 `status` 的扩展版本都是 `1.27.0`。

## 1.26.0 改了什么（「关联指标单选框勾不上」的排查：一半时间花在拿不到弹窗里的组件）

任务：MOM「绩效指标配置 → 新增 → 关联指标」里，弹窗表格的单选框怎么点都不勾。
业务原因很快查清（行的 `id` 全是 null，单选框只回显 `rowKey`），但**查证过程**被工具挡了四道：

| 卡点 | 当时 | 现在怎么解 |
|---|---|---|
| 弹窗是**独立 Vue 应用**（`h-dialog-select` 用 `createApp()` 挂到 body 下的空 div） | `vue` 只认「元素往上最近的实例 / `__vue_app__`」；弹窗 DOM teleport 到 body 后连容器都不是祖先，`vue selector:".el-dialog .el-table"` 直接回「没找到 Vue 组件」；`findKey` 只能搜到主应用的表，最后手写 `__vue_app__` 枚举 + vnode 遍历才拿到 `HSingleTable` 实例 | `vue` 枚举页面上**所有** `__vue_app__` 根一起搜（默认 `scope:"all"`，可传 `current`），`findKey`/`name` 也跨应用；回执写「页面有 N 个 Vue 应用…这次看的是 #i」；新增 `root`/`maxNodes`；找不到时提示「独立挂载的弹窗要用 eval 枚举 `__vue_app__`」 |
| `vue` 回执不写帧、不写遍历规模 | 同页先后两次 `findKey:"clickRow"`，一次 miss 一次命中；回执只有标签页，分不清是查了壳页、搜漏了、还是真没有 | 回执头加 `frame=<id>`（与实际执行帧不一致时直接告警）；写「遍历了 N 个组件实例」；到上限时写「已到上限、可能没搜完」 |
| 组件遍历硬上限 800 | 该页实测 806 个组件实例，正好触顶；再多就悄悄漏 | 上限参数化（默认 1200，最多 20000），触顶要在回执里说 |
| 单选表格的 radio 点不亮 | `check` 失败还是那句「试试 target 指到 input」，可 target 本来就是对的 input；实际是 Element Plus 单选表格的 radio 只回显 `clickRow` | `check` 失败时识别「radio + 在表格里」：若行已 `current-row`，直接说「行选中了但框没变，是回显写法」；并提示「改点整行；点行也不亮就查行的 rowKey 字段」 |
| `outline` 看不到单选框 | Element 把原生 input 设成 `opacity:0`，`isVisible` 一刀切判不可见——17 个 radio 一个都没列出来（回执只写「跳过 150 个」），只能转 `eval` | `opacity:0` 的 radio/checkbox，只要外层 label 可见就列出来；表格里的单选按**行文本**命名，不再是 17 个「(无名称)」 |
| `networkLog` 查不到弹窗接口 | 弹窗早于 page.js 注入就打开并取过数，缓冲里一条都没有；回执只说「去掉 filter 再看」 | 空结果时提示「弹窗可能在注入前就打开了——关掉重开/ F5 后重新操作；也可以直接 `fetch` 打这个接口」 |
| `sourceSearch` 默认只扫 40 个脚本 | 目标 `h-table.js` 在第 41–80 之间，第一次 0 命中，白跑一轮 | 默认 80、上限提到 200 |
| `eval` 大结果静默截断 | 7349 字的树结果只剩 6000，没有任何提示 | 超 6000 字时补「结果共 N 字，要全量加 `saveTo`」 |
| `saveTo` 相对路径落点 | 文件散在 `~/.dsh/chrome/out`、`profiles/desktop`、工作区三处 | SKILL 写明：纯文件名→`out/`；带目录的相对路径→宿主进程目录（profile），**不是会话工作区** |

自测：`tests/extra.test.mjs` 新增第 16 组（多应用/帧号/遍历上限/找不到时的提示）；
`tests/newactions.test.mjs` 修了假 eval 的判别（以前用 `code.includes('scan')` 兜底，vue 源码里新增 `scanned` 后会把 vue 误判成 sourceSearch）。

> 升级注意：`extension/page.js`、`lib/extra.js`、`lib/actions.js`、`lib/index.js` 都有改动 →
> **重载扩展 + 目标页 F5 + 重启 DSH**。判据：`diag` 的 `cs.pageVersion` 与 `status` 的扩展版本都是 `1.26.0`。

## 1.25.1 改了什么（发版后现场验证 findKey，抓到一个老 bug）

1.25.0 的 `findKey` 在 MOM 门户上死活找不到 `searchForm`，回执给的是壳页的 `ElConfigProvider > App`。
查下来不是 findKey 的问题：**`vue` 动作从来没把 `frame` 传给 `eval`**（`sourceSearch` 传了，`vue` 漏了）。
门户的业务页都在 iframe 里，所以 `vue` 一直在**顶层壳页**上找组件——`tree` 也给的是壳页的树。

| 卡点 | 当时 | 现在怎么解 |
|---|---|---|
| `vue` 忽略 `frame` | 传了 `frame:10`，回执却是壳页的组件树；`findKey:"searchForm"` 永远 miss，`pick` 也只能 pick 到壳页的 `elementLocale` | `case 'vue'` 的 `call('eval', …)` 补上 `frame: params.frame`；`vue` 找不到组件 / findKey 未命中且没给 frame 时，直接提示「门户业务页在 iframe 里，先 frames 拿 frameId」 |
| 验证方式 | 差点以为是 `dataOf` 合并没生效 | 现场用「把函数源码抠出来当 snippet 在 frame 里跑」的办法，证明同帧同代码是能命中的——差异只在传输的 frame |

自测：`tests/extra.test.mjs` 第 15 组新增「vue 把 frame 传给 eval」。

> 升级注意：只改了 `lib/extra.js`（+ 版本号）→ **重启 DSH**；扩展代码没变，但版本号抬了，最好顺手在 `chrome://extensions` 刷新 + 目标页 F5。判据：`diag` 的 `cs.pageVersion` 与 `status` 的扩展版本都是 `1.25.1`。

## 1.25.0 改了什么（「报表跳转要带筛选」的排查：被探针 id 撞了一轮）

任务：别的报表要跳到「工艺事件」页，而且落地就得只剩那一条（按编码）。真正花时间的不是业务，
是**工具给的现场信息不够用**：

| 卡点 | 当时有多难受 | 现在怎么解 |
|---|---|---|
| 顶层探针 id 是裸 `p4` | 日志里 `#p4` 其实是**顶层帧**的 `menu_role_tree`；我照它写成 `f4:p4` 去 `networkDetail`，静默拿到 f4 的 `GET /api/v1/bi/weather`，白跑一轮才发现 | 顶层也打成 `#f0:p4`（`probeRid` 一律带帧号）；`networkDetail` 回执写「帧：f0（顶层）· 探针 id f0:p4」；同号探针在别帧也有时列候选并提示「按 f<帧号>:p<n> 重查」 |
| 要改页面筛选状态，只能手写 vnode BFS | `vue` 只能按 DOM/组件名定位；`searchForm` 这种状态挂在 setup() 组件上，而 `dataOf` 只取 `$data`（setup 组件里是空对象），data 键列表和 pick 全是空的。为拿到它，连写两遍 `_vnode.component → subTree` 遍历 | `vue` 新增 `findKey`（按 setupState/$data 键名找组件，回名字+路径+当前值）；`dataOf` 合并 setupState，setup 组件的数据终于看得见 |
| 判断「页面支不支持 URL 参数」要手工 fetch 三层 | html → main.js → page.js，还得自己 grep `GetQueryString`；查完才知道 MOM 的 `HSingleTable` 根本不读 URL 参数 | 新增 `snippets/mom-page-probe.js`：一次给出 URL 参数 / `PAGECODE` / 实际调过的接口 / 根组件 / **page.js 里 `GetQueryString` 的命中**；`references/mom-backend.md` 补 §5.2（怎么判断、为什么 `#POSTDATA` 走不通）和 §10（部署源码在服务器哪、只读怎么看） |

自测：`tests/extra.test.mjs` 增 14（顶层 f0 / 同号跨帧提示）、15（findKey 命中与未命中）；
`tests/schema.test.mjs` 增 1.25.0 四项（探针 id 带帧、`sameIdElsewhere`、`opt.findKey`、schema 有 findKey）。

> 升级注意：`extension/executor.js`、`extension/page.js`、`lib/extra.js`、`lib/index.js` 都有改动 →
> **重载扩展 + 目标页 F5 + 重启 DSH**。判据：`diag` 的 `cs.pageVersion` 与 `status` 的扩展版本都是 `1.25.0`。

## 1.24.0 改了什么（统计 220 个菜单的数据量，被自己的工具磨掉一小时）

任务：把 263 行蓝图功能对到系统菜单，并填每个菜单的主表数据量和首条数据时间。活儿能干完，但过程里
有一半时间花在**跟工具较劲**上，而不是在业务上：

| 卡点 | 当时有多难受 | 现在怎么解 |
|---|---|---|
| 不知道 `eval` 也支持 `saveTo` | 153 条采集结果搬不出浏览器，最后**起了一个本地 HTTP server（127.0.0.1:8799）**让页面 `POST` 落盘。`lib/actions.js` 里其实早就接了 `eval` 的 `saveTo`，超时还会把 `window.__dshChunks` 抢救成 `.partial.json` | `SKILL.md` 新增 **§0.6 长任务**：`eval` + `saveTo` + `__dshChunks` 三件套写清楚；schema 的 `saveTo` 描述补上 eval/value/screenshot |
| `wait time:30` 必然失败 | 宿主超时算的是 `(timeoutMs || 15000) + 8000`，**根本没看 `time`**，`wait time:30` 23 秒就被判 `COMMAND_TIMEOUT`；文档还写着「≤30」 | `lib/actions.js` 按 `time*1000+4000` 给预算；schema 改「≤120」 |
| `PAGE_BUSY` 分不清「跑没跑」 | 采集命令被拒后，两分钟后在 localStorage 里看到了那批结果——**它其实执行了**。于是同一条命令重发 3 遍，每遍 20 秒起 | `executor.js` 注入没抢到主线程时**先等 400ms 重试一次**；错误提示改成「报错不代表没执行，先查结果」 |
| 一个页面的 XHR 里挑不出主列表接口 | 页面先打 `v_bd_dict`、`v_bd_factory_tree` 这些基础接口，同样 `code:0`。第一版按「第一个成功」选，**维修工单选到字典得 2503、设备台账选到设备类别得 640**，返工整轮 | `references/mom-backend.md` 新增 **§5.1**：排除清单 + 优先级 + 四个真实错值对照；配套 `snippets/mom-api.js`、`snippets/mom-menu-stats.js` |
| 探测脚本只能用一次 | 三个脚本（探测/批量/续跑）是现场手写的，刷新页面就没了，换机器更别说 | 插件新增 `snippets/` 目录，首次用到时**自动 seed 到 `~/.dsh/chrome/snippets`**（只补不覆盖，用户改过的优先） |
| 中文请求头直接把请求打死 | `X-Operator: 李民` → `String contains non ISO-8859-1 code point`，报错不说是哪个头，只能自己 `encodeURIComponent` | `lib/extra.js` 的 `fetch`/`replay` 自动编码并点名改过哪些键 |
| 临时标签一个个关 | 批量探测开了 5 个标签，`close` 一次只能关一个 | `close` 支持 `{closeOthers:true}` / `{tabIds:[...]}` |

自测：`tests/actions.test.mjs` 增 wait 预算与 close 批量两项断言。

> 升级注意：`executor.js`、`lib/actions.js`、`lib/extra.js`、`lib/index.js` 都有改动 →
> **重载扩展 + 目标页 F5 + 重启 DSH**。判据：`diag` 的 `cs.pageVersion` 与 `status` 的扩展版本都是 `1.24.0`。

## 1.23.0 改了什么（一次 MOM 指标管理配置带出来的三处误读）

这次在 MOM 门户里连建 2 个数据模型 + 5 条指标，全程跨 5 个业务 iframe。功能都能干，但有三处
「工具给出的信息不够，只能靠猜」的地方，各补一刀：

| 卡点 | 现在怎么解 |
|---|---|
| `eval` 返回字符串时 `pick:"0"` 静默取到**首字符**（`'{"a":1}'` → `{`）。字符串可按下标访问，路径 walk 就真的取到了，看着像命中 | `page.js` 的 pick 只在对象/数组上走路径，命中不到就回 `pickMissed`+`pickKind`；`lib/actions.js` 把它渲染成「pick「0」没命中：结果是 string，字符串不会按下标取（1.23.0 起不再返回首字符）」。`vue` 的 pick（`lib/extra.js`）同样处理 |
| `frames` 里「可见」是隐式的（没后缀=可见）。实测 22 个帧、21 个带「不可见」，唯一能用的那帧只能靠排除法找 | 可见帧显式标 `· ▶可见`；页头给「（可见 N）」；只剩一个可见帧时底部直接点名 `唯一可见帧是 frame=64` |
| `MULTI_MATCH` 候选只是 `0. span「X」（不可见）`，不说是哪个 iframe。门户页 5 个业务 iframe 各带一份同名元素，看不出该传哪个 `frame`，只能改道 eval | 候选前缀加帧标签 `〔iframe-id 或 src 路径〕`；命中跨帧时错误文案补一句「命中跨 N 个帧：…，用 frame=<id> 限定」。selector / text / rowText 三条 MULTI_MATCH 路径都带 |

文档：`SKILL.md` 补四节——**snippets 用法**（`~/.dsh/chrome/snippets/<name>.js` + `eval snippet:"name"`，刷新后重跑一次即可；
以前全文没提，只能从工具 schema 里发现）、**门户标签页切换**（`span.el-tag.iframeTag`、菜单搜索框、F5 后 frameId 与页面内变量全失效）、
**多帧同名元素**（`click/query` 也吃 `frame`，跨帧同名先限定帧）、**配置类任务优先走页面自身 REST 再回 UI 核对**；
`§5` 补「交付文档用图：clip 内容区 + scale 保持 1」。

自测：`tests/actions.test.mjs` 增加 10) 可见帧标记、11) pick 未命中两项断言。

> 升级注意：`page.js`（pick + MULTI_MATCH）、`lib/actions.js`（frames/pick 文案）、`lib/extra.js`（vue pick）都有改动 →
> **重载扩展 + 目标页 F5 + 重启 DSH**。判据：`diag` 里 `cs.pageVersion` 与 `status` 的扩展版本都是 `1.23.0`。

## 1.22.0 改了什么（一次安全与可靠性复查带出来的）

这一版不加新动作，修的是四处「会悄悄做错事」的地方：

| 问题 | 现在怎么解 |
|---|---|
| CDP 只存请求体前 2000 字、URL 前 500 字，却没有任何截断标记；`replay` 会把半截请求当原文再发一次（服务端可能按不完整报文处理，甚至半截写入） | `cdp.js`/`probe.js` 记录原长与 `postDataTruncated`/`urlTruncated`；`replay` 命中截断直接报 `REPLAY_INCOMPLETE`，要真重放必须显式传完整 `body`/`url`；`dryRun` 仍可看，但会标明这是截断版 |
| `fetch` / `networkDetail` / `replay` 三条保存路径各写各的：`fetch` 会把 401 HTML 写进目标 `.json`，还固定说「全量」；截断响应也冒充完整 | 抽出统一的 `saveResponseBody`：错误页另存 `.err.html`、截断另存 `.partial.txt`，目标文件不覆盖；落盘改为临时文件 + 原子改名；回执只对真正完整的响应说「完整」 |
| 页面 `fetch` 只要响应像 JSON 就解析并整包回传，绕过了 `maxChars`；大响应会把 `/result` 撑过桥的 8MB 上限，表现成「浏览器成功、工具超时」 | 只有显式 `json:true`/`shape:true` 才解析；单个 JSON 超过 300KB 不回传（标 `jsonOmitted` + 原大小），要全文用 `saveTo`；`shape` 在宿主侧从正文解析，正文被截断就明确说看不到 |
| 桥每 6 秒把同一条命令重新入队，超时只删等待槽、不删队列副本；长命令会堆一串副本，SW 重启后去重表丢失还可能把写操作再执行一遍 | 新增 `/ack` 投递确认；已投递的命令不再重投；重投只针对「从没交到 poll 手里」的命令且最多 3 次；超时/回执都清掉队列副本，错误里标明「已投递/已确认/结果未知」 |

文档：`SKILL.md` 增加「高危与低频动作」（storage/cookies/upload/cdp/login/sites 等）；`replay` 截断守卫与 `REPLAY_INCOMPLETE` 进错误码表；`full-1.15.0.md` 标注为历史文档；README/INSTALL 修正「不额外保存密码」「只验证 18765」「不需要外网」三处表述，并补「所有网站」权限步骤；`vue-call.md` 修掉字面量 `\n-`；BUILD 不再建议 `git add -A`，推送标注人工确认。

> 升级注意：`cdp.js`、`probe.js`、`executor.js`、`page.js`、`background.js` 与 `lib/` 都有改动 → **重载扩展 + 目标页 F5 + 重启 DSH**。判据：`diag` 里 `cs.pageVersion` 与 `status` 的扩展版本都是 `1.22.0`。

## 1.21.0 改了什么（一次 ESB 退库接口 `socket hang up` 排查带出来的）

2026-11-30 查「维修工单备品备件退库提交，接口报 RequestError: socket hang up」：结论很快（流程把上一跳响应头当成本次请求头，`Content-Length` 比报文大 → 服务端等 60s 断开），但取证路上被工具本身拖了好几轮。

| 卡点 | 现在怎么解 |
|---|---|
| `networkLog` 行首时间其实是**请求发起**时刻，回执不显示耗时；15s 的网关超时和"立即 404"看起来一模一样，因此误判过一轮 | 行尾加 `1234ms`（慢请求/4xx 才显示）；CDP 侧补 `Network.loadingFinished/loadingFailed` 记 `ms`/`endedAt`；`networkDetail` 明写「耗时/起/止」 |
| 探针行 id `p34` 是**每帧独立编号**，`networkDetail({requestId:"p34"})` 静默取到 f102 的同号请求（查 f101 的退库接口却拿到 f102 的 `GET /flow/nodes`） | 探针行带跨帧唯一 id `f101:p34`（回执也这么显示）；`requestId` 三种写法都认；同名 id 落多帧且没指定帧时报 `MULTI_MATCH` 并列出候选，不再猜 |
| 探针默认不记响应体，而 4xx 的正文（nginx 的 `Invalid JSON data`、网关 404 HTML）恰恰是答案；"设了 `__dshProbeRespLimit` 再复现一次"在生产环境不敢做 | **4xx/5xx 自动记前 2000 字**（标 `bodyAuto`）；200 仍默认不记 |
| `sourceSearch` 忽略 `frame` 参数：在 Node-RED 那个 iframe 里搜，扫的却是顶层门户的 28 个脚本，永远 0 命中 | `frame` 真正传下去，回执写明"在哪个帧搜的/没传 frame 就在主帧" |
| `sourceSearch` 候选按加载顺序取前 40 个，前 40 个几乎全是 vendor，真正的懒加载组件（`repair-part-in-table.js`）排到 50 名开外 | 业务脚本优先、vendor 靠后；候选超出上限时回执列出"还有哪些没扫"，提示加 `maxFiles`/传 `scripts` |
| `unique`/`collapse` 把 15:23:46 和 15:26:30 两次提交并成 `×2`，只留最后一条时间，差点当成重复请求 | 折叠时带上首尾时刻 `×2（15:23:46 / 15:26:30）` |
| `frames` 把 URL 一刀切 120 字，三个业务 iframe 长得一模一样 | 保留完整 path，只压 query |
| `saveTo:"dsh-work/x.json"` 落到**宿主进程目录**（profile 下），不是会话工作区，回执不说基准 | 文档改正；相对路径的落盘回执追加「按宿主进程目录解析：<dir>」 |

文档：`references/mom-backend.md` 新增「`GET /flow/flows` 一次导出全部流程 + 改前改后 diff」、debug 面板只能拿到文本（取不到原始 message 对象）、画布节点是 SVG 不要硬点、**switch 节点 `checkall` 的互斥陷阱**（`eq success` + `neq error` 会导致成功双发、失败永不响应），以及**裸 socket 探测**整节（浏览器改不了 `Content-Length`/`Host`，四个对照实验直接量出「声明长度偏大 → 整 60s 无响应」）。

> 升级注意：`probe.js`、`cdp.js`、`executor.js`、`page.js` 都有改动 → **重载扩展 + 目标页 F5 + 重启 DSH**。判据：`diag` 里 `cs.pageVersion` 与 `status` 的扩展版本都是 `1.21.0`。探针 `version` 4→5。

## 1.20.2 改了什么（回执文案说错截断原因）

`replay` / `networkDetail` 不带 `saveTo` 时只给响应体预览，回执却写「超过 2MB 已截断」——实测 15491 字的响应也这么显示，等于把「预览窗口小」说成「响应太大」。

- 抽出 `bodyBrief()`：真超过 2MB 才说 2MB；否则说「回执只给前 N 字（要全文：saveTo 落盘或 maxChars:0）」；
- `networkDetail` 与 `replay` 的落盘/预览四条回执都用它；补 2 组自测（15KB 不说 2MB、真超 2MB 才说）。

> 升级注意：只动 `lib/`。重启 DSH 生效（`page.js` 版本号跟随发布号，会提示 F5）。

## 1.20.1 改了什么（1.20.0 的自摆乌龙）

`1.20.0` 的文档写了「`replay` 也接受 `authFrom`」，实现里却只有 `fetch` 有。当时「实测 200」是误判：重放恰好命中 CDP 抓到的原请求，它自带 `Authorization`，跟 `authFrom` 没关系；换成探针行（凭据被打码）立刻 401。

- `authFrom` 抽成 `resolveAuthFrom()`，`fetch` 与 `replay` 共用：令牌从页面 `localStorage` 取、拼成 `Bearer <token>`、合并进请求头（不覆盖其它头，大小写不敏感由扩展侧处理）；
- `replay` 回执加一行「已按 authFrom … 取令牌」，不回显令牌；取不到令牌时直接报错、不发请求；
- 补 3 组自测：令牌真的合并进 `headers.authorization`、回执不泄露令牌、令牌为空时不发请求。

> 升级注意：只动 `lib/`。重启 DSH 生效（扩展没改，不必重载；`page.js` 版本号跟随发布号，会提示 F5）。

## 1.20.0 改了什么（一次 MOM 审批流「所有人必须同意」排查带出来的）

2026-11-27 查「审批流配了所有人必须同意，一人同意就结束」：配置侧只花了几分钟，剩下时间全耗在 iframe 与取证上——用户说「三个界面都开着」而 `tabs` 只有两个；审批页在 `display:none` 的 iframe 里；点完「同意」页面跳转、旧 frameId 立刻失效；重放模板接口时 401 错误页还盖掉了刚抓的 JSON。

| 卡点 | 现在怎么解 |
|---|---|
| 提交审批后 iframe 导航走了，再对旧 frameId 操作报 `INJECT_FAILED`「这个页面不让注入扩展脚本」，排查方向被带到 CSP | executor 认 Chrome 的 `No frame with id ...` 原文，改报 `FRAME_STALE`，并说明「iframe 跳转后 frameId 会变，先 `frames`」 |
| `replay` 没带凭据 → 401，网关 HTML 被写进指定的 `.json`，回执还写「已落盘（全量）」 | 失败响应（≥400 或 HTML 错误页）另存为 `xxx.err.html`，目标文件不覆盖；401 回执直接给 `authFrom` 提示 |
| `saveTo` 批量抓 22 个同 URL、不同 body 的模板，文件名只有 `01_/02_…`，只能按顺序反推 | `fetch` 加 `nameFrom:"字段名"`（如 `wftmpCode`）→ `01_F20261001111114225.json`；取不到值时回落 URL 命名并在回执说明 |
| `read frame=173` 实际读的是子帧 175，回执看不出来，容易张冠李戴 | `read` 自动下沉时回执写明「自动下沉到 iframe「标题」+ src」，并提示你传的 frame 不是它 |
| `outline` 对 `display:none` 的 iframe 列 0 个元素，只写「跳过 N 个隐藏」，不给下一步 | 全部隐藏时回执直接给打法：`eval` 帧内 `.click()`，提交后回查 `networkLog` |
| 文档没写「多个界面 = 一个壳页多个 iframe」「隐藏 iframe 怎么点」 | `SKILL.md` §0/§3/§4/§8 补齐；新增 `references/mom-workflow.md`（模板/任务/审批详情接口、`step_sts`/`task_sts` 语义、多人审批是否生效的三步判据）；`replay` 的 `authFrom` 当时只写了文档，1.20.1 才补实现 |

> 升级注意：`executor.js` 与 `page.js`（版本号）有改动，`lib/` 也有 —— 重载扩展 + 目标页 F5 **且**重启 DSH。判据：`diag` 里 `cs.pageVersion` 和 `status` 的扩展版本都是 `1.20.0`。

## 1.19.0 改了什么（一次维修工单退库接口排查带出来的）

2026-11-26 顺着「维修工单退库提交报缺少必要参数」排查时，真正拖时间的是取证工具本身：

| 卡点 | 现在怎么解 |
|---|---|
| `networkDetail` 传 `filter + index` 取到的是整个缓冲倒数第 N 条，候选却按 filter 算，照着候选下标选会落到隔壁接口（连踩 3 次） | index 统一为「filter 命中集合里倒数第 N 条」，候选 index 可直接回传；无 filter 时行为不变 |
| 报错发生在 CDP 挂上之前，探针行没有 id，既抢不过 CDP 也指不中 | 探针行分配 `pN` id；`networkDetail({requestId:"p12"})`、`source:"probe"`、`replay` 都能精确取到 |
| 探针只记请求体，要看「接口返回了什么」只能重新点一次提交（还多建了一张单） | 加 opt-in：页面里 `window.__dshProbeRespLimit = 2000` 才记响应体前 N 字，默认仍不记 |
| `fetch` 带 `saveTo` 就强解 JSON，拉 `.js`/`.html` 必刷「解析失败」 | 页面侧按 content-type/首字符嗅探；只有显式 `json:true` 才把解析失败当错误 |
| 网关 15s 超时返回 404 HTML，回执不提示，误判成「接口不存在」 | `fetch`/`networkDetail` 对 4xx + text/html 追加网关超时提示 |
| `networkLog` 时间戳只到秒，同秒多次提交分不清；pending 显示 `…` | 时间戳带毫秒；pending 明示 |
| `sourceSearch` 只报「28/28 个脚本」，0 命中时不知道扫了谁；懒加载的模块搜不到 | 回执列出扫过的文件；新增 `scripts:[...]` 显式指定，支持相对路径 |

> 升级注意：`cdp.js`/`probe.js`/`executor.js`/`page.js` 与 `lib/` 都有改动 —— 重载扩展 + 目标页 F5 **且**重启 DSH 才全部生效。判据：`diag` 里 `cs.pageVersion` 和 `status` 的扩展版本都是 `1.19.0`。

## 1.18.0 改了什么（把文档收进插件）

之前工具在插件里、文档在 `~/.dsh/skills/chrome`，两份东西：换机器、升级插件、或者只是忘了同步，工具和配方就会对不上。现在：

- 插件自带 `SKILL.md` + `references/`，`apply()` 时用 `ctx.skills.registerProvider` 注册成 skill「chrome」，`resourceBase` 指向插件目录，`references/xxx.md` 直接可读；
- rank 取 350（filesystem 的 user 根是 400、bundled 是 600，越小越优先），所以插件这份是唯一权威，`~/.dsh/skills/chrome` 可以删掉；
- 调用提示：第一次调用成功、以及每次失败时，回执末尾加一行「先读 skill「chrome」」，其余时候不掺噪音；
- 文档改动现在只改插件里的文件，版本跟 `package.json` / `manifest.json` / `page.js` 一起走；
- 顺手修了热重载的僵尸桥：bundle 关→开时上一实例的桥没停，还占着 18765，扩展继续轮询它、新实例被挤到 18766，表现是「桥起来了但扩展未连接」。现在桥登记在 `globalThis` 的在册表里，新实例启动前先把旧的停掉。

> 升级注意：只动了 `lib/`，扩展代码没变；重启 DSH 生效（扩展不必重装）。

## 1.17.0 改了什么（一次 MOM 投料量追溯带出来的）

顺着「工单确认弹窗 2750.7493 是怎么来的」查数据链时，真正费时的都是「取证工具不好用」：

| 卡点 | 现在怎么解 |
|---|---|
| 一次批量抓 5 个 MOM 接口，每个接口 `moduleCode` 不同，只能拆成 3 次调用（还先吃了一次「未授权」） | `fetch` 加 `headersList`：与 `urls` 一一对应，逐条合并到基础 `headers` |
| `networkDetail` 的 `filter` 是子串匹配，`routeActivity/query` 命中了 `queryActivityInfo`，差点拿错接口 | 加 `match:"path"`（忽略 query 的路径相等）/ `"regex"`；命中多条时回候选清单 + `index` |
| `networkDetail` 响应体只回前 1500 字、不能落盘；`replay` 拿到 4281 字也被截到 2000，只能改用 `fetch` 手拼 body+headers 再请求一遍 | 两者都支持 `saveTo`（全文，上限 2MB）；`replay` 用探针记的截断请求体时显式告警 |
| 落盘 JSON 是单行几千字，`read` 每行只回 2000 字，得再写脚本才能看 | `.json` 落盘自动缩进 2 空格（`pretty:false` 可关；`.txt` 保持原样） |

> 升级注意：`page.js`/`cdp.js`/`executor.js` 与 `lib/` 都有改动 —— 重载扩展 + 目标页 F5 **且**重启 DSH 才全部生效。

## 1.16.0 改了什么（一次 MOM 模块文档任务带出来的）

做绩效/指标/成本三套文档时，真正卡住的是「以为成功了其实没有」和「参数写了不生效」：

| 卡点 | 现在怎么解 |
|---|---|
| `screenshot` 传 `saveTo` 被静默忽略，图片还是落 `shots/` | `screenshot` 接上 `saveTo`，与 pdf/mhtml 一致：给路径按路径写 |
| `fetch` 的 `body` 传 JSON 字符串，服务端回 415（缺 Content-Type） | 字符串体若像 JSON 自动补 `application/json`；对象体行为不变 |
| 点 `disabled` 的「编辑」按钮，回执照写「已点击」，页面毫无反应 | 命中 disabled/aria-disabled（含祖先）直接回 `ELEMENT_DISABLED` + 前置条件提示；要硬点传 `force:true` |
| `rowText` 命中多行时提示「加 index」，但 `index` 对 rowText 无效 | `rowText` 支持 `index`（click 与 check 两处），文案同步 |
| Element 弹窗没有可点入口，`vue` 只能看不能调 | `vue` 加 `call`/`args`/`name`，走 `exposed` → `setupState` → `ctx` → Vue2 methods；按组件名定位 |
| SKILL.md 59KB，每个任务都要整读 | 主文件压到 ~90 行（决策树 + 高频配方），细节拆到 `references/{mom-backend,vue-call,screenshot-save,tables-dialogs}.md`，旧全文留 `references/full-1.15.0.md` |

> `vue` 另外修了两处：Vue3 生产构建常见只有 `__vue_app__`（没有 `__vueParentComponent`），已退回 `app._instance`；组件树改为沿 vnode.children 递归，能找到深处的 HFormDialog/SubTable。

> 升级注意：`page.js` 与 `lib/` 都有改动 —— 重载扩展 + 目标页 F5 **且**重启 DSH 才全部生效。

## 1.15.0 改了什么（一次 17 个接口的文档任务带出来的）

把一套 Node-RED 接口台账整理成交付文档时，真正拖时间的不是读写页面，而是「批量」和「找东西」：

| 卡点 | 现在怎么解 |
|---|---|
| 17 条流程定义要分 3 次 `eval`，还得手写 `slice(0,6)` 分批 | `fetch` 支持 `urls:[…]` + `saveToDir`：一条命令抓完，一个 URL 一个文件，失败的继续抓 |
| 每批回执都带 800 字代码 + 2.8 万字预览，落盘等于白落 | `saveTo`/`saveToDir` 存在时自动 `quiet`（代码与预览都不回显，`quiet:false` 可强制） |
| 为了知道接口有哪些字段，得把整份 JSON 读进上下文 | `fetch` 加 `shape:true`：只回「字段 + 类型」结构树，不带任何值 |
| 17 行的台账表 `read` 出来是「一格一行」，一屏半全是噪音 | `read` 加 `tables:"rows"`：表格按「一行一条记录」展开，表头单独一行 |
| `networkLog` 里心跳/轮询刷屏，看不出「一共调了哪些接口」 | 加 `unique:true`：按 `method+url` 去重只留最后一次，`×N` 是次数 |
| `click text:"接口管理"` 点成了「首页」——两个同名入口，旧逻辑顺着 DOM 挑了一个 | 只在命中集合内部下沉；多个候选回 `MULTI_MATCH` + 候选清单，用 `index` / `exact:true` 定死 |
| 二级菜单「接口管理」在 `outline` 里完全查不到，只能猜父菜单 | 回执提示「另有 N 个可交互元素在折叠菜单里」并给出该展开的父菜单名 |

## 1.14.0 改了什么（一次接口备份任务带出来的）

连续备份几十个页面时，暴露的都是「重复劳动」和「信息误导」：

| 卡点 | 现在怎么解 |
|---|---|
| 同一段 40 行导出脚本每批手打一遍，改一处漏一处 | `eval` 支持 `snippet`：脚本放 `~/.dsh/chrome/snippets/<name>.js`，`vars` 替换 `{{key}}`，`snippet:"?"` 列清单 |
| 46 条要点 ~105 秒，超过 90 秒看门狗就全丢，只能盲拆批次 | 单条命令超过 60 秒时回执提示实际上限；长任务把结果写 `window.__dshChunks`，超时后自动抢救成 `<saveTo>.partial.json` |
| 每个要鉴权的接口都得先 eval 读 token 再拼头，否则 openresty 401 | `fetch` 加 `authFrom`：从页面 localStorage 取令牌自动加 `authorization` 头，值不回显 |
| `status` 说「页面脚本是旧版，按 F5」，但其实是扩展比页面旧，F5 没用 | 版本比较改成分方向：页面旧 → F5；扩展旧 → 重载扩展 |
| `navigate` 到 `#flow/<id>` 回执「已到达」，但 Node-RED 根本没切画布 | 只改 hash 时标 `hashOnly` 并提示「页面没重载，视图是否切换看前端路由」 |
| `saveTo:"flows.json"` 落成 `flows.json.txt`，每次要回头确认真实文件名 | 已有已知扩展名就原样落，只有完全没扩展名时才补 |

## 1.13.0 改了什么（一次 Node-RED 流程引擎排查带出来的）

排查「包装产成品入库3-在用」的接口设计能不能找回旧版时，工具侧暴露了五个卡点：

| 卡点 | 现在怎么解 |
|---|---|
| 拿一份 159KB 的 `flows.json` 只能 `eval` + 手写 `fetch` + 手动切片，一次会话写了近 10 次 eval | 新增 `fetch`：页面上下文发请求（cookie 自动带），回执给状态码/全量长度/预览，`saveTo` 强制取全量并落盘；`json:true` 顺带解析 |
| `GET /api/v1/...` 连吃 5 个 openresty 401，没人提示「token 在 localStorage、接口只收 POST」 | `fetch`/`eval` 看到 401 追加鉴权提示：先 `networkDetail` 看页面自己的请求头，token 在 `*_token`，别急着换接口 |
| 同一条 `eval` 在 `frame:39` 上偶发 `RED is not defined`，回执只写「标签 + 世界」，看不出跑在哪个帧 | 回执标 `frame=39`；扩展把 `execFrameId` 带回来，帧不一致直接打 `⚠️ 请求 frame=39，实际在 frame=0 执行` |
| 每次 eval 都回显 300 字代码，30 次调用把上下文塞满重复代码 | `eval` 支持 `quiet:true`，只给结果 |
| `history` 查 iframe 里的业务页永远 0 条（Chrome 只记顶层导航） | 0 条时直接说明原因并给替代入口（`frames` / `tabs`） |

## 1.11.1 改了什么（一次 LIMS 数据权限排查带出来的）

排查「检验报告查询页：手动报检有子表、自动报检没有；管理员两类都有」时，卡点全在"看得见什么"上：

| 卡点 | 现在怎么解 |
|---|---|
| 结论由**请求头**决定（`moduleCode`/`X-Function-Code` 在，后端才挂数据权限），但探针只记请求体、CDP 只记挂上之后的请求 | `probe.js` 记录请求头（`authorization`/`cookie` 一律不落地，Bearer/JWT 打成 `***`）；`networkLog` 行尾打 `⚑ moduleCode=...`；`networkDetail` 回落探针时也列头 |
| 想验证「同样的请求我发一遍是什么结果」只能手写 fetch 补头 | 新增 `replay`：按抓到的那条原样重发，`headers`/`dropHeaders`/`body`/`method` 可覆盖，`dryRun` 只看不发；走页面 fetch（cookie 自动带，`netBlock` 规则照样生效） |
| 照 SKILL.md 的 Vue 配方裸递归 vnode 树，指数爆炸把主线程占死，`abort` 也送不进去，只能 F5 | `abort` 增加 `hard:true`：走 CDP `Runtime.terminateExecution` 直接终止；协作式取消送不进去时自动回落硬停；SKILL.md 配方加 `seen`/限深 |
| 大结果 eval 之后扩展 SW 被回收，回执却说「Chrome 多半被关了/崩了」 | 离线文案区分两种情况并给出唤醒办法（点扩展图标/刷新标签页） |
| 同一条请求在 `networkLog` 里出现两行（CDP 行没 frameId，导致去重 key 不同） | `mergeNetworkRows`：两边都有 frameId 才比帧，否则按 2 秒时间窗去重 |


## 1.11.0 改了什么（一次生产环境排查带出来的）

排查「流程设计器里改了业务角色，保存后重新进入又变回去」时，插件有四处直接不够用：

| 卡点 | 现在怎么解 |
|---|---|
| 页面 CSP 禁 `unsafe-eval`，`eval` 两个世界都被挡，只能绕到父页面跨窗口读 iframe | `eval` 命中 `EVAL_CSP_BLOCKED` 自动改用 DevTools 的 `Runtime.evaluate`（不受页面 CSP 约束），回执标 `via:"cdp"`；子 frame 也能按 frameId 找到执行上下文 |
| `networkLog` 只读主帧探针，iframe 里的接口一条看不到 | `readProbeAll()` 逐帧读 `__dshProbe` 并按 frameId 聚合；`networkLog` 支持 `frame` 过滤，`networkClear` 连各帧一起清 |
| 探针只记 URL/状态，要看提交内容只能自己 patch XHR | `probe.js` 记录 POST/PUT 请求体（默认截断 1.2KB，`window.__dshProbeBodyLimit` 可关）；`networkDetail` 在 CDP 没有记录时回落到探针并给出 `postData` |
| 为了看保存请求，得手写补丁 abort —— 补丁没生效就是真写库 | 新增 `netBlock` 动作：`op:set` 装 URL 规则，`block` 模式只登记不发送（XHR 派发 error/loadend，fetch reject），`dryRun` 拦所有非 GET，`op:hits` 取记录，`op:off` 解除 |
| 排查完要 grep 页面 JS，`saveTo` 落在 `~/.dsh/chrome/out/`，沙箱是 workspace-write 时读不回来 | `saveTo` 支持绝对路径 / `./相对路径` / `~/`，父目录自动建；纯文件名仍是老行为 |
| 组件内部状态要手写两遍 vnode 遍历，第一遍还找错了入口（`app._instance` 是 null） | SKILL.md 增加「Vue 3 页面探查配方」（`#app._vnode.component` 入口、组件树遍历、`setupState`/`exposed`） |
| Element Plus 的 popper teleport 到 body，同 class 的浮层有好几个，`click` 报 MULTI_MATCH | 定位器加兜底：命中多个且**恰好一个可见**时自动选它（`autoVisible:true`），两个以上可见仍然报错并标注「(不可见)」 |



## 1.9.0 改了什么（壳页 + iframe 时代）

这一轮的主要驱动是「门户壳页 + 业务 iframe」类系统：顶层只有菜单，正文和表格全在 iframe 里，旧版 `read` 只回 116 字菜单、`check` 报 `NOT_FOUND`，排查全靠手写 `eval`。

### 同源 iframe 跨帧

- `read` / `query` / `click` / `type` / `check` / `outline` / `isChecked` / `select` / `value` / `extract` / `snapshot` / `wait` / `focus` / `rect` / `scroll` 全部接入 `S.docs()`：同源 iframe 的 `document` 一起查，跨域帧跳过（读不到，不报错）。
- `read` 不带 `selector` 时，如果顶层正文少得可疑（< 300 字），自动下沉到「可见且正文最长」的同源 iframe，回执带 `frame:{auto:true,src}`。隐藏的 iframe（`display:none`）不会被选中。
- 找不到元素时，错误信息会列出同源 iframe 清单；要精确指定就先 `action=frames` 看 `frameId`，再加 `frame:<id>`。
- 新增 `frames` 动作：每个帧的 `frameId` / 父帧 / 地址 / 标题 / 正文长度 / 可视尺寸 / 是否可见。`frameId` 就是 `frame` 参数。
- 新增 `rows` 动作：大表格一行一条，带 `ref` + 行文本 + 勾选态 + 所属 iframe，比 `outline` 的「另有同类元素」清楚；`ref`（如 `r3`）可直接给 `click`/`check`。

### 页面探针（CDP 挂上之前的证据）

- 新增 `extension/probe.js`，`document_start` 以 MAIN world 注入，hook `fetch` / XHR / `console` / 未捕获异常 / unhandledrejection，每个帧留最近 200 条（只记元数据：方法/URL/状态/耗时/`mime`/`length`，不记响应体）。
- `networkLog` / `logs` 在 CDP 缓冲为空或不全时，通过 MAIN world 读探针补齐；回执带 `source: "probe" | "mixed"`，行上带 `via:"probe"`。
- 合并去重按「CDP 最早记录时刻」划界：早于它的探针记录一律保留（同一接口的多次轮询不再被同 key 吞掉），只有与 CDP 同期才按 `method|url|status` 去重。
- `networkClear` 现在连探针缓冲一起清（回执带 `probeCleared`），否则下次 `networkLog` 又把刚清掉的记录捞回来。

### 安全与正确性

- **`tabId` 严格匹配**：显式传入不存在的 `tabId` 直接报 `TAB_NOT_FOUND`，不再静默回落到当前活动标签（以前写操作可能打到别的页面）。
- 新增 `sticky:true`：沿用上一次操作过的标签，多标签排查时不用每次带 `tabId`（注意：`lastTabId` 是 SW 内存态，SW 被回收后失效）。
- `check` 点击优先落到原生 `input`（Element Plus 隐藏 input 才会触发 `change`），回执加 `inputChecked`；DOM 状态与原生 `input.checked` 不一致时给 `modelWarning`（「只是样式变了、业务模型没收到」）。
- `eval` 返回值超过 `maxChars` 时改为**深度裁剪**（字符串截断、容器递归），返回仍是合法可解析的 JSON，不再切出半个键值对；极端嵌套才退化为字符串预览并标注不可解析。

### 版本与维护

- 版本号收敛：`executor.js` 的 `EXT_VERSION` 和 `cdp.js` 的 `VERSION` 改为从 `chrome.runtime.getManifest().version` 读取，不再手写；页面世界拿不到 manifest，`page.js` 的 `PAGE_VERSION` 仍是常量（升级时与 `manifest.json` 同步）。
- 删除 `extension-standalone/`（1.8.1 的旧分发副本，与 `extension/` 重复且不被任何配置引用）。

## 1.7.0 改了什么（第二轮省 token，按实测数据砍）

在必应首页实测：`read` 一条 **2914 字符**、`outline` 一条 **2839 字符**。拆开看，大头不是正文：

| 来源 | 实测 | 处理 |
|---|---|---|
| `read` 的按钮块（CSS 全路径，平均 158 字符/行） | 1293 字符 | 默认不再输出；`sections:"all"` 才给，且路径压到 3 层 / 60 字符 |
| `read` 的链接块（URL 编码中文） | 813 字符 | 同上；href 只留 `path?参数名` |
| `outline` 的 11 行超长 href | ~1100 字符 | `shortHref`：同站只留路径 + 前两个参数名，上限 50 字符 |
| `outline` 的 menuitem 与 link 同入口 | 5 行 | 同名时跳过 menuitem（link/button 更能点） |
| 每行 `[e1] button "登录"` | 43 行 × 4 字符 | 紧凑成 `e1 button 登录`；`✓/✗` 代替「(已选中)」 |
| 尾部那句「接下来直接用 ref…」 | 95 字符 | 删掉（SKILL.md 里已有） |
| 每次调用都写「（已记录：C:\…jsonl）」 | 85 字符 | 压成「（log 2026-11-17.jsonl）」，约 27 字符 |

预计：`outline` 2839 → ~1340（-53%），`read` 2914 → ~760（-74%），每次调用另有 ~58 字符固定开销。真实数字在下次真机量。
## 1.6.0 改了什么（省 token 四刀，真做完版）

1. **动作后自动回传增量 Diff**。`click` / `type` / `check` / `press` 成功后在回执里附一行「【页面变化】+2 button「确认」；-1 dialog「保存成功」」，基线是上一次 outline 的**全部可见交互元素**（不是列出来的那几行，否则折叠掉的会被当成新增）。模型点完就知道页面变了什么，省掉「再调一次 outline 看结果」的一整轮上下文。
2. **`outline` 支持 `selector` 作用域 + 同类折叠**。只看 `#panel` / `.el-dialog` 里的元素；同父同 role 同名超过 3 个折叠成一行「另有同类元素，用 rowText 定位」。大后台从 60 行压到十几行。
3. **无字图标按钮补盲**。名字依次从 `aria-label` → `aria-labelledby` → `svg > title` → `label` → placeholder/name/id 取，纯图标按钮不再叫「(无名称)」。
4. **工具 Schema 瘦身 41%**：`PARAMETERS` 从 13831 字符压到 8142（长解释挪进 `SKILL.md`，只留短语义），工具总描述从 495 字符压到 ~120。每轮对话少付这段过路费。

1.5.0 只是半成品（`outline` 里一句坏 delta + 没压 schema），1.6.0 才算真的落地（当时 263 项自测）。
## 1.4.0 改了什么（对标 Playwright MCP / Chrome DevTools MCP）

翻了 [Playwright MCP](https://github.com/microsoft/playwright-mcp)、[Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp)、[Stagehand](https://github.com/browserbase/stagehand) 的工具面，挑四样本机真用得上的补进来：

1. **`networkDetail`**：看某条请求的请求头 / 请求体 / 响应头 / 响应体（`Network.getResponseBody`）。`networkLog` 只给「谁、什么状态」，排查内网接口必须看载荷。可传 `requestId` / `index`（倒数第几条）/ `filter`。
2. **`storage`**：读写页面 `localStorage` / `sessionStorage`（list/get/set/remove/clear）。内网系统把 token 放在 localStorage 里比 cookie 还常见；默认只给 key 和长度，`showValues:true` 才回真值。
3. **`hover`**：真实 `mouseMoved`（两次，第二次算稳定），专门对付只在 `:hover` 下出现的菜单/提示。
4. **`highlight`**：给元素画红框（`clear:true` 清掉），纯视觉、不改数据——人看屏幕时能一眼知道模型在说哪个元素。
5. 顺手补了 `wait` 的两档：`textGone`（等提示消失）和 `time`（纯等 N 秒，最多 30）。

没跟的：Playwright 的坐标级 vision 工具（人家这套不需要）、网络 mock/route（风险大、本地用得少）、trace/video 录制（这台机器 2 核，录了也没人看）。

## 1.3.3 / 1.3.4 改了什么

真机最后一轮补的两处：

1. **聚焦/拖拽失败要带原始错误码**（1.3.3）。`press` 传过期 `ref` 以前会退化成 `COMMAND_FAILED`，现在原样回 `REF_STALE`＋「重新 outline」的建议；`drag` 的端点解析同理。
2. **截图格式真的透传到 CDP**（1.3.4）。`format:"jpeg"` 之前被 `capture()` 吞掉，出来还是 PNG；现在 `format`/`quality` 一路传到 `Page.captureScreenshot`，落盘扩展名跟着实际格式走（`.jpg`）。

### 一定要知道的坑：Chrome 会缓存扩展的 SW 脚本

改完扩展代码、重启 Chrome，`manifest` 版本是新的、**跑的却是旧代码**（实测：`pageVersion` 卡在上一版、`Emulation.enable` 还在报错）。原因是 profile 里的 Service Worker / V8 代码缓存。

换扩展代码后，重启 Chrome 前清一次：

```powershell
Remove-Item "$env:LOCALAPPDATA\Google\Chrome\User Data\Default\Service Worker" -Recurse -Force
Remove-Item "$env:LOCALAPPDATA\Google\Chrome\User Data\Default\Code Cache\js" -Recurse -Force
```

验证是否真的换了：`chrome` 工具 `status` 看「页面脚本版本」，或 `/cmd` 发 `ping` 看 `pageVersion`——它跟着 SW 里的 `page.js` 走，不是 manifest。

## 1.3.2 改了什么

真机第二轮又揪出四个：

1. **截图整条换成 CDP**。`chrome.tabs.captureVisibleTab` 在本机直接报 `Failed to capture tab: image readback failed`（窗口被别的窗口压住/GPU 回读失败），而且必须把窗口抢到最前。现在 `capture()` 先走 `Page.captureScreenshot`：元素 → 文档坐标 clip、`clip` 参数原样、`scale` 交给 CDP 的 `clip.scale`；截之前 `Page.bringToFront`（**实测：标签被遮住时 captureScreenshot 会永远不返回**）。`captureVisibleTab` 只剩 CDP 不可用时的兜底，回执标 `via`。
2. **MHTML 是文本不是 base64**。`Page.captureSnapshot` 回的是 MHTML 明文（quoted-printable），之前当 base64 解码写盘，结果是 49 字节乱码。现在按 UTF-8 写。
3. **`Emulation.enable` 根本不存在**（`-32601 Emulation.enable wasn't found`）。`enableDomains` 现在把「没有 enable 方法的域」当已就绪；`emulate` 只开 Page/Network。
4. **地址一样 ≠ 页面还在**。服务器挂掉后标签停在错误页，地址栏还是原 URL，`navigate` 会误判「已到达（同文档）」。现在先跑一次注入探针（`documentAlive`）：错误页注入被拒（`showing error page`）就真去重新导航。

另外：截图文件名跟着实际格式走（jpeg → `.jpg`），不再一律 `.png`。

## 1.3.1 改了什么

真机第一次跑就撞上了：整页截图那条 `Page.captureScreenshot` 没有超时，协议不回话 → `await` 永远悬着 → SW 没有 `chrome.*` 活动被空闲回收 → 桥那边 11 条命令全堵住，扩展从此不再轮询。

修法（四层，缺一层都还会复发）：

1. **每条 CDP 命令都带超时**（`send()` 里 `Promise.race`，默认 15s，可按动作覆盖）：协议不回话就抛 `CDP_TIMEOUT`，并写明「命令可能仍在执行，别直接重放写操作」。
2. **整页截图有回退**：20s 内没截到就退回视口截图（`fullPage:false` + 说明），宁可给一张也不挂死。
3. **background 有看门狗**：任何命令超过 90s 直接放弃等待、报 `COMMAND_WATCHDOG`，回去继续轮询；执行期间每 15s 戳一次 `chrome.runtime.getPlatformInfo()` 保活，别让 SW 在执行中被回收。
4. **attach 也有超时**（8s），`already attached` 的探针 6s——挂不上就报错，不无限等。

顺带：新会话 attach 时就把 Page/Runtime/Log/Network 一起打开（以前只在用到时开，导致「先点按钮再查网络」永远查不到）；桥的超时文案分「扩展在忙」和「扩展掉线」两种，不再一律说没连上。
## 1.3.0 改了什么

### CDP 通道（`extension/cdp.js` + `lib/extra.js`）

加一个 `debugger` 权限，换一条透传通道。一次 attach，之后十来个能力都从这条通道走：

| 动作 | 干什么 |
|---|---|
| `press` | 真实键盘：Enter/Tab/方向键/Home/End/F1-F6、单字符、`Ctrl+A` 这种组合键。终端（xterm/hterm）、编辑器、只认 `isTrusted` 的组件只能靠它 |
| `dialog` | 原生 alert/confirm/prompt 策略：`accept`（默认，弹窗一出现就按 OK）/ `dismiss` / `manual`；另给最近 10 条弹窗记录。以前一个原生弹窗就能把页面线程卡到工具超时 |
| `logs` / `networkLog` / `networkClear` | 抓 console（含未捕获异常、Log 域条目）和 HTTP 请求（方法/状态/类型/缓存/失败原因），各留 300 条环形缓冲 |
| `pdf` / `mhtml` | 导出 PDF、整页存单文件 MHTML（落 `~/.dsh/chrome/out/`，只回路径和大小） |
| `upload` | 把本机文件设到 `input[type=file]`（`DOM.setFileInputFiles`，不弹系统选择器）；先验存在，`DSH_CHROME_UPLOAD_DIR` 设了就只能传该目录内的 |
| `drag` | 真实鼠标拖拽：按下 → 插值移动 → 抬起；中途失败一定补发抬起，不会卡在按住状态 |
| `emulate` | 视口（mobile/desktop/custom/reset）、网络限速（slow3g/fast3g/offline）、CPU 降速 1–20 |
| `metrics` | DOM 节点 / 事件监听 / 布局与脚本耗时 / JS 堆（`Performance.getMetrics`） |
| `screenshot { fullPage:true }` | 整页截图（`captureBeyondViewport`），不再只有视口那一屏 |
| `cdp` | 任意 CDP 方法原样透传（`method: "Page.getNavigationHistory"`），没专门动作时的逃生口 |
| `detach` | 主动断开调试会话（消「正受控制」横幅，日志/网络缓冲也停） |

同时 `ping` 现在回一份 `capabilities`（命令清单 + 已 attach 的 tab），插件侧按它判断扩展够不够新；`diag` 多报一行 CDP 状态。

### 浏览历史（`history`）—— 1.10.0

排查「这个页面昨天是在哪个地址打开的」时，标签列表和当前页面都帮不上忙。以前只能去啃 Chrome 的 `History.sqlite`：那文件正被浏览器独占（WAL 锁），还得自带 SQLite 解析器；现在换成扩展的 `chrome.history` API：

```json
{"action":"history","keyword":"DR_","sinceDays":3,"limit":30}
```

回 `时间 / 访问次数 / 标题 / URL`，按时间倒序。不需要 tab 参数（它不属于任何标签）；关键词匹配标题和网址。

### 事件化导航（`navigate` / `open`）

`waitUntil` 四档：`load`（默认，预算 15s）、`domcontentloaded`（4s）、`commit`（4s）、`none`（不等待，立刻回 `pendingUrl`）。

- 判定靠事件：`Page.frameNavigated`（只认主框架）= 提交，`Page.domContentEventFired` / `Page.loadEventFired` = 对应时点；**dcl/load 必须发生在认领的 commit 之后**，旧文档迟到的 load 不算数。
- 事件监听在 `tabs.update` **之前**挂上（`open` 先开 `about:blank`、attach 完再导航，否则快页的 commit 在 attach 前就发完了）。
- 预算用完诚实报 `loadPending: true` + `pendingUrl`，不再把「没等到」写成「已加载」。
- 不提交的导航（下载、被拒载）有 600ms 宽限：地址落对了就按同文档到达算，落不对就报没落地。
- 错误页（`chrome-error://`）报 `siteUnreachable`。
- CDP 挂不上（DevTools 占着标签、权限没给）自动退回老轮询，回执里写明 `via:'poll'` 和原因——不假装是事件判定。

## 1.2.0 改了什么

1. **`outline` 动作 + `ref` 定位**（学 browser_snapshot 的 ref 契约）。一次调用把「这页有什么能点/能填」一行一个列出来：`[e1] button "登录"`，同时把 `data-dsh-ref` 写到真实 DOM 上；`click`/`type`/`check` 直接传 `ref:"e1"`。省掉「先 query 再猜选择器再点」的两三个来回，动态 id 的页面也不怕；页面一变就报 `REF_STALE` 让你重新 outline，而不是误点别的元素。隐藏/0 尺寸元素不占编号；每轮先清旧 ref，旧编号绝不会指错人。
2. **`read` 分页**（学 browser_read 的 offset 窗口）。默认一次 6000 字，页头写「正文 N 字 · 本次第 a–b 字」，没给完就带 `nextOffset`；模型照着 offset 接着读，长文档不用一次灌满上下文，也不会「页面给 20000、这边又切到 6000」白传一趟。
3. **截断对齐代理对**（学 sliceWellFormed）。`clip`/`read`/`value` 切点落在 emoji 高代理上退一格、落在低代理上退到对首——半个字符会让下游 JSON 整条解析失败，还会跟着会话历史每轮重放。
4. **超时的语义说清楚**（学 effectState）。`COMMAND_TIMEOUT`/`PAGE_SCRIPT_TIMEOUT`/`INJECT_TIMEOUT` + 写动作 → 回执明确写 `effectState=unknown`「可能已经落到页面上，先 read/isChecked 看状态，别连着重放」；桥的两种超时也分开打码：扩展连着没回话 vs 扩展根本没连上（后者重试安全）。
5. **`cookies` 动作**（执行器里本来就有，没挂到工具面上）。默认只回名字/域/过期时间/httpOnly，`showValues:true` 才回值——值是凭据，不该默认进聊天。

## 1.1.0 改了什么

按「能省多少错、省多少试、省多少 token」排：

1. **eval 默认走页面世界**。以前先问常驻 content script（ISOLATED world，MV3 禁 `unsafe-eval`），必然 CSP 报错，而且错误不会被判别成"该回退"，所以永远走不到 `executeScript` 兜底。现在：`world=MAIN` 直接注入页面世界；ISOLATED 遇到 CSP 错误码会自动退到 MAIN 并标注 `fellBackTo`；两边都不行返回 `EVAL_UNAVAILABLE` 并说清原因。
2. **`timeoutMs` 真的透传**。以前 `exec()` 里写死 6 秒，超时只是"调用方不等了"，页面脚本还在跑，后续调用和它抢状态。现在按调用方给的值走，超时报 `PAGE_SCRIPT_TIMEOUT` 并明确提示"可能仍在执行"；新增 `runId` + `abort` 让长任务能被标记取消（代码里检查 `window.__dshAborted(runId)`）。
3. **`check` 幂等**。以前等价于"点一下"（= 切换），重跑批量会把已勾上的点掉——实测一次撤销了 86 个勾选。现在：读状态 → 已符合就不动 → 点 → 回读校验 → 重试（默认 3 次），返回 `attempts/before/after/skipped`。新增 `isChecked` 一次盘点整表。
4. **按行文本定位**。新增 `rowText` + `in` + `target`，不用数 `nth-child`；多命中报 `MULTI_MATCH` 并列候选，不瞎点。
5. **长文本一次读完**。新增 `value` 动作（`maxChars:0` 全文、`saveTo` 落盘只回路径）；`read`/`extract` 支持 `maxChars`，`extract` 的 `items:"self"` 修好了"容器自己匹配不到"的问题。
6. **flow 支持 `repeat` 循环和 `quiet` 静默**。91 个元素以前要 7 次调用、输出 300 段复读。
7. **错误码化**：`NOT_FOUND`/`MULTI_MATCH`/`EVAL_CSP_BLOCKED`/`PAGE_SCRIPT_TIMEOUT`/`TYPE_NOT_APPLIED`/`CHECK_FAILED`/`NO_CONTENT_SCRIPT`… 失败直接回显真实原因 + 一句下一步建议，不用再去翻 JSONL。
8. **`type` 回读校验 + 提交方式可选**。`submitMode:auto` 对搜索框发 `keydown+keyup`（Element Plus 只认这个），普通表单走 `requestSubmit`。
9. **`wait` 更准**：`exact`（按独立词匹配，不再被 `LT_V13219A.AV` 骗）、`changed`、`count`、`value`、`until`。
10. **`diag`** 一条命令回答"这个标签能不能 eval / content script 注没注入"。
11. **页面函数合并成 `page.js` 一份**。以前 content.js 和 executor.js 各抄一份，改一处忘另一处就会出现"F5 前后行为不一样"。
12. 顺手修的：flow 里嵌套 `type` 步骤的密码以前没脱敏；`screenshot` 支持 `selector`/`clip`/`scale` 局部截图；`query` 会推荐 `text` 定位；结果里带 `tabVia` 说明标签是怎么选出来的。
