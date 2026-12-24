## 装什么

| 文件 | 给谁 | 怎么用 |
|---|---|---|
| `dsh-chrome-extension-1.38.0.zip` | Chrome | 解压到固定目录 → `chrome://extensions` → 开发者模式 → 加载已解压的扩展程序 → 选 `dsh-chrome-extension/` |
| `dsh-chrome-1.38.0.tgz` | DSH | 解压到 `~/.dsh/profiles/desktop/node_modules/dsh-chrome`，再在 `cordis.patch.yml` 里插入 bundle |
| `SHA256SUMS.txt` | 校验 | `Get-FileHash .\dsh-chrome-extension-1.38.0.zip -Algorithm SHA256` 对一下 |

完整步骤（含权限、升级、排查）：[INSTALL.md](https://github.com/qlings/dsh-chrome/blob/main/INSTALL.md)。

## 这一版是什么

`1.38.0` 汇总上一个公开 Release（`1.34.0`）之后已有的 `1.37.0` 和一个新的 `1.38.0`。1.37.0 是 MOM 元数据查询助手与两处易用性修复；1.38.0 把 Node-RED/ESB 流程体检从“只看连线”升级为能发现**保存后重开空白、未声明 env、敏感调试输出**。升级到本版即同时得到以下两版内容。

### 1.38.0：`flow-health` 三类新体检

真实任务：在 ESB `orderPlan/sync` 里整图重建流程，19 个节点保存成功，但重开一片空白（坐标被导入叠加到 `x=4080～5320、y=4460～4960`，默认视图 `scale=1、scroll=[0,0]` 什么都看不到）；运行后又遇到 `U9C_CLIENT_SECRET` 未配置；给认证链加 debug 后原始回包把登录 Token 打了出来。

- `snippets/flow-health.js` 新增 `P0 active_flow_offscreen`：按 `#red-ui-workspace-chart` 实际可见视口逐个量 `getBoundingClientRect()`，活动流程有节点但 0 个可见就报告，并返回 `viewport`（nodeCount / renderedCount / visibleCount / scale / scroll / chartRect）。
- 新增 `WARN offset_coordinates`：某 tab 的节点 x/y 都大于 2000 时提示疑似整图导入叠加的视口偏移，重开可能空白。
- 新增 `WARN env_ref_not_in_flow`：扫描当前流程 Function 的 `env.get("...")`，与流程 Environment Variables 的名字对照；返回 `envRefs` / `flowEnvNames` / `unresolvedEnvRefs`。只输出变量名，绝不输出 env 值；服务端进程环境也可提供，所以是 WARN。
- 新增 `WARN sensitive_debug`：沿活动流程的连线查找 debug 上游；HTTP Request 名称/URL 命中 Login/OAuth2/Token，或 Function 代码含 token/secret/password 时列出 `sensitiveDebug:[{node,from}]`。只提示，不删用户 debug。
- 测试：新增 `tests/flow-health.test.mjs`，覆盖离屏、离群坐标、未声明 env、敏感 debug、正常流程无误报，以及旧“视觉连线不在导出 wires”的 P0 回归。
- 修复发布包：`scripts/build.ps1` 之前漏打包 `snippets/`（但 `package.json.files` 和 `lib/actions.js` 都依赖它）；本版 tgz 已包含内置片段并在构建时断言 `flow-health.js` 存在。

### 1.37.0：MOM 元数据查询与两处易用性修复

- `snippets/mom-db.js` 新增 `__db.columnsFull('表名','schema?')`（类型/可空/默认/注释等）、`__db.indexes(...)`、`__db.constraints(...)`、`__db.rowCounts(...)`：走小范围 `pg_catalog` 等值查询并重试一次，避免 `information_schema`/宽 `pg_class` 被 BI 网关重置。详见 CHANGELOG。
- `fetch` 的 `authFrom` 不再吞掉 `TAB_NOT_FOUND` 等定位错误，报出真实 errorCode。
- `type` 误把填值参数的 `value` 写成 `text` 时明确报 `BAD_ARGS`，不再静默清空输入框。

## 升级注意

- **宿主**：`lib/actions.js`、`lib/extra.js`、`lib/index.js` 有更新，安装新包后**重启 DSH**。扩展的 `manifest.json` / `page.js` 只有版本号变化；从 `1.36.0` 或更早升级时仍建议在 `chrome://extensions` 重载扩展并刷新目标页，让 `status`/`diag` 版本一致。
- **片段**：npm tgz 现在自带 `snippets/`，首次调用会把缺失的内置片段复制到 `~/.dsh/chrome/snippets/`；已有独立副本的安装不会自动覆盖。本版需手动同步 `snippets/mom-db.js`（1.37 更新）和 `snippets/flow-health.js`（1.38 更新），保留你自己的定制。
- **无需新增 Chrome 权限**。本版没有新增扩展动作或权限。
- **配套 skill**：`dsh-chrome` 的 `SKILL.md` 已同步 1.38 说明。配套的 `node-red-flow-edit` 补充了整图导入坐标坑、`env.get` 配置清单和获授权后的保存验收；`esb-interface-backup` §2.2 补充调试缓冲会被其它流程挤掉和整帧读取泄 Token；新增 `u9c-modoc-order`（U9C MODoc 核对与幂等）。这三项是工作机技能，不在本插件的 zip/tgz 安装包中。
- **重启 DSH 后建议验证**：
  1. `status`、`diag` 的插件/扩展/页面脚本版本都为 `1.38.0`。
  2. 打开 Node-RED `/flow/`，在活动流程执行 `eval snippet:"flow-health"`，返回 `ok:true` 且有 `viewport`/`envRefs`/`sensitiveDebug` 字段。
  3. 对一个可见节点正常的流程，无 `active_flow_offscreen`；正常情况下 `env.get` 未声明时有 WARN，不显示任何变量值。

## 已知限制

- 扩展只在同一台机器上有用，只连 `127.0.0.1`，不联外网。
- Chrome 只支持「加载已解压的扩展程序」，不支持双击 `crx`（原因见 INSTALL.md 附录）。
- 首次使用必须在扩展详情里把「网站访问权限」改成「在所有网站上」，否则不注入脚本。
- `flow-health` 的视口/敏感 debug 检查依赖当前活动 tab 和 DOM 布局；`env_ref_not_in_flow` 是警告不是断言，进程级 env 可能已提供；`sensitive_debug` 基于名称/代码关键字，可能有漏报或误报，需结合连线人工确认。
- `biReadOnly` / `__db.read` 是保守的客户端预检，不是服务端权限边界；复杂查询或写入请走经核实的只读数据库连接。
- `fr-cells` 只读当前帧；帆软报表异步取数需先等业务元素出现，未匹配（`allFound:false`）不算验收通过。
- `reload` 的 `loaded:true` 只说明新页面加载完成，不代表异步数据已渲染。
- 探针 id 的 `@文档标识` 只在当前页面加载内有效；页面重载后请重新 `networkLog`。不带 `@` 的旧写法无法辨别重载前后同号。
- `vue` 的 `pick` / `findKey` 只能读组件公开的 `$data` / `setupState` / `ctx` 绑定，读不到 `setup()` 里未 `return` 的闭包变量。
- `eval` 单条结果硬上限 2MB；更大的结构必须分批/分页取（`saveTo` 会落 `.partial` 并提示）。
