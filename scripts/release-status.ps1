# release-status.ps1 — 推送 tag 后的发布验收
#
# 用法:
#   powershell -ExecutionPolicy Bypass -File .\scripts\release-status.ps1 -Tag v1.41.0 -WaitSeconds 180
#   powershell -ExecutionPolicy Bypass -File .\scripts\release-status.ps1 -Tag v1.41.0 -VerifyHash
#   powershell -ExecutionPolicy Bypass -File .\scripts\release-status.ps1 -Tag v1.41.0 -WaitSeconds 180 -VerifyHash
#
# 做的事:
#   1) 轮询 tag 对应的 release workflow（push 事件），等它 completed；确认 conclusion=success
#   2) 确认 GitHub Release 已发布（非 draft），并核验三个附件齐全
#   3) -VerifyHash：下载 zip/tgz 和 SHA256SUMS.txt，逐个比对 SHA256
#
# 走公开 GitHub API；遇到 rate limit 或私有仓库时，设 GITHUB_TOKEN 环境变量。

param(
  [string]$Tag = '',
  [int]$WaitSeconds = 0,
  [switch]$VerifyHash,
  [string]$Repo = 'qlings/dsh-chrome'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

if ($Tag -eq '') {
  $version = ([IO.File]::ReadAllText((Join-Path $root 'package.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json).version
  $Tag = "v$version"
}
$tagNoV = $Tag.TrimStart('v')

$headers = @{
  'User-Agent' = 'dsh-chrome-release-status'
  'Accept'     = 'application/vnd.github+json'
}
if ($env:GITHUB_TOKEN) { $headers['Authorization'] = "Bearer $($env:GITHUB_TOKEN)" }

function Api([string]$path) {
  return Invoke-RestMethod -Uri ('https://api.github.com/repos/' + $Repo + $path) -Headers $headers -UseBasicParsing -TimeoutSec 30
}

$url = 'https://github.com/' + $Repo
Write-Host "release-status: $Repo / $Tag"

# 1) 等 release workflow
$deadline = (Get-Date).AddSeconds($WaitSeconds)
$run = $null
while ($true) {
  $runs = Api "/actions/runs?event=push&branch=$Tag&per_page=5"
  $cand = @($runs.workflow_runs | Where-Object { $_.head_branch -eq $Tag })
  if ($cand.Count -gt 0) {
    $run = $cand[0]
    if ($run.status -eq 'completed') { break }
  }
  if ((Get-Date) -ge $deadline) {
    if ($run -eq $null) { throw "没找到 tag $Tag 的 push workflow run（刚 push 可能要等几秒；加大 -WaitSeconds 再试）" }
    throw "workflow 仍在 $($run.status)（等 $WaitSeconds 秒还没结束）；稍后重跑本脚本"
  }
  Start-Sleep -Seconds 5
}

Write-Host "  workflow run: $($run.html_url)"
if ($run.conclusion -ne 'success') {
  Write-Host "  ✗ workflow conclusion = $($run.conclusion)" -ForegroundColor Red
  exit 1
}
Write-Host "  ✓ workflow success（run $($run.id)）" -ForegroundColor Green

# 2) Release 与附件
try { $rel = Api "/releases/tags/$Tag" }
catch { throw "找不到 Release $Tag（workflow 建 Release 可能还在完成中；稍后再试）" }
if ($rel.draft -eq $true) { throw "Release $Tag 还是 draft" }
if (-not $rel.published_at) { throw "Release $Tag 还没 published" }
Write-Host "  ✓ Release 已发布：$($rel.html_url)" -ForegroundColor Green

$expected = @("dsh-chrome-extension-$tagNoV.zip", "dsh-chrome-$tagNoV.tgz", 'SHA256SUMS.txt')
$assetMap = @{}
foreach ($name in $expected) {
  $a = @($rel.assets | Where-Object { $_.name -eq $name } | Select-Object -First 1)
  if ($a.Count -eq 0) {
    Write-Host "  ✗ Release 缺附件：$name" -ForegroundColor Red
    exit 1
  }
  $assetMap[$name] = $a[0]
  Write-Host "  ✓ $name ($($a[0].size) bytes)"
}

# 3) 下载并核对 SHA256
if ($VerifyHash) {
  $tmp = Join-Path $env:TEMP ('dsh-release-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force $tmp | Out-Null
  try {
    $sumPath = Join-Path $tmp 'SHA256SUMS.txt'
    Invoke-WebRequest -Uri $assetMap['SHA256SUMS.txt'].browser_download_url -OutFile $sumPath -UseBasicParsing -TimeoutSec 60
    $sumLines = [IO.File]::ReadAllLines($sumPath, [Text.Encoding]::UTF8) | Where-Object { $_.Trim() -ne '' }
    $sumMap = @{}
    foreach ($line in $sumLines) {
      $m = [regex]::Match($line, '^([0-9a-fA-F]{64})\s+\*?(.+)$')
      if ($m.Success) { $sumMap[$m.Groups[2].Value.Trim()] = $m.Groups[1].Value.ToLower() }
    }
    foreach ($name in @("dsh-chrome-extension-$tagNoV.zip", "dsh-chrome-$tagNoV.tgz")) {
      if (-not $sumMap.ContainsKey($name)) { throw "SHA256SUMS.txt 里没有 $name" }
      $p = Join-Path $tmp $name
      Invoke-WebRequest -Uri $assetMap[$name].browser_download_url -OutFile $p -UseBasicParsing -TimeoutSec 180
      $actual = (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLower()
      if ($actual -ne $sumMap[$name]) {
        Write-Host "  ✗ $name SHA256 不一致：实际 $actual / SHA256SUMS $($sumMap[$name])" -ForegroundColor Red
        exit 1
      }
      Write-Host "  ✓ $name SHA256 = $actual"
    }
  } finally {
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
}

Write-Host "`n✓ release-status OK：$url/releases/tag/$Tag" -ForegroundColor Green
