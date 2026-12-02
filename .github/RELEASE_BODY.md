## 装什么

| 文件 | 给谁 | 怎么用 |
|---|---|---|
| `dsh-chrome-extension-1.27.0.zip` | Chrome | 解压到固定目录 → `chrome://extensions` → 开发者模式 → 加载已解压的扩展程序 → 选 `dsh-chrome-extension/` |
| `dsh-chrome-1.27.0.tgz` | DSH | 解压到 `~/.dsh/profiles/desktop/node_modules/dsh-chrome`，再在 `cordis.patch.yml` 里插入 bundle |
| `SHA256SUMS.txt` | 校验 | `Get-FileHash .\dsh-chrome-extension-1.27.0.zip -Algorithm SHA256` 对一下 |

完整步骤（含权限、升级、排查）：[INSTALL.md](https://github.com/qlings/dsh-chrome/blob/main/INSTALL.md)。

## 这一版是什么

`1.27.0` 来自一次「MOM 批次追溯 HTML 页面验收」的复盘。业务 SQL 很快写完，时间全花在**截图尺寸对不上**和**测试页打不开**：

- **截图尺寸自证**：回执现在写「CSS 1920×999 / 文件 3840×1998 px · DPR 1.5 · 页面缩放 75%」，`detail` 同时给 `pixelWidth/pixelHeight/cssWidth/cssHeight/dpr/pageZoom`。文件像素与 CSS 差 >2px 时直接给黑边警告，不用再拿图片去猜。
- **`unit:"css"`**：按 `clip` 的 CSS 尺寸输出，页面缩放/DPR 不再把图放大；交付图/Word 插图直接可用。
- **`diag` 报视口**：`1920×999 CSS · 外框 1440×870 · DPR 1.5 · 页面缩放 75%`；缩放不是 100% 时提示截图会留黑边。
- **`emulate` 回读 + 补偿**：`setDeviceMetricsOverride` 的宽高是“缩放前”数值（传 1920×1080 实际 2560×1440）；现在会回读 `innerWidth/innerHeight`、按页面缩放补偿，并同时给“请求/实际”。新增 `zoom` 动作（`value` 0.25–5，1=100%）。
- **`query` 支持 `text`**：以前 `text` 被静默忽略，`query text:"间歇生产"` 返回 613 个元素（含 html/head/script）；现在只回“自己直接写着这段字”的可见元素，支持 `exact`。
- **截图超时/残影**：`captureRegion` 超时自动退回“不跨视口”重试；视口截图默认 `captureBeyondViewport=false`，减少重复页头/合成层残影。
- **`blob:`/`file:` 预警**：`open`/`navigate` 直接提示“content script 不注入，只能截图”；SKILL 补「同源页 `document.open/write/close`」测试配方。

1.26.0 的多 Vue 应用、单选表格、帧号提示，以及 1.25.x 的 `findKey`/探针 `f0:` 前缀都包含在内。

## 升级注意

- **扩展与 lib 都改了**（`extension/page.js`、`extension/executor.js`、`extension/cdp.js`、`lib/actions.js`、`lib/extra.js`、`lib/index.js`）：**重载扩展 + 目标页 F5 + 重启 DSH**。
- 判据：`diag` 里 `cs.pageVersion` 和 `status` 的扩展版本都应是 `1.27.0`。
- 页面缩放是浏览器级设置：升级后如果之前手动缩放过，先 `{"action":"zoom","value":1}` 还原到 100%，再截图对比。

## 已知限制

- 扩展只在**和 DSH 同一台机器**上有用，只连 `127.0.0.1`，不联外网。
- Chrome 只支持「加载已解压的扩展程序」，不支持双击 `crx`（原因见 INSTALL.md 附录）。
- 首次使用必须在扩展详情里把「网站访问权限」改成「在所有网站上」，否则不注入脚本。
- `blob:` 页面仍无法注入 content script（浏览器限制）；本版只做明确预警，不承诺 eval。

MIT License © 2026 QLing
