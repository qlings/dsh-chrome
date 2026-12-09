# 截图与落盘

## 1. 默认目录

- 截图不带 `saveTo`：`~/.dsh/chrome/shots/`
- `pdf` / `mhtml` / `value` / `eval` / `fetch` / `sourceSearch`：`~/.dsh/chrome/out/`（或 `saveTo` 指定路径）
- 1.16.0 起 `screenshot` 也支持 `saveTo`，规则与其它动作一致：纯文件名进 `out/`，带目录/盘符/`~` 按路径写。

```json
{"action":"screenshot","clip":{"x":0,"y":0,"width":1920,"height":900}}
{"action":"screenshot","selector":"#panel","saveTo":"./shots/panel.png"}
{"action":"screenshot","fullPage":true,"format":"jpeg","quality":80,"saveTo":"C:/work/full.jpg"}
```

## 2. 尺寸与像素（1.27.0 补）

- `clip` 的单位是 **CSS 像素**；文件实际像素通常 = clip × DPR（Windows 150% 缩放时 DPR=1.5，2K 屏常为 2）。
- **Chrome 页面缩放会叠加**：缩放 75% 时 `innerWidth=1920 / outerWidth=1440`，`Page.captureScreenshot` 仍按设备像素出图（3840），页面却只画 2880（CSS×1.5），右下 25% 是黑的。`diag` 会打印“页面缩放 75%”，截图回执会打印 `CSS 1920×999 / 文件 3840×1998 px`。
- 要固定 CSS 尺寸：`unit:"css"`，输出 = clip×scale 的 CSS 像素，不再随 DPR/缩放变大。
- `scale` 按最终像素算（`scale:0.5` 输出一半）；`unit:"css"` 与 `scale` 可叠加。
- 回执的 `detail` 同时给 `pixelWidth/pixelHeight`（PNG/JPEG 头解析的真实值）与 `cssWidth/cssHeight/dpr/pageZoom`；文件名里的 `宽x高` 也用真实像素。
- 只截元素：`selector`，会先滚进视口再按文档坐标裁；元素找不到会回退整屏并在回执标注。
- 页面缩放用 `{"action":"zoom","value":1}` 还原；`emulate` 的 width/height 是“缩放前”尺寸，1.27.0 会回读实际并尽量补偿。

### 2.1 缩放≠100% 时的「重复画面」：`auto` 也救不了（2026-12-09 实测）

现场：页面缩放 80%（`innerWidth=1800`），`{"unit":"auto","clip":{"x":0,"y":0,"width":1800,"height":560}}`。
`auto` 确实把页面临时切到 100%（回执：`页面缩放 100%（截图时临时切到 100%，已恢复 80%）`），
但出图是 1800×560 里**同一页面印了两份**（各约 900 宽）。

原因（推断，未逐层验证）：切到 100% 后视口只有 1440 CSS 宽，而 `clip` 还是按 80% 时的 1800 给的，
超出视口的部分被 `captureBeyondViewport` 又拼了一份。同一标签改成先
`{"action":"zoom","value":1}` 再 `{"unit":"css","clip":{"width":1440,...}}` 就正常。

所以顺序是：**先 `zoom 1` → `diag` 看 100% 下的视口宽 → `clip` 不超过它 → `unit:"css"`**。
`unit:"auto"/"zoom100"` 只是省了一步手动切缩放，不会替你收窄 `clip`。

## 3. 常见问题

| 现象 | 原因 | 处理 |
|---|---|---|
| 截出「四宫格/重复画面」 | 页面还在合成/多 iframe 重绘，CDP 拿到旧帧；`captureBeyondViewport` 拼了合成层 | 重拍一次；先 `wait time:0.3` 或等元素稳定；用 `clip` 限定视口（1.27.0 视口截图默认不跨视口） |
| 「两份页面」并排（含 `unit:"auto"`） | 页面缩放≠100%，切到 100% 后 `clip` 超出视口宽，超出部分被再拼一份 | 先 `zoom 1`，按 100% 下的视口宽给 `clip` 并用 `unit:"css"`（见 §2.1） |
| 右下角大面积黑边 | 页面缩放≠100%，文件按设备像素、画面只画 CSS×DPR | 看 `diag` 的“页面缩放”；加 `unit:"css"`，或 `zoom value:1`，或按 `pixelWidth/cssWidth` 裁掉黑边 |
| 截图比预期大 | DPR 或页面缩放 | 用 `scale`/`unit:"css"`；别拿文件尺寸反推 CSS |
| 整页截图超时 | 页面过长/图多/在重渲染 | 回执会退回视口截图；改用 `clip` 分段截；换新标签 |
| 截图 CDP_TIMEOUT | 页面重渲染/合成层卡住 | 1.27.0 自动退回不跨视口重试；仍失败等稳定后重拍 |
| 弹窗没截到 | 点击后弹窗还没渲染 | 点完 `wait selector:".el-dialog"` 再截 |
| 图片全黑 | 页面在后台/被遮挡且 CDP 不可用 | 先 `diag` 看 CDP；切到前台再截 |

## 4. 建议流程（写文档/留证）

1. `navigate` + `wait selector` 等关键元素。
2. `screenshot` + `clip`（固定 1920×900 视口内容区）+ `saveTo` 到工作区。
3. 若用于 Word/PDF，统一 `scale:1`，后期再压缩，不要截二次缩放图。

## 5. 其它导出

- `pdf`：整页 PDF，适合留证；打印背景用 `printBackground:true`。
- `mhtml`：单文件离线存档，可当文本 grep。
- 大响应正文：`fetch` + `saveTo`，不要灌进上下文。
