# 构建与打包

面向改代码 / 发版的人。使用者看 [INSTALL.md](INSTALL.md)。

## 1. 没有构建步骤

这是刻意的设计：

- **零依赖**：`lib/` 和 `extension/` 只用 Node 内置模块和浏览器原生 API，没有 `node_modules`。
- **零打包**：`lib/` 是原生 ESM，由 DSH 直接 `import`；`extension/` 是原生 MV3，Chrome 直接加载。
- **零转译**：没有 TypeScript、没有 bundler、没有 minify。发布物里的代码和你读到的源码逐字一致。

所以「构建」只剩一件事：**把同一份源码按两种布局装进两个压缩包**。

| 产物 | 布局 | 谁用 |
|---|---|---|
| `dsh-chrome-extension-<v>.zip` | 顶层目录 `dsh-chrome-extension/` | 用户在 `chrome://extensions` 里「加载已解压的扩展程序」 |
| `dsh-chrome-<v>.tgz` | npm 布局，顶层 `package/` | 解压到 DSH profile 的 `node_modules/dsh-chrome` |

## 2. 一键打包

```powershell
# 完整打包（含自测）
powershell -ExecutionPolicy Bypass -File .\scripts\build.ps1

# 跳过自测（测试在 CI 里单独跑过时）
powershell -ExecutionPolicy Bypass -File .\scripts\build.ps1 -SkipTests

# 换输出目录
powershell -ExecutionPolicy Bypass -File .\scripts\build.ps1 -OutDir D:\tmp\dist

# 先清掉 OutDir 里旧版本的 zip/tgz 与 SHA256SUMS.txt，再打包
powershell -ExecutionPolicy Bypass -File .\scripts\build.ps1 -Clean
```

脚本做五件事，任何一步不对就红字退出（不会产出半成品）：

1. **版本号四处一致**：`package.json` / `extension/manifest.json` / `extension/page.js` 的 `PAGE_VERSION` / `lib/index.js` 的 `VERSION`。
2. **体检**：两个 JSON 可解析、且**不带 UTF-8 BOM**（BOM 会让 DSH 读不了 bundle 清单，表现为 `chrome` 工具整个不注册）。
3. **自测**：`node --test tests/*.test.mjs`，全部测试文件必须全绿。找不到 node 直接失败（可用 `DSH_NODE` 指定 node.exe；也会自动找本机 DSH 自带的 node）；只有显式传 `-SkipTests` 才跳过。
4. **打包**：生成上面两个文件。
5. **校验和**：写 `dist/SHA256SUMS.txt`。

产物（`dist/` 已被 `.gitignore` 排除，不进仓库）：

```text
dist/
├── dsh-chrome-extension-1.22.0.zip   ~101 KB
├── dsh-chrome-1.22.0.tgz             ~201 KB
└── SHA256SUMS.txt
```

> **PowerShell 版本**：`scripts/*.ps1` 兼容 Windows PowerShell 5.1 和 PowerShell 7，所以文件是 **UTF-8 带 BOM** 保存的（5.1 不带 BOM 会把中文读成乱码并报语法错）。改这些脚本时别把 BOM 去掉。其他文件（JSON / JS / Markdown）一律 UTF-8 无 BOM。

## 3. 手动打包（不想用脚本）

扩展 zip——关键是顶层目录名，解压后必须是 `dsh-chrome-extension/manifest.json`：

```powershell
$stage = "$env:TEMP\dsh-ext"
Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force "$stage\dsh-chrome-extension" | Out-Null
Copy-Item .\extension\* "$stage\dsh-chrome-extension" -Recurse
Compress-Archive -Path "$stage\dsh-chrome-extension" -DestinationPath .\dsh-chrome-extension-1.22.0.zip
```

插件 tgz——npm 包里根目录必须叫 `package/`：

```powershell
$stage = "$env:TEMP\dsh-pkg\package"
New-Item -ItemType Directory -Force $stage | Out-Null
Copy-Item .\lib,.\extension,.\references,.\SKILL.md,.\README.md,.\LICENSE,.\cordis.patch.yml,.\package.json $stage -Recurse
tar -czf .\dsh-chrome-1.22.0.tgz -C (Split-Path $stage) package
```

## 4. 测试

```powershell
node --test tests/*.test.mjs
```

当前 23 个文件，全部是**无浏览器的单元测试**：假 DOM、假桥、假 `chrome.*`。覆盖动作分发、错误码、桥的队列与鉴权、CDP 事件时序、netBlock 钩子、页面函数（read/outline/click/check/tables）、skill 注册、JSONL 脱敏。

| 文件 | 盯的东西 |
|---|---|
| `actions.test.mjs` | 读分页、截断安全、ref 失效、超时语义、cookies |
| `bridge.test.mjs` | 掉线即时报 `EXT_OFFLINE`、队列清理、`/cmd` 鉴权、僵尸桥接管 |
| `cdp.test.mjs` | 导航事件、键盘、弹窗、网络、pdf/mhtml、截图回退、CSP 下 eval 回退 |
| `extra.test.mjs` | hover/storage/highlight/networkDetail/replay 的回执与脱敏 |
| `fetch.test.mjs` / `fetchplan.test.mjs` | 批量抓取、落盘、`shape` 结构摘录 |
| `netblock.test.mjs` | 只登记不发、dryRun、XHR 与 fetch 两条路径 |
| `netlog.test.mjs` | 过滤再截断、折叠、`unique` |
| `newactions.test.mjs` | frames/rows/downloads/tabEvents/sourceSearch/vue |
| `page.test.mjs` | 页面函数本体：ref 稳定、多匹配、表格按行展开 |
| `probe.test.mjs` / `probe-detail.test.mjs` | 探针记录与凭据打码 |
| `schema.test.mjs` | 工具参数表与扩展命令面一一对应（漏接直接失败） |
| `skill.test.mjs` | SKILL.md 解析、provider 注册、rank、提示语 |
| `tabevents.test.mjs` | 标签创建/关闭留证 |
| `v114.test.mjs` | 片段、超时抢救、authFrom、版本方向 |
| `flow-health.test.mjs` | 活动流程离屏、离群坐标、未声明 env、敏感 debug、旧 wires 回归 |
| `clipboard.test.mjs` | captureClipboard 的 MAIN-world hook、还原与函数序列化自包含 |

真机冒烟（不进 CI，需要真 Chrome）：`diag` → `frames` → `read` → `outline` → `rows` → `check` → `flow`。

## 5. 发版流程

1. 改版本号，**四处一起改**：`package.json`、`extension/manifest.json`、`extension/page.js`（`PAGE_VERSION`）、`lib/index.js`（`VERSION`）。`scripts/build.ps1` 与 `scripts/release-check.ps1` 都会校验四处。
2. 在 `CHANGELOG.md` 顶部加一节，写清「哪次真实任务卡住了 / 现在怎么解」；同时改 `.github/RELEASE_BODY.md`（CI 建 Release 用的正文，下载表里有版本号）、`README.md` / `INSTALL.md` 的版本号与体积。
   上一个公开 Release 之后跨了多个版本时，先用
   `powershell -ExecutionPolicy Bypass -File .\scripts\release-notes.ps1 -Since v1.38.0`
   生成「各版本标题 + 第一段」骨架，再润色成正文；`-Full` 会带整节 CHANGELOG。
3. 跑发版前检查和打包：

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\release-check.ps1 -Tag v1.41.0
   powershell -ExecutionPolicy Bypass -File .\scripts\build.ps1
   ```

   `release-check` 校验四处版本号、CHANGELOG 顶部版本、README/INSTALL/RELEASE_BODY 里的产物文件名没有旧版本残留，以及可选 `-Tag` 与版本一致。
4. 提交并打 tag：

   ```powershell
   # 只加本次发布相关文件；先 git diff --staged 和 git show --stat 确认
   # 没有密钥、备份、dist/ 等不该进仓库的内容
   git add package.json extension lib SKILL.md references README.md INSTALL.md BUILD.md CHANGELOG.md docs .github
   git commit -m "release: v1.41.0"
   git tag v1.41.0
   ```

5. **推送：不要用 `git push --tags`**（本地还留着 `pre-opt-*` / `pre-skill-plugin-*` 等调试 tag，会一起推上 GitHub）。用：

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\push-release.ps1
   ```

   它只推 `main` 和 `v<package.json 的 version>`，再用 `git ls-remote` 回读 remote main/tag 确认。手工等价：
   `git push origin main` + `git push origin v1.41.0`，然后核对远端 refs。`git push` 的进度写在 stderr，
   PowerShell/工具可能显示 exit 1——**以 `ls-remote` 为准**。`-DryRun` 可先看要推的引用。

6. 推送 tag 后，`.github/workflows/release.yml` 会自动：发版前检查 → 跑测试 → 打包 → 建 Release → 上传 `zip` / `tgz` / `SHA256SUMS.txt`。
   等它跑完并验收：

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\release-status.ps1 -Tag v1.41.0 -WaitSeconds 180 -VerifyHash
   ```

   它会轮询这个 tag 的 workflow run（等 `completed` 并确认 `success`），确认 Release 已发布、三个附件齐全；
   `-VerifyHash` 还会下载附件按 `SHA256SUMS.txt` 逐个比对。走公开 GitHub API，设 `GITHUB_TOKEN` 可避开 rate limit。

   也可以手动建 Release 并上传 `dist/` 里的三个文件，记得在说明里写升级注意事项。

## 6. 目录里哪些东西会发布

| 路径 | 进 git | 进扩展 zip | 进插件 tgz |
|---|---|---|---|
| `extension/` | ✅ | ✅（顶层 `dsh-chrome-extension/`） | ✅ |
| `lib/` | ✅ | — | ✅ |
| `SKILL.md` / `references/` / `snippets/` | ✅ | — | ✅ |
| `cordis.patch.yml` / `package.json` / `README.md` / `LICENSE` | ✅ | — | ✅ |
| `tests/` / `scripts/` / `docs/` / `.github/` | ✅ | — | — |
| `dist/` / `node_modules/` / 日志 / 备份 | ❌（`.gitignore`） | — | — |

扩展 zip 里只有 `extension/` 的 14 个文件，不含测试和文档——Chrome 只需要能跑的那几个。
插件 tgz 必须包含 `snippets/`：`lib/actions.js` 会从这里把内置片段（含 `flow-health.js`）复制到 `~/.dsh/chrome/snippets/`；漏掉后已安装用户首次调用会找不到内置片段。

## 7. 只在本机的技能文档

`~/.dsh/skills/` 下的 `esb-interface-backup`、`node-red-flow-edit`、`xterminal-mcp` 等技能是**工作机本机文档**：不属于 dsh-chrome 仓库，也不进扩展 zip / 插件 tgz / GitHub Release。`esb-interface-backup` 没有 GitHub remote；`xterminal-mcp` 有本地 `.git`，但 `SKILL.md` / `scripts/mcp.ps1` 因嵌入本地 MCP token 被 `.gitignore` 排除。

**发版时不需要、也不应该把这些技能推到 dsh-chrome 的 GitHub**。要改就直接改 `~/.dsh/skills/...` 的本机文件。
