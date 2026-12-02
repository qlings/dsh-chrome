## 装什么

| 文件 | 给谁 | 怎么用 |
|---|---|---|
| `dsh-chrome-extension-1.26.0.zip` | Chrome | 解压到固定目录 → `chrome://extensions` → 开发者模式 → 加载已解压的扩展程序 → 选 `dsh-chrome-extension/` |
| `dsh-chrome-1.26.0.tgz` | DSH | 解压到 `~/.dsh/profiles/desktop/node_modules/dsh-chrome`，再在 `cordis.patch.yml` 里插入 bundle |
| `SHA256SUMS.txt` | 校验 | `Get-FileHash .\dsh-chrome-extension-1.26.0.zip -Algorithm SHA256` 对一下 |

完整步骤（含权限、升级、排查）：[INSTALL.md](https://github.com/qlings/dsh-chrome/blob/main/INSTALL.md)。

## 这一版是什么

`1.26.0` 来自一次真实排查：MOM「绩效指标配置 → 关联指标」弹窗里，单选框怎么点都不勾。业务原因（行 `id` 全为 null、单选框只回显 `rowKey`）很快查清，但过程被工具挡了四道：

- **弹窗是独立的 Vue 应用**（`h-dialog-select` 用 `createApp()` 挂到 body 下的空 div）：以前 `vue` 只认元素往上最近的实例 / `__vue_app__`，弹窗 DOM teleport 到 body 后连容器都不是祖先，`vue selector:".el-dialog .el-table"` 直接回「没找到 Vue 组件」。现在 `vue` 默认 `scope:"all"`，枚举页面上所有 `__vue_app__` 根一起搜，回执写「页面有 N 个 Vue 应用…这次看的是 #i」；`findKey` 也会先沿父链找、再跨应用搜。
- **`vue` 回执补帧号与遍历规模**：`frame=<id>`（与实际执行帧不一致时直接告警）＋「遍历了 N 个组件实例」，到上限时提示「可能没搜完」。上限参数化为 `maxNodes`（默认 1200）。
- **单选表格的 radio 点不亮**：`check` 失败时会识别「radio + 在表格里」——若行已经 `current-row`，直接说「行选中了但框没变，是只回显的写法」，并提示改点整行、点行也不亮就查行的 `rowKey`。
- **`outline` 看得到单选框了**：Element 把原生 input 设成 `opacity:0`，以前一刀切判不可见（17 个 radio 一个不列）；现在外层 label 可见就列出来，表格里的单选按行文本命名。
- 其余顺手修的：`networkLog` 空结果提示「弹窗早于探针打开，重开复现」；`sourceSearch` 默认扫 80 个脚本（上限 200）；`eval` 结果超 6000 字提示加 `saveTo`；SKILL 写明「带目录的相对 `saveTo` 按 profile 目录解析，不是会话工作区」。

1.25.1 的内容也都在：`vue` 补 `frame` 传递（门户里不再只搜壳页）；1.25.0 的探针 `f0:` 前缀、`findKey`、`mom-page-probe` 片段同样包含。

## 升级注意

- **扩展与 lib 都改了**（`extension/page.js`、`lib/extra.js`、`lib/actions.js`、`lib/index.js`）：**重载扩展 + 目标页 F5 + 重启 DSH**。
- 判据：`diag` 里 `cs.pageVersion` 和 `status` 的扩展版本都应是 `1.26.0`。
- 已经 seed 过旧片段的机器：`~/.dsh/chrome/snippets/` 里的副本不会被覆盖，要用新版删掉同名文件再调一次。

## 已知限制

- 扩展只在**和 DSH 同一台机器**上有用，只连 `127.0.0.1`，不联外网。
- Chrome 只支持「加载已解压的扩展程序」，不支持双击 `crx`（原因见 INSTALL.md 附录）。
- 首次使用必须在扩展详情里把「网站访问权限」改成「在所有网站上」，否则不注入脚本。

MIT License © 2026 QLing
