## 装什么

| 文件 | 给谁 | 怎么用 |
|---|---|---|
| `dsh-chrome-extension-1.25.1.zip` | Chrome | 解压到固定目录 → `chrome://extensions` → 开发者模式 → 加载已解压的扩展程序 → 选 `dsh-chrome-extension/` |
| `dsh-chrome-1.25.1.tgz` | DSH | 解压到 `~/.dsh/profiles/desktop/node_modules/dsh-chrome`，再在 `cordis.patch.yml` 里插入 bundle |
| `SHA256SUMS.txt` | 校验 | `Get-FileHash .\dsh-chrome-extension-1.25.1.zip -Algorithm SHA256` 对一下 |

完整步骤（含权限、升级、排查）：[INSTALL.md](https://github.com/qlings/dsh-chrome/blob/main/INSTALL.md)。

## 这一版是什么

`1.25.1` 是发版后现场验证 1.25.0 的 `findKey` 时抓到的一个老 bug：

- **`vue` 动作从来没把 `frame` 传下去**（`sourceSearch` 传了，`vue` 漏了）。门户/壳页的业务页都在 iframe 里，所以 `vue` 一直在**顶层壳页**上找组件：`tree` 给的是壳页的树，`findKey:"searchForm"` 永远 miss，`pick` 只能 pick 到壳页的 `elementLocale`。
- 现在 `vue` 认 `frame`；找不到组件、或 `findKey` 未命中且没给 `frame` 时，回执直接提示「门户业务页在 iframe 里，先 `frames` 拿 frameId」。

1.25.0 的内容也都在（从 1.25.0 升上来的用户只需要看这条）：

- **探针 id 顶层也带帧号**：`#f0:p4` / `#f<帧号>:p<n>`，`networkDetail` 回执写「帧：f0（顶层）· 探针 id …」，同号探针在别的帧也有时列候选并提示重查（以前顶层是裸 `#p4`，照它写成 `f4:p4` 会静默拿到另一条请求）。
- **`vue` 新增 `findKey`**：按 `setupState`/`$data` 键名定位组件并回值；`dataOf` 合并 `setupState`，`setup()` 组件的数据终于看得见。
- **新增片段 `mom-page-probe`**：一次给出 URL 参数、`PAGECODE`、实际调过的接口、根组件，以及 page.js 里有没有读 URL 参数。
- 文档：`mom-backend.md` 增 §5.2（MOM 的 `HSingleTable` 不读 URL 参数）与 §10（部署源码定位，只读）。

## 升级注意

- **只改了 `lib/extra.js`**（另有版本号）：**重启 DSH** 即生效。
- 版本号抬了，顺手在 `chrome://extensions` 点刷新箭头 + 目标页 **F5**，避免 `diag` 报「页面脚本旧」。
- 判据：`diag` 里 `cs.pageVersion` 和 `status` 的扩展版本都应是 `1.25.1`。
- 已经 seed 过旧片段的机器：`~/.dsh/chrome/snippets/` 里的副本不会被覆盖，要用新版删掉同名文件再调一次。

## 已知限制

- 扩展只在**和 DSH 同一台机器**上有用，只连 `127.0.0.1`，不联外网。
- Chrome 只支持「加载已解压的扩展程序」，不支持双击 `crx`（原因见 INSTALL.md 附录）。
- 首次使用必须在扩展详情里把「网站访问权限」改成「在所有网站上」，否则不注入脚本。

MIT License © 2026 QLing
