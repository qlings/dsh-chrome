# push-release.ps1 — 只推 main + 本版 v<version> tag，并回读远端确认
#
# 用法:
#   powershell -ExecutionPolicy Bypass -File .\scripts\push-release.ps1
#   powershell -ExecutionPolicy Bypass -File .\scripts\push-release.ps1 -DryRun
#
# 为什么不用 `git push origin main --tags`：本地可能有 pre-opt-* / pre-skill-* 等
# 调试 tag，--tags 会一并推上 GitHub。这里只推 main 和当前 package.json 版本号的 tag。
# 另外 git 把进度写到 stderr，PowerShell/工具可能因此显示 exit 1；
# 本脚本用 cmd 捕获 git 的退出码，再用 git ls-remote 回读远端 refs 作为最终判据。

param(
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root

$version = ([IO.File]::ReadAllText((Join-Path $root 'package.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json).version
$tag = "v$version"

$branch = (& git rev-parse --abbrev-ref HEAD 2>$null).Trim()
if ($branch -ne 'main') { throw "当前分支是 $branch；发版只从 main 推送（先 git switch main）" }

$dirty = @(& git status --porcelain 2>$null) -join "`n"
if ($dirty.Trim() -ne '') { throw "工作区有未提交改动；先提交再推`n$dirty" }

& git rev-parse -q --verify "refs/tags/$tag" *> $null
if ($LASTEXITCODE -ne 0) { throw "本地没有 tag $tag；先 git tag $tag" }

$head = (& git rev-parse HEAD 2>$null).Trim()
$tagCommit = (& git rev-parse "$tag^{commit}" 2>$null).Trim()
if ($tagCommit -ne $head) {
  Write-Host "  ! tag $tag 指向 $($tagCommit.Substring(0,8))，HEAD 是 $($head.Substring(0,8))（发版后又提交过时正常）" -ForegroundColor Yellow
}

$remoteUrl = (& git remote get-url origin 2>$null).Trim()
if ($LASTEXITCODE -ne 0 -or $remoteUrl -eq '') { throw '没有名为 origin 的 remote' }
Write-Host "推送 main + $tag → $remoteUrl"
Write-Host "  HEAD = $head"
if ($DryRun) {
  Write-Host "  [DryRun] 只会推 refs/heads/main 和 refs/tags/$tag；没有真正推送。"
  exit 0
}

# 用 cmd /c 把 git 的 stderr 并成 stdout；不会再被 PowerShell 当成终止错误。
$pushOut = & cmd /c "git push origin main $tag 2>&1"
$code = $LASTEXITCODE
$pushOut | ForEach-Object { Write-Host "  $_" }
if ($code -ne 0) {
  throw "git push 失败（cmd exit $code）。先 git ls-remote origin 看看远端实际状态，别直接重试写操作。"
}

# 回读远端 refs 确认（这是最可靠的判据）
$ls = @(& git ls-remote origin 'refs/heads/main' "refs/tags/$tag" 2>$null | Where-Object { $_ -match '^\S+\s+\S+' })
$map = @{}
foreach ($line in $ls) {
  $parts = $line -split "`t"
  if ($parts.Count -ge 2) { $map[$parts[1]] = $parts[0] }
}
$remoteMain = $map['refs/heads/main']
$remoteTag = $map["refs/tags/$tag"]
$localTagObj = (& git rev-parse $tag 2>$null).Trim()
if ($remoteMain -ne $head) {
  throw "远端 main 是 $remoteMain，不是本地 HEAD $head（推送可能没到远端）"
}
if ($remoteTag -ne $localTagObj) {
  throw "远端 tag $tag 是 $remoteTag，本地是 $localTagObj（不一致）"
}
Write-Host "`n✓ 远端 main = $remoteMain" -ForegroundColor Green
Write-Host "✓ 远端 tag $tag = $remoteTag" -ForegroundColor Green
Write-Host "下一步：powershell -ExecutionPolicy Bypass -File .\scripts\release-status.ps1 -Tag $tag -WaitSeconds 180 -VerifyHash"
