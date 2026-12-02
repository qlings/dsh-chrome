## 装什么

| 文件 | 给谁 | 怎么用 |
|---|---|---|
| `dsh-chrome-extension-1.25.0.zip` | Chrome | 解压到固定目录 → `chrome://extensions` → 开发者模式 → 加载已解压的扩展程序 → 选 `dsh-chrome-extension/` |
| `dsh-chrome-1.25.0.tgz` | DSH | 解压到 `~/.dsh/profiles/desktop/node_modules/dsh-chrome`，再在 `cordis.patch.yml` 里插入 bundle |
| `SHA256SUMS.txt` | 校验 | `Get-FileHash .\dsh-chrome-extension-1.25.0.zip -Algorithm SHA256` 对一下 |

完整步骤（含权限、升级、排查）：[INSTALL.md](https://github.com/qlings/dsh-chrome/blob/main/INSTALL.md)。

## 这一版是什么

`1.25.0` 全是排查「报表跳转要带筛选」时被自己的工具磨出来的三件事：

- **探针 id 顶层也带帧号**：日志里顶层原来显示裸 `#p4`，iframe 里的 `p4` 却是另一条请求；照裸 id 手写成 `f4:p4` 会静默拿到 f4 的那条（实测拿到的是天气接口）。现在一律 `#f0:p4` / `#f<帧号>:p<n>`，`networkDetail` 回执写明「帧：f0（顶层）· 探针 id f0:p4」，同号探针在别的帧也有时列候选并提示怎么重查。
- **`vue` 新增 `findKey`**：按 `setupState`/`$data` 的键名定位组件（`{"action":"vue","findKey":"searchForm"}`），回组件名、路径和当前值，不用再手写 `_vnode.component → subTree` 遍历。顺带修了 `dataOf` 只取 `$data` 的问题——`setup()` 组件的 `$data` 是空对象，以前这类组件的 data 键列表和 pick 全是空的。
- **新增片段 `mom-page-probe`**：一次给出 URL 参数、`window.PAGECODE`、页面实际调过的 `/api/v1/…`、根组件，以及**页面 page.js 里有没有读 URL 参数**（`GetQueryString` 命中），判断「能不能靠地址带筛选」从三次 fetch 变成一次调用。
- 文档：`references/mom-backend.md` 补 §5.2（MOM 的 `HSingleTable` 不读 URL 参数；`#POSTDATA` 只在调用方没传 data 时生效）与 §10（部署源码在服务器哪、只读怎么看）；`SKILL.md` 错误码表补「探针 id 拿到同号但不同帧」这一条。

## 升级注意

- **扩展和 `lib/` 都有改动**（`executor.js`/`page.js` + `lib/extra.js`/`lib/index.js`）：`chrome://extensions` 点刷新箭头 → 目标页 **F5** → 重启 DSH，三步都要做。
- 只升级扩展：`chrome://extensions` 点刷新箭头，再到目标页 **F5**（只重载扩展不刷页面，旧标签里还是旧脚本）。
- 只升级插件（`lib/` 有改动）：重启 DSH。
- 两边版本尽量一致；`diag` 里 `cs.pageVersion` 和 `status` 的扩展版本都应是 `1.25.0`。
- 已经 seed 过旧片段的机器：`~/.dsh/chrome/snippets/` 里的副本不会被覆盖。要用新版 `mom-page-probe`，删掉该目录下的同名文件再调一次即可。

## 已知限制

- 扩展只在**和 DSH 同一台机器**上有用，只连 `127.0.0.1`，不联外网。
- Chrome 只支持「加载已解压的扩展程序」，不支持双击 `crx`（原因见 INSTALL.md 附录）。
- 首次使用必须在扩展详情里把「网站访问权限」改成「在所有网站上」，否则不注入脚本。

MIT License © 2026 QLing
