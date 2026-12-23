# 表格、行内按钮与弹窗

## 1. 三种读法，按场景选

| 场景 | 用法 | 说明 |
|---|---|---|
| 要点某一行/勾选 | `rows` | `{"action":"rows","in":"tbody tr","limit":20}`，一行一条 + ref + 勾选态 |
| 要表格正文 | `read` + `tables:"rows"` | 一行一条记录，表头单独一行；`tableRows`/`tableLimit` 控规模 |
| 要看整页内容 | `read` | 默认会把单元格拆成一行一格，表格页优先上面两种 |

## 2. 按行文本定位

```json
{"action":"check","rowText":"GY01-GWTEST01020260121171100","in":".el-table__body-wrapper .el-table__row",
 "target":"input[type=checkbox]","rowMatch":"includes"}
```

- `rowMatch`：`auto` / `equals` / `startswith` / `includes`；怕误命中写 `equals`。
- 命中多行：1.16.0 起可加 `index`（从 0 开始）直接指定第几行；错误回执也会提示。
- 行内按钮：`in` 行容器 + `rowText` + `target:"button:has-text('编辑')"` 不一定支持 `:has-text`，用 `target` 指到按钮的 class 或先 `rows` 拿 ref。

## 3. 选中态：click 还是 check

- 勾选框、开关：**用 `check`**（幂等，重复跑不会点反）。
- 表格行选中（`selection-change`）：必须点到 `input[type=checkbox]` 本体，`check` 默认就会找它；只点单元格不会触发 Element 的选中事件。
- 先盘点：`isChecked` 一次拿到 total/checkedCount/每行状态。

## 3.1 单选表格：单选框点不亮（Element Plus 单选列）

`HSingleTable` / `h-table` 的单选列是**只读回显**：

```html
<el-radio :value="rowKeyFn(row)" :model-value="clickRow ? rowKeyFn(clickRow) : null" />
```

没有 `@update:model-value`。所以：

- 点框只会让行变成 `current-row`（行高亮），框的 checked 由「行主键」决定；
- 1.26.0 起，`check` 失败时会直接点名这种情况（`radioInTable` / `rowSelected`），并提示改点整行；
- **正确操作**：点整行（`click` 不传 target，或 `click` 到该行的 `td`），再确认框亮了；
- **点行也不亮**：看行的 key。`rowKeyFn(row)` 为 `null`/`undefined` 时所有行同键，永远勾不上——常见于接口没返回 `id`/`code`（只有 `metricsId`/`metricsCode` 之类）。用 `vue` 的 `findKey:"clickRow"` 看行数据字段，或 `eval` 读 `row`。
- 这种弹窗里的表常在**另一个 Vue 应用**里（`createApp` 挂载）：`vue` 要 1.26.0+ 的 `scope:"all"` 才看得到，见 `references/vue-call.md` §1.1。

## 3.2 MOM HSingleTable：先选行再点按钮、`type` 填 value 不是 text（2026-12-23 实测）

在 MOM「生产制造单」（`BSM_productManufactureOrder`）上实测：

- `rows` 里的 `[ ] rN｜…` 是选择框状态。**只 `click` 整行只会高亮，不一定选中**，「报工」等工具条按钮仍然 disabled，点它会报 `ELEMENT_DISABLED`。
  正确：先 `selectRow`（`rowText:"SA01261217103"`，默认 `in:"tbody tr"`）或 `check` 行内 checkbox，再点按钮；按钮用 `outline` 里的 button `ref`。
- **`click text:"筛选"` 可能点到同文字的外层 `<div>`**：本次点后 query 仍发出 `conditions:"[]"`，筛选没有生效。用 `outline` 的 `button 筛选` ref 点，点完立刻用 `networkDetail` 看请求体，确认 `conditions` 真的带上了。
- **`type` 的填值参数是 `value`，不是 `text`**（`text` 是 `click` 按文字定位的参数）。如果写成
  `{"action":"type","ref":"e2","text":"SA01261217103"}`，`value` 缺省为空串，会把输入框清空——看起来像"填了又没了 / 对 Vue 受控输入不生效"。
  正确写法：`{"action":"type","ref":"e2","value":"SA01261217103","verify":true}`。填完用 `eval` 读 `input.value` 确认；Vue 页面如果仍被清空，可兜底用原生 setter + 派发事件：

  ```js
  (()=>{const e=document.querySelector('[data-dsh-ref="e2"]');
    e.value='SA01261217103';
    e.dispatchEvent(new Event('input',{bubbles:true}));
    e.dispatchEvent(new Event('change',{bubbles:true}));
    return e.value})()
  ```

  最后用 `networkDetail` 看真实请求体里的 `batchNum`/`conditions`，别只看回执的“已回读校验”。

## 4. 禁用按钮

1.16.0 起，点到 `disabled` / `aria-disabled="true"`（含祖先）会直接返回：

```
errorCode: ELEMENT_DISABLED
「编辑」当前是禁用状态（disabled / aria-disabled），点击不会触发任何行为。
先满足它的前置条件（例如先在表格里选中一行、勾选一条），或用 action=vue + call 直接调组件方法；
确认要硬点再加 force:true。
```

- 正确顺序：先 `check` 选中行 → 等按钮变为可用（`wait selector` 或重读 `outline`）→ 再 `click`。
- 不要 `el.disabled=false; el.click()`：Vue 的内部 disabled 计算没变，事件处理器仍会拒绝执行。
- 确实要绕过（只读演示）：`force:true`，但要知道页面状态不会因此改变。

## 5. 弹窗（ElDialog / Drawer / Teleport）

- 点击后先 `wait selector:".el-dialog"` 或 `wait text:"新增"`，再截图/填表。
- 浮层 teleport 到 `body`，同名 class 可能有多份：选择器加 `:not([style*="display: none"])`，或先筛可见元素。
- 关弹窗：点「取消」或右上角关闭；用 `press Escape` 有时更稳。
- 弹窗内容截不全：`screenshot` 用 `selector:".el-dialog"`，不要整屏。

### 5.1 display:none 的 iframe 里点按钮 + 走完弹窗（MOM 审批页实测 2026-11-27）

门户里的业务页经常挂在不可见的 iframe 上（用户切到别的标签后它还在），`outline` 会列 0 个元素、`click` 也点不到。打法：

```js
// ① 在目标帧里点按钮（frame 用 action=frames 拿）
[...document.querySelectorAll('button')].find(b => b.innerText.trim() === '同意').click();
// ② 读弹窗：.el-dialog 里按文字找确定；弹窗 visible 为 false 不影响点击
const dlg = document.querySelector('.el-dialog');
[...dlg.querySelectorAll('button')].find(b => b.innerText.trim() === '确定').click();
```

- **点完必须回查接口**：`networkLog{"filter":"task_approve"}` → `networkDetail{"filter":"task_approve","match":"path"}`，确认状态码与请求体；`el.click()` 不会报错，接口没发出去的话页面看起来一样。
- 提交类操作会让页面 `location.href` 跳转，**该帧的 frameId 立即作废**（再操作报 `FRAME_STALE`）；提交后重新 `frames`，或直接查接口确认结果。
- 需要填的输入框：先 `eval` 里读 `dlg.querySelectorAll('input,textarea')` 看当前值，再决定要不要改（很多弹窗默认已填「同意」）。

## 6. 表格排查清单

1. 表格在不在 iframe 里？（`frames`，或看 `read` 回执的 `frame:{auto:true}`）
2. 行容器选择器对不对？（Element 是 `.el-table__body-wrapper .el-table__row`；Ant 是 `.ant-table-tbody > tr`）
3. 文字是否被截断/换行？（`rowMatch:"includes"` + 唯一片段）
4. 是否有同名行？（加 `index` 或 `equals`）
5. 点完没反应？（看是否 disabled；看是否被浮层遮挡；加 `expect:{changed:true}`）

## 7. 同一区块多个同名按钮（Element Plus 折叠面板）

工单/详情页常把「消耗、退库、旧件退库」各做成一个 `el-collapse-item`，每块都有「新增/保存/删除/提交/刷新」。`click text:"提交"` 会命中多个，`outline` 里也看不出属于哪块。

按区块标题 scoping 最稳（2026-11-26 维修工单退库实测）：

```js
const sec = [...document.querySelectorAll('.el-collapse-item')]
  .find((x) => x.innerText.includes('备品备件退库'));
[...sec.querySelectorAll('button')].find((b) => b.innerText.trim() === '提交').click();
```

- 先确认勾选：`sec.querySelector('.el-table__body input[type=checkbox]').checked`；没勾就先 `check`，否则提交按钮即使可点也会被前端拦下。
- 同名按钮尽量别用坐标点击：折叠面板一滚动，坐标就失效。
- `outline` 对 Node-RED 画布这类几万个可交互元素的页面基本不可用；直接在 `eval` 里 scoping 更快（Node-RED 的调试见 `mom-backend.md` §8）。
- Vue 组件实例取不到（`__vueParentComponent` 为空）时，不要硬递归 vnode：先 `vue` + `selector`，仍不行就退回 DOM scoping。
