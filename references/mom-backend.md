# MOM / ESB 企业后台配方

适用：MOM V5（portal + 各业务 iframe）、ESB 接口管理、低代码页面（`/lowcode/display/pc/*.html`）。
本文件来自 2026-11-25 实测（program: mom-v5-linux-5.0.3，门户 `<mom-host>:<port>`）。

## 1. 登录态

- 令牌在 `localStorage`：`m5_token`（JWT）、`m5_tokenType`（`Bearer`）、`m5_expreTime`。
- `fetch` 用 `authFrom` 自动加头，不要把 token 贴进对话：

```json
{"action":"fetch","url":"/api/v1/perf/perf_root/query","method":"POST",
 "authFrom":{"key":"m5_token","typeKey":"m5_tokenType"},"body":{"page":1,"limit":50},"json":true}
```

- 过期后接口回 401：先刷新页面重新登录，或让用户重登；不要反复重放。
- `replay` **同样支持 `authFrom`**（2026-11-27 实测）：探针行重放时 `Authorization` 已被脱敏，不补必 401；补上就 200，不用先 eval 取 token 再手拼头。

## 2. 必带业务头（照抄抓包，别按模板猜）

不同部署的头不一样，**以 `networkDetail` 抓到的这一条为准**。某套 MOM 5 实测只需要这几个：

| 头 | 值 | 说明 |
|---|---|---|
| `authorization` | `Bearer <token>` | `fetch` 用 `authFrom:{"key":"m5_token","typeKey":"m5_tokenType"}` 自动拼 |
| `moduleCode` | 如 `BSM_ProcessLine` | **随接口/模块变**：方案接口 `BSM_ProcessProject`、路线 `BSM_ProcessLine`、订单 `BSM_productOrder`；抄错/不传会回 `code:1 未授权` |
| `language` / `platform` | `zh-cn` / `pc` | 基本都要 |
| `Content-Type` | `application/json;charset=UTF-8` | POST 必带 |

有的部署（如 perf/dms 门户）还会校验 `X-Action-Code`、`X-App-Code`、`X-Function-Code`；另一套 MOM 不需要。

**又一套部署（河北东丽 `192.168.10.231:7077`，2026-12-07 实测）**：`department/query`、`person/query` 只带 `authorization` + `Content-Type` 就返回 200；`moduleCode` / `X-App-Code` / `X-Function-Code` / `X-Operator` 不传也不影响结果（缺 `Authorization` 则 openresty 直接 401）。仍建议照抄页面请求头，便于审计、也免得网关策略收紧后失效。

`fetch` 的 `headers` 只写非默认项，`authFrom` 负责 authorization。

## 2.1 服务间调用：Dapr 入口（3500，不需要 Bearer）

ESB、服务间调用走的是 MOM 的 Dapr 入口，不是 7077 门户网关：

- 形态：`POST http://<mom-host>:3500/api/v1/<module>/<path>`（ESB 与 MOM 同机时用 `http://127.0.0.1:3500`），**不需要 `Authorization`**。
- 必带两个头：

| 头 | 值 | 说明 |
|---|---|---|
| `dapr-api-token` | 共享密钥，各接口同一个 | 向运维要；**不要写进对外接口文档** |
| `dapr-app-id` | `mom-mes-svc` / `mom-inventory-svc` | 决定请求落到哪个服务 |

| 模块 | app-id |
|---|---|
| `sm`（组织机构、人员）、`mes`、`lim`、`eam` 等 | `mom-mes-svc` |
| `inv`（库存） | `mom-inventory-svc` |
| `bsm`（备料单等间歇生产） | `mom-bsm-svc` |

- 判据（2026-12-07 实测 `mom-mes-svc`）：

| 现象 | 含义 |
|---|---|
| 缺 `dapr-api-token` → **401** | 网关层鉴权失败 |
| 缺 `dapr-app-id` → **404** | 没有目标服务 |
| app-id 指向没有该路径的服务（如用 `mom-inventory-svc` 调 sm 接口）→ **404** | 路径/服务不匹配，不是接口不存在 |
| app-id 写错（服务不存在）→ **500** | 服务名不存在 |
| **200** | 正常，返回同样的 `{code,msg,data}` |

- 实测：`person/query` 928 条、`department/query` 82 条，均只带上述两个头 + `Content-Type`，无 Bearer。
- **不要把应用直连端口当授权入口（2026-12-25，`192.168.0.3` 实测）**：`POST http://<host>:9910/api/v1/bsm/prepareMaterialOrder/query` 即使带同样的 `dapr-api-token` + `dapr-app-id: mom-bsm-svc` 也回 `401 {"code":401,"msg":"未授权"}`；同一请求换到 `:3500` 即 200。`9910` 是 bsm 服务自身的端口（该端口的 `doc.html`/Swagger 也在），ESB/服务间调用一律走 `:3500`。看到 dapr 头齐全却 401，先核对端口。
- 备选路径式 invoke：`POST http://<host>:3500/v1.0/invoke/<app-id>/method/api/v1/...`，**只带 `dapr-api-token`，不要再带 `dapr-app-id`**（两种写法叠加实测 404）；`/v1.0/invoke/mom-bsm-svc/method/api/v1/bsm/prepareMaterialOrder/query` 实测 200。
- `:3500/v1.0/metadata` 显示 `id=mom-opt-svc`（入口 sidecar），请求按 `dapr-app-id` 头路由到目标服务；不是在说「3500 只对应一个 app」。
- 全环境对比法：`GET /flow/flows` 里逐个 `http request` 比 URL。2026-12-25 这套 19 个 tab 中，32 个内部调用全走 `http://127.0.0.1:3500`，唯一一个 `http://192.168.0.3:9910/...` 的节点就是那个 401 的节点（`flow-health` 会报 `dapr_url_non_3500` / `dapr_invoke_with_appid`）。
- 浏览器里 `fetch` 会被 CORS 挡（3500 与 7077 不同端口）——用 `pwsh Invoke-WebRequest` 直连验证（见 §9 的思路，普通 REST 不必上裸 socket）。
- 与 `/esb/api/*` 区分：`/esb/api` 是 Node-RED 对外路由，网关 15s 超时会回 404 HTML（见 §8）。

## 3. 只收 POST

- 很多接口 GET 会被 openresty 直接 401（不是接口不存在）。
- 字典接口也是这样：GET 401，POST + 空体 `{}` 正常：

```json
{"action":"fetch","url":"/api/v1/bd/v_bd_dict/querybytype_code?typecodes=%5B%27PERF_KpiType%27%5D",
 "method":"POST","headers":{"X-App-Code":"perf","moduleCode":"perf_KPIConfig"},"body":{},"json":true}
```

## 4. 查询体形状（重点）

平台分页查询不是 `{conditions:[...]}`，而是：

```json
{
  "pageIndex": 1,
  "pageSize": 50,
  "orderSort": "[]",
  "conditions": "[{\"name\":\"pcode\",\"value\":\"1\",\"compare\":0,\"character\":0}]"
}
```

- `conditions` 是 **JSON 字符串**，不是数组；传数组会报 `JsonToken EndArray ...`。
- `compare`：0=Equal；`character`：0=And；嵌套用 `child:[...]`。
- 直接传 `{"page":1,"limit":50}` 也能查（服务端宽松），但带条件时必须用上面的形状。

## 5. 常用接口

| 用途 | 接口 | 备注 |
|---|---|---|
| 菜单树 | POST `/api/v1/sm/menutree/menu_role_tree`，body `{}` | 返回 `{total,datas:[{code,pcode,title,link,...}]}`，扁平结构，用 pcode 拼树 |
| 用户部门树 | POST `/api/v1/sm/department/querydata` | 左树数据源 |
| 字典 | POST `/api/v1/bd/v_bd_dict/querybytype_code?typecodes=['X']` | typecodes 要 URL 编码 |
| 低代码数据 | POST `/api/v1/lowcode/lowcode_model/querydata`，body `{model_code}` | 页面里的 model_code 是写死的，从 html 里搜 |
| 流程 | POST `/api/v1/wf/start_task` | 调整单等审批流 |
| 通用表查询 | POST `/api/v1/<模块>/<表名>/Query`，body 同分页形状 | 只读取证用；`wf_task`、`wf_cosignconfig` 实测可用，未注册的表回 `code:1 未找到对应服务`（≠ 表是空的）。表名不可枚举，别靠猜 |
| 审批流取证 | 见 `mom-workflow.md` | 模板/任务/审批详情/状态码语义 |

低代码页面的地址形如 `/lowcode/display/pc/<page>.html?ModuleCode=<code>`；页面真正读的是 html 里写死的 `model_code`（例如
`shengchanzhiling.html` → `mes_prod_adjust_applyXX`），**不是 URL 里的 ModuleCode**。

## 5.1 从一个页面的 XHR 里挑出「主列表接口」

统计「每个菜单有多少条数据」这类任务，核心是**每个页面各有一个列表接口**（`/pageQuery`、`/query`、`/querypower`、`/all_child_query_right`…），
而且路径不通用（`/api/v1/bsm/orderPlan/pageQuery`、`/api/v1/eam/eam_equipment/query`…）。可靠做法不是翻 JS，是**让页面自己跑一遍**：

```js
// 把页面装进隐藏 iframe，读它的 performance 资源——比静态翻 JS 稳，主表/子表两次列表请求也都拿得到
const ifr = document.createElement('iframe'); ifr.style.cssText='position:fixed;left:-4000px;top:0;width:1500px;height:1000px;'
document.body.appendChild(ifr)
await new Promise(res => { ifr.onload = res; ifr.src = '/bsm/html/product-manage/order-plan.html?ModuleCode=BSM_orderPlan' })
await new Promise(r => setTimeout(r, 1800))
[...ifr.contentWindow.performance.getEntriesByType('resource')]
  .filter(e => /xmlhttprequest|fetch/.test(e.initiatorType)).map(e => e.name.replace(location.origin,''))
// → ['/api/v1/sm/person/querypageconfig', '/api/v1/bd/v_bd_dict/querybytype_code?...', '/api/v1/bsm/orderPlan/pageQuery']
ifr.remove()
```

拿到清单后**别取第一个成功的**——页面一上来先打字典和树，它们同样 `code:0`：

| 排除（基础接口，不是业务列表） | 理由 |
|---|---|
| `bd/v_bd_dict`、`bd/bd_dictdtl`、`querybytype_code` | 字典 |
| `bd/v_bd_factory_tree`、`sm/department/querydata`、`v_bd_tag` | 组织/工厂树 |
| `sm/person/querypageconfig`、`sm/sm_postmanagement/query` | 页面配置、岗位下拉 |
| `weather`、`menutree`、`i18n` | 壳页噪声 |

挑法（按优先级）：

1. URL 里含**模块编码**（`ModuleCode` 去掉前缀小写化后做子串匹配）：`BSM_orderPlan` → `orderPlan` 命中 `/bsm/orderPlan/pageQuery`。
2. 没有命中就取**最后一个**列表类接口（字典先加载、业务列表通常在最后）：`EAM_RepairOrder` → `eam_wo_repair/user_allquery`。
3. 都不像就相信 `mainTable.js` / `api/index.js` 里的 `list` 键。

**真实翻车案例（2026-12-01，代价是整轮返工）**：

| 菜单 | 选错的接口 | 错值 | 正确接口 | 真值 |
|---|---|---|---|---|
| 维修工单 | `bd/v_bd_dict/query` | 2503 | `eam/eam_wo_repair/user_allquery` | 5220 |
| 设备台账 | `eam/eam_equipmenttype/query` | 640 | `eam/eam_equipment/query` | 6694 |
| 报警日志 | `alarm/alarm_alarmprecautionsdtl/Query` | 9 | `alarm/v_alarm_data/querypower` | 1175 |
| 检验报告 | `lim/lim_grade/query` | 3 | `lim/inspreport/report_query_byDept` | 7016 |

现成实现：`snippets/mom-api.js`（`__probePage` + `__pickListApi` + `__count2`）、`snippets/mom-menu-stats.js`（按菜单批量、分批续跑）。

两个附带经验：

- **`orderSort` 基本不生效**：传 `[{"name":"createTime","sort":"asc"}]`（字符串或数组）都试过，返回顺序不变。要「首条数据时间」就翻到**最后一页**取 `min(createTime)`，2 次请求搞定。
- **默认视图 ≠ 全表**：不少页面默认带状态/部门筛选（订单计划默认「已创建」= 0 条，不带条件是 43 条）。统计全量就传 `conditions:"[]"`，并说明口径。

## 5.2 页面能不能靠 URL 参数筛选：先看它读不读参数

「报表里配个超链接，点过去就是筛好的列表」这类需求，**别先猜 URL 格式**。MOM 的表格组件
`HSingleTable` 不读 `location.search`：筛选条件来自页面自己的 `defaultFilter`，页面不主动
`GetQueryString` 就没有任何 URL 能让它「带筛选启动」。查法固定三步（2026-12-01 查「工艺事件」页实测）：

| 步 | 做什么 | 命令 |
|---|---|---|
| 1 | 从页面 html 找 `main.js` | `{"action":"fetch","url":"/bsm/html/product-manage/anomalous-event.html","saveTo":"page.html"}` |
| 2 | 从 `main.js` 找业务 `page.js`（一般同目录 `./page.js`） | `{"action":"fetch","url":"/bsm/js/product-manage/anomalous-event/main.js","saveTo":"main.js"}` |
| 3 | 在 `page.js` 里搜 `GetQueryString(` / `location.search` / `URLSearchParams` | 有 → 照它的键名传参；没有 → **只能改前端**，别指望配地址 |

顺带记两条结论，省得以后重挖：

- 框架只自动读 `ModuleCode`（决定 `window.PAGECODE` 和请求头 `moduleCode`/`X-Function-Code`），
  其余参数一律要页面自己取。`window.GetQueryString` / `window.QueryStringToObject` 是 `momv5.js` 给的全局函数。
- `common.min.js` 里 `#POSTDATA=` / `#POSTOTHER=` 和 `ie("conditions")` 的兜底，只在**调用方没传 data** 时生效；
  MOM 业务页都会显式传 `pageIndex/pageSize/conditions`，所以这条路走不通。
- 先验证「接口层能不能精确命中」比改页面快：直接 `fetch` 列表接口，条件写 `name=code, compare=1`（包含），
  回 `total:1` 就说明只差「页面读参数」这一步（工艺事件页：`POST /api/v1/bsm/WorkOrderAbnormalRecord/query`）。

### 5.2.1 跳转端：低代码表格列怎么把参数带过去（2026-12-09 实测）

低代码（form-create）表格的列配置在页面 `content_json.rule` 的 `props.dynamicConfig.columns[]` 里，
跳转靠这三个键：

```json
{"label":"申请单编码","prop":"sqdbm","hasAction":true,"actionType":"url",
 "actionConfig":"/bsm/html/product-manage/anomalous-event.html?processAnalysisCode={sqdbm}&code={code}&id={abnormal_record_id}"}
```

点击逻辑（display 页的 `designer.umd.js`，`handleColumnClick`）：

```js
if (actionType === 'url') { let url = actionConfig; url = Ro(url, row); window.open(url, '_blank') }
```

- `Ro()` 把 `{字段}` 用**当前行**的值替换，支持 `a.b` 点路径；取不到 / 为 `null` → **空串**；**不做 URL 编码**
  （值里带 `&`、空格、中文要自己先 `encodeURIComponent`，低代码里没地方写函数就别传这类值）。
- 空值占位可以留着（`?code=`），接收页把空串当“没传”。
- 占位符只认**行对象的属性名**（`prop` 同名）；拿不准字段名就读一次行数据
  （`eval`：`document.querySelector('.el-table').__vueParentComponent.props.data[0]`）。
- **display 页 HTML 内联了整份 rule**：`/lowcode/display/pc/XXX.html` 里就是
  `let stringData = {"option":"…","rule":"…"}`。设计器里改完必须**保存/发布**，只点预览不会改到这份 HTML；
  改完 `fetch` 一次这个 HTML、grep `actionConfig` 就能确认线上到底是什么。
- 只有 `displayMode:"text"`（默认）走 `span.cell-clickable` 点击；`button` / `link` 是另外的分支，配置项一样。

### 5.2.2 接收页：标准 HSingleTable 页面的最小补丁

MOM 业务页（`main.js` + `page.js`）不读 URL 参数，要自己补。异常事件页实测（2026-12-09）：

1. `setup()` 里先解析参数，**并且清掉默认 `status`**：

```js
const q = new URLSearchParams(window.location.search)
const preset = q.get('processAnalysisCode') ? { name: 'processAnalysisCode', value: q.get('processAnalysisCode').trim() }
  : q.get('code') ? { name: 'code', value: q.get('code').trim() }
  : q.get('id') ? { name: 'id', value: q.get('id').trim() } : null

const searchForm = ref({
  status: preset ? '' : '1',   // ← 关键：不清掉“待处理”，已处理的记录会被筛成 0 条
  batchNum: '',
  code: preset && preset.name === 'code' ? preset.value : '',
  processAnalysisCode: preset && preset.name === 'processAnalysisCode' ? preset.value : '',
  factoryName: '', activityName: '', createTime: [],
})
```

2. `buildConditions()` 开头把 preset 加成 `compare: Query.compare.Equal`（`Equal=0`、`Like=1`、`DateRange=12`）；
   `likeFields` 循环里跳过 preset 字段，避免同字段出现 `Equal` + `Like` 两条。
3. `defaultFilter = ref(buildConditions())` 不用改：`HSingleTable` 首查会合并
   `[...调用方条件, ...defaultFilter, ...搜索栏]`，`immediate-refresh` 时就是过滤后的第一屏。
4. 验证：直接开 `.../anomalous-event.html?processAnalysisCode=DM_Risk_202612010058`，应只剩 1 条；
   Network 里 `conditions` 带 `compare:0`。

两个坑：

- `searchForm.status` 默认 `'1'`（待处理），而分析报告对应的异常基本已 `已处理`——**不清就是 0 条**。
- `main.js` 里 `import { App } from './page.js'` **没带版本号**：改完不清缓存会继续跑旧模块，顺手加 `?v=`。

## 5.3 保存按钮落到哪张表：反查配方

「这个按钮存到哪张表」不要猜表名，按五步走，一般 6~8 次调用能定：

| 步 | 动作 | 要点 |
|---|---|---|
| 1 | `networkLog` + `unique:true` 找保存接口 | 找 **POST** 且行尾带 `⚑ moduleCode=...` 的那条；`×N` 就代表点了 N 次 |
| 2 | `networkDetail` 拿请求体 | 探针默认只留前 1200 字（`postDataTruncated`，原长看 `postDataLength`）；抓之前可设 `window.__dshProbeBodyLimit = 20000` |
| 3 | `pg_tables like` 列候选表 | 一条语句一个 `like`；`where a like .. or b like ..` 会 **502**，拆开查 |
| 4 | `pg_description` 查中文字段注释 | 用注释和请求体字段一一对上，比 `select * limit 1` 靠字段名猜语义可靠 |
| 5 | 「已保存 / 未保存」两条同源数据对比 | 只看保存后才出现的值，才能排除「生成工单时就已经写了」的字段 |

第 4 步的 SQL（按 `relname` 等值 join，实测可用；`pg_class ... like` 那种全表扫描才容易被网关重置）：

```sql
select a.attname, d.description
from pg_description d
join pg_class c on c.oid = d.objoid
join pg_attribute a on a.attrelid = c.oid and a.attnum = d.objsubid
where c.relname = 'bsm_work_order_activity'
and d.description is not null
```

**实测案例：生产工单「工单确认」**（`product-manufacture-order.html`，ModuleCode `BSM_productManufactureOrder`）

- 接口：`POST /api/v1/bsm/proWorkOrder/confirm`，body = 表头字段 + `activityDTOList`（投掺料）+ `paramDTOList`（参数）+ `outputActivityList`（产出）。
- 落两张表：
  - `bsm_product_work_order`：`confirm`（注释「确认状态，1-已确认，2-未确认」）、`batch_num`、`plan_num`；
  - `bsm_work_order_activity`：`feeding_quantity`(投料量)、`unit_name`、`warehouse_location_id/name`(库位)、`storage_tag`、`replace_flag/replace_material_code/replace_quantity`(替代料)、`double_confirmation_identifier`(二次确认)、`review_identifier`(复核)；
  - 参数页签有数据时还写 `bsm_work_order_activity_param_config.set_value`（该单参数页签是「暂无数据」，未写入）。
- 证据：确认后 `confirm` 从 2 变 1；同工艺方案、未确认的另一批次 `warehouse_location_id` 全为 null，已确认批次是「生产线边库库位」；投料量 0.5→0.3 也是确认时被改的。
- 两个坑：`bsm_work_order_activity` **没有** `create_time/update_time/delete_flag`，查不了「何时确认」；它也没有 `work_order_id`，只能按 `batch_num` 关联，而 `bsm_product_work_order` 同 `batch_num` 可能有 `delete_flag='1'` 的历史行，join 会翻倍。

## 5.4 流程图 / 表单页：`read` 读不出值，去抓 XHR

「工单明细」这类页面主体是流程图（SVG/canvas）+ 表单：`read` 只能拿到图例文字和字段 label（实测整页 198 字），表单值还在 `input.value` 里。**别反复 read，直接抓它的 XHR。**

| 想拿什么 | 怎么拿 |
|---|---|
| 页面真实调了哪些接口 | `networkLog` + `unique:true`；先 `frames` 拿 frameId（业务页在 iframe 里） |
| 请求头 / 请求体 | `networkDetail`，`requestId` 用 `#f235:p6` 这种带帧写法；BSM 固定带 6 个头，照抄别猜 |
| 响应体 | 探针默认不记 200 的响应体 → 用 `fetch` + `authFrom:{"key":"m5_token","typeKey":"m5_tokenType"}` 原样复打；或先设 `window.__dshProbeRespLimit = 2000` 再复现一次 |
| 表单已填的值 | `read` 加 `inputs:"all"`；或 `vue` + `findKey` 读组件 `formData` |
| 图上的节点文字 | 节点名在图例/`innerText` 里有，但**状态在接口字段里**，不在 DOM |

BSM 业务页的固定头（`product-manufacture-order-detail.html` 实测，缺了大概率 401/400）：

```json
{"content-type":"application/json;charset=UTF-8","x-action-code":"default",
 "x-app-code":"bsm","x-function-code":"BSM_productManufactureOrder",
 "modulecode":"BSM_productManufactureOrder","platform":"pc","language":"zh-cn"}
```

`x-function-code` / `modulecode` 就是地址里的 `ModuleCode`，大小写照抄。

同页两条实测结论：

- 工单明细页只调两个接口：`/api/v1/bsm/WorkOrderDetail/queryDetail`（`{batchNum}`，返回 `datas.processList[].processStatus` → 流程图颜色）和 `queryActivity`（返回活动状态，**必须带 `nodeId` 等 6 个参数，缺了返回空数组**）。表的语义见 skill `mom-database-ops` 的 `references/mom-production-status.md`。
- 「页面上这个颜色/文字是哪来的」：`sourceSearch` 搜图例中文（「已跳过」「执行中」）往往一击命中常量表，比猜字段名快。

## 6. 常见错误对照

| 现象 | 原因 | 处理 |
|---|---|---|
| GET 401（openresty 页面） | 网关不让 GET | 改 POST + 业务头 |
| 400 `JsonToken EndArray ...` | conditions 传了数组 | 改成 JSON 字符串 |
| 400 `Unexpected character ... P` | body 是字符串被二次编码 | 传对象；1.16.0 起字符串 JSON 会自动补头 |
| 415 Unsupported Media Type | body 是字符串且没 Content-Type | 传对象，或显式加 `Content-Type: application/json` |
| 401 但带了 token | token 过期/缺 X-Function-Code | 刷新登录；补齐业务头 |
| 返回 `code:1` + 中文 msg | 业务校验失败 | 按 msg 修参数 |

## 7. 门户 iframe

- 门户壳页只有菜单，业务在 iframe。**用户说「几个界面都开着」时先 `frames`，别只看 `tabs`**——这些业务页常常是同一个壳页里的多个 iframe（`tabs` 可能只有一两个）。
- `frames` 查 frameId 与可见性；`read` 会自动下沉，但回执会写「自动下沉到 iframe …」，别把子帧正文当成你传的那一帧；`fetch` 的相对地址按当前帧解析。
- `display:none` 的帧（没被激活的业务页）：`outline` 列 0 个、`click` 点不到，改用 `eval` 在帧内 `.click()`，提交后回查接口（配方见 `tables-dialogs.md` §5.1）。
- **frameId 会随导航作废**：业务页 `location.href` 跳转后旧编号立即失效，报 `FRAME_STALE`（不是 CSP）。审批提交这类会跳转的操作，前后各跑一次 `frames`；门户里还可能连带关掉别的业务页（2026-11-27 实测 9 个帧 → 2 个、回到首页），动手前先记下要复用的 URL。
- 抓接口先 `networkLog`（含各帧），再 `networkDetail` 看请求头，最后 `replay` 原样重发做对照。噪声过滤：`ignore:"i18n|weather|UnhandledMsgCount|heartbeat|unReadCount"`。
- `networkDetail` 的 `filter` 是子串匹配：`routeActivity/query` 会命中 `queryActivityInfo`，用 `match:"path"` 或 `index` 选（index 在 filter 命中集合里数，0=最新）；响应体要全文就加 `saveTo`。
- 行尾 `#f101:p34` 是页面探针行（`f101`=帧号，`p34`=该帧内序号）：`requestId` 可以直接用这种带帧的写法，只给 `p34` 而多个帧都有同名时会报 `MULTI_MATCH` 并列候选（1.21.0 起，之前会静默取到别的帧）。
- 探针默认不记 200 的响应体（4xx/5xx 会自动记前 2000 字）；要看 200 的返回，先在页面里 `window.__dshProbeRespLimit = 2000` 再复现。
- 回执行尾的 `1234ms` 是耗时：**15s 左右 = 网关超时页，不是接口不存在**；`networkDetail` 里会写「耗时/起/止」。
- 一次抓多个接口：`fetch` + `urls` + `saveToDir`，每个接口给一组表头用 `headersList`（与 `urls` 对齐）；同 URL 不同 body 的批量用 `nameFrom:"字段名"`（落盘成 `01_<字段值>.json`）。
- 需要写操作时先 `netBlock` 只登记，确认提交内容再放行：

```json
{"action":"netBlock","patterns":["task_approve"],"op":"set"}
{"action":"netBlock","op":"hits"}
{"action":"netBlock","op":"off"}
```

- **不可逆动作**（审批同意/驳回、下单、删除）先走上面三步拿到真实请求体，再真提交；提交后用详情接口（如 `get_approve_detail`）核对结果，别只看页面提示。

## 8. 业务流引擎（Node-RED）只读排查

接口管理背后是 Node-RED 4.x（`httpAdminRoot=/flow`、`httpNodeRoot=/esb/api`），流程存在数据库 `flows.flow_data` 里。

- **读单条流程**：`GET /flow/flow/<flow_id>`，返回 `{id,label,disabled,info,nodes:[...]}`（每个节点带 `func`/`url`/`rules`/`wires`）。
- **一次拿全部流程**（强烈推荐，比逐条快一个数量级）：`GET /flow/flows` 一次返回所有 tab + 节点（实测 240KB），落盘后用脚本解析，比在画布上一点点看省事：

```json
{"action":"fetch","url":"http://<host>:7077/flow/flows","saveTo":"esb-flows.json"}
```

```powershell
# 改前/改后对比同一流程：按 z（tab id）分组、逐节点比 func/url/rules/wires
$j = Get-Content esb-flows-before.json -Raw -Encoding UTF8 | ConvertFrom-Json
$j.flows | Where-Object { $_.z -eq '<tabId>' } | ForEach-Object { "$($_.type) | $($_.name) | $($_.id)" }
```

- **绝对不要** `POST /flow/flows`：那是“保存/部署”，会覆盖线上流程。
- 判断有没有未保存改动：`RED.nodes.dirty()` 为 false，且部署按钮 class 里含 `disabled`，表示“已部署且无未保存改动”。
- **画布上的节点是 SVG `<g id="<nodeId>">`**：`dispatchEvent(new MouseEvent('dblclick'))` 不保证打开属性框（实测会撞上别的对话框），读配置请走 `/flow/flows`，别在画布上硬点。
- **读 debug 面板**（流程调试的现场证据，比猜快得多）：

```js
[...document.querySelectorAll('.red-ui-debug-msg')]
  .map((n) => (n.innerText || '').replace(/\s+/g, ' '))
  .slice(-20)
```

  ⚠ 只能拿到格式化后的**文本**：DOM 里 jQuery `.data()` 只有 `{source}` 一个字符串，取不到原始 message 对象。要看某个节点的完整 payload，只能读它展开后的文本，或临时加一个 debug 节点（生产环境慎做）。
- **switch 节点的 `checkall` 是个坑**（1.21.0 记入）：`checkall:"true"` = 命中几条规则就发几个出口（自带说明原文：「可以将节点设置为一旦发现一个匹配的规则，则停止后续的匹配」——停止是需要手动选的）。所以规则必须**互斥**：常见写法是 `eq "success"` + `neq "success"`。写成 `eq "success"` + `neq "error"` 会：成功时两个出口都发（重复响应 / `Cannot set headers after they are sent`），失败时两个都不发（**请求永远没有响应，前端只能等到网关 404**）。排查「页面报 404 但流程日志里有错误」时先看这个。
- 部署窗口期 http-in 会短暂 404；刚部署完遇到 404 先等一两秒再试。
- `/esb/api/*` 走网关，约 15s 超时会返回 404 HTML「Sorry, Page Not Found」——不是路由不存在。
- 流程里 `http request` 报 `RequestError: socket hang up`：先别怀疑上游挂了。**最常见的原因是发出去的 `Content-Length` 比实际报文大**（例如函数节点里 `msg.headers = Object.assign({}, msg.headers, …)` 把上一跳 http request 的**响应头**（含 `content-length`）继承了进来 —— Node-RED 会把响应头写回 `msg.headers`，只要你不改动它就被忽略，一旦你复制/改写，它就成了本次请求头）。服务端在等根本不存在的字节，`client_body_timeout`（nginx 默认 60s）一到直接断开 → 客户端看到 `ECONNRESET / socket hang up`，而且**整 60 秒**。修法是 `delete msg.headers;` 再设一个干净的对象。判据和复现见下一节。

## 9. 裸 socket 探测（浏览器做不到的那一类）

浏览器不能设 `Content-Length` / `Host`，跨域还会被 CORS 挡；而"长度头不对 / 网关超时 / 服务端到底收没收到"恰恰只能用原始 HTTP 验证。用本机 pwsh 直接开 TCP：

```powershell
function Send-Raw($host_, $path, $headers, $body, $timeoutMs) {
  $bodyBytes = [Text.Encoding]::UTF8.GetBytes($body)
  $req = "POST $path HTTP/1.1`r`n$headers`r`n`r`n"
  $reqBytes = [Text.Encoding]::UTF8.GetBytes($req)
  $c = New-Object Net.Sockets.TcpClient
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $c.Connect($host_, 8010)
  $ns = $c.GetStream(); $ns.Write($reqBytes,0,$reqBytes.Length); $ns.Write($bodyBytes,0,$bodyBytes.Length); $ns.Flush()
  $c.ReceiveTimeout = $timeoutMs
  $buf = New-Object byte[] 65536; $sb = New-Object Text.StringBuilder; $err = ''
  try { $r = 0; while (($r = $ns.Read($buf,0,$buf.Length)) -gt 0) { [void]$sb.Append([Text.Encoding]::UTF8.GetString($buf,0,$r)); if ($sb.Length -gt 8000) { break } } } catch { $err = $_.Exception.Message }
  $sw.Stop(); $c.Close()
  [pscustomobject]@{ ms = $sw.ElapsedMilliseconds; err = $err; resp = $sb.ToString() }
}
```

判据（2026-11-30 实测同一台 nginx）：

| 请求 | 结果 | 结论 |
|---|---|---|
| 正确 `Content-Length` | 200，几十 ms | 路径/报文都没问题 |
| `Content-Length` 比实际**小** | 400（`Invalid JSON data: '{…` 被截断） | 快速失败 |
| `Content-Length` 比实际**大** | **整 60s 无任何响应，然后断开** | 就是 `socket hang up` 的成因 |
| 浏览器全套头（Host/Cookie/Origin）+ 正确长度 | 200 | 其它头无关，只有长度头致命 |

用法要点：

- 先拿**只读**接口试（如 `query/stock_quant`），别在生产写接口上试头部花样。
- 想复现"ESB 发出去的那一条"，就把它的报文长度算出来（UTF-8 字节数），再把 `Content-Length` 设成上一条响应头的值。
- 只改 `Content-Length` 的请求如果服务端已拒绝，就不会落到业务库——可以放心用只读接口验证机制。

## 10. 部署源码定位（只读；改文件属于发布动作，先问）

页面行为跟预期不一致时，先确认**部署的那份代码**长什么样，别拿旧包或记忆猜：

1. 找 nginx 前缀：`ps -ef | grep 'nginx: master'` 拿到 `-p <prefix> -c <conf>`；
   `<prefix>/conf/conf.d/server.conf` 里通常是 `root ../../pages/apps;`。
2. URL → 文件：`/bsm/html/x.html` 对应 `<prefix>/../../pages/apps/bsm/html/x.html`
   （实测在 `/home/dlmes/mom-v5-linux-<ver>/middleware/openresty-<ver>/` 这种位置）。
3. `pages/apps/bsm` 常常是**软链**到 `mom-bsm-svc-<ver>/bsm`：先 `ls -l pages/apps/bsm` 看指向，
   读/改都要落到软链目标里那份文件。
4. 只读取证：`sed -n '80,110p' <file>`、`md5sum <file>`。要和浏览器里凑到的比对，
   就 `chrome fetch` 同一个 URL 落盘再比 md5——本次两边一致（15288 字），说明没走缓存旧版。
5. 这些文件**一般 root 所有**：能看不能写。改页面属于发布，必须走用户的发布流程；
   「直接改线上文件」多数场景是禁止的，别自作主张。

