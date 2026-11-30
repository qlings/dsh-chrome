## 装什么

| 文件 | 给谁 | 怎么用 |
|---|---|---|
| `dsh-chrome-extension-1.22.0.zip` | Chrome | 解压到固定目录 → `chrome://extensions` → 开发者模式 → 加载已解压的扩展程序 → 选 `dsh-chrome-extension/` |
| `dsh-chrome-1.22.0.tgz` | DSH | 解压到 `~/.dsh/profiles/desktop/node_modules/dsh-chrome`，再在 `cordis.patch.yml` 里插入 bundle |
| `SHA256SUMS.txt` | 校验 | `Get-FileHash .\dsh-chrome-extension-1.22.0.zip -Algorithm SHA256` 对一下 |

完整步骤（含权限、升级、排查）：[INSTALL.md](https://github.com/qlings/dsh-chrome/blob/main/INSTALL.md)。

## 这一版是什么

`1.22.0` 修的是「会悄悄做错事」的四处：`replay` 不再把截断的请求体/URL 当原文重发（命中截断报 `REPLAY_INCOMPLETE`，要真重放必须显式传完整值）；`fetch`/`networkDetail`/`replay` 落盘统一为「错误页另存 `.err.html`、截断另存 `.partial.txt`、目标不覆盖、临时文件原子改名」；页面 `fetch` 不再无条件回传完整 JSON（超过 300KB 标 `jsonOmitted`，避免撑爆桥的 8MB 回传上限）；桥新增 `/ack` 投递确认，已投递的命令不再重投，超时清掉队列副本，长命令不会堆副本、SW 重启后也不会把写操作再执行一遍。文档补了高危/低频动作的安全分级，并修正安装文档里的端口、密码和权限表述。

## 升级注意

- **1.22.0 扩展和 `lib/` 都有改动**（`cdp.js`/`probe.js`/`executor.js`/`page.js`/`background.js` + `lib/`）：`chrome://extensions` 点刷新箭头 → 目标页 **F5** → 重启 DSH，三步都要做。
- 只升级扩展：`chrome://extensions` 点刷新箭头，再到目标页 **F5**（只重载扩展不刷页面，旧标签里还是旧脚本）。
- 只升级插件（`lib/` 有改动）：重启 DSH。
- 两边版本尽量一致；`diag` 里 `cs.pageVersion` 和 `status` 的扩展版本都应是 `1.22.0`。

## 已知限制

- 扩展只在**和 DSH 同一台机器**上有用，只连 `127.0.0.1`，不联外网。
- Chrome 只支持「加载已解压的扩展程序」，不支持双击 `crx`（原因见 INSTALL.md 附录）。
- 首次使用必须在扩展详情里把「网站访问权限」改成「在所有网站上」，否则不注入脚本。

MIT License © 2026 QLing
