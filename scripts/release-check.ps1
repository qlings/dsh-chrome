# release-check.ps1 — 发版前检查（只读，不改文件、不推送）
#
# 用法:
#   powershell -ExecutionPolicy Bypass -File .\scripts\release-check.ps1
#   powershell -ExecutionPolicy Bypass -File .\scripts\release-check.ps1 -Tag v1.41.0
#
# 检查:
#   1) 四处版本号一致：package.json / extension/manifest.json /
#      extension/page.js (PAGE_VERSION) / lib/index.js (VERSION)
#   2) CHANGELOG.md 顶部第一个版本就是当前版本
#   3) README / INSTALL / .github/RELEASE_BODY 的产物文件名没有旧版本残留，且有当前版本
#   4) 可选 -Tag：tag 去掉 v 后与 package.json 版本一致
#   5) .github/RELEASE_BODY.md 里同时列了 zip 和 tgz（当前版本）

param(
  [string]$Tag = ''
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$script:fail = 0

function Ok([string]$msg) { Write-Host "  OK   $msg" }
function Bad([string]$msg) { Write-Host "  ✗    $msg" -ForegroundColor Red; $script:fail++ }

function Read-Text([string]$rel) {
  return [IO.File]::ReadAllText((Join-Path $root $rel), [Text.Encoding]::UTF8)
}

$version = (Read-Text 'package.json' | ConvertFrom-Json).version
Write-Host "release-check: version $version"

# 1) 四处版本号
$vMan = (Read-Text 'extension\manifest.json' | ConvertFrom-Json).version
$idx = Read-Text 'lib\index.js'
$page = Read-Text 'extension\page.js'
$mIdx = [regex]::Match($idx, "VERSION\s*=\s*'([^']+)'")
$mPage = [regex]::Match($page, "PAGE_VERSION\s*=\s*'([^']+)'")
$vIdx = if ($mIdx.Success) { $mIdx.Groups[1].Value } else { '(missing)' }
$vPage = if ($mPage.Success) { $mPage.Groups[1].Value } else { '(missing)' }
if ($vMan -eq $version -and $vIdx -eq $version -and $vPage -eq $version) {
  Ok "四处版本号一致：$version"
} else {
  Bad "版本号不一致：package.json=$version manifest.json=$vMan lib/index.js=$vIdx extension/page.js=$vPage"
}

# 4) tag（可选）
if ($Tag -ne '') {
  $t = $Tag.Trim()
  if ($t.StartsWith('v')) { $t = $t.Substring(1) }
  if ($t -eq $version) { Ok "tag $Tag 与版本号一致" }
  else { Bad "tag $Tag 去掉 v 后是 $t，与 package.json=$version 不一致" }
}

# 2) CHANGELOG 顶部第一个版本
$cl = [IO.File]::ReadAllLines((Join-Path $root 'CHANGELOG.md'), [Text.Encoding]::UTF8)
$first = @($cl | Where-Object { $_ -match '^##\s+' } | Select-Object -First 1)
if ($first.Count -gt 0 -and $first[0] -match ('^##\s+' + [regex]::Escape($version) + '(\s|$)')) {
  Ok "CHANGELOG.md 顶部第一版本是 $version"
} else {
  Bad "CHANGELOG.md 顶部第一版本不是 $version（实际：$($first -join '')）"
}

# 3) 产物文件名：有旧版本残留就报，且每个文档至少提一个当前版本名
$docs = @('README.md', 'INSTALL.md', '.github\RELEASE_BODY.md')
$expected = @("dsh-chrome-extension-$version.zip", "dsh-chrome-$version.tgz")
foreach ($d in $docs) {
  $text = Read-Text $d
  $names = @([regex]::Matches($text, 'dsh-chrome(?:-extension)?-\d+\.\d+\.\d+\.(?:zip|tgz)') |
    ForEach-Object { $_.Value } | Sort-Object -Unique)
  $stale = @($names | Where-Object { $_ -notmatch ('-' + [regex]::Escape($version) + '\.') })
  if ($stale.Count -gt 0) {
    Bad "$d 有旧版本产物文件名：$($stale -join ', ')"
  } elseif (-not (($names -contains $expected[0]) -or ($names -contains $expected[1]))) {
    Bad "$d 里找不到 $version 的产物文件名"
  } else {
    Ok "$d 的产物文件名是当前版本"
  }
}

# 5) RELEASE_BODY 与 README 必须同时列出 zip 和 tgz
foreach ($d in @('README.md', '.github\RELEASE_BODY.md')) {
  $text = Read-Text $d
  $missing = @($expected | Where-Object { $text.IndexOf($_) -lt 0 })
  if ($missing.Count -gt 0) { Bad "$d 缺少：$($missing -join ', ')" }
  else { Ok "$d 同时列出 zip 与 tgz" }
}

# README 徽章里的版本
$readme = Read-Text 'README.md'
if ($readme -match ('package-' + [regex]::Escape($version) + '-blue\.svg')) { Ok 'README 徽章是当前版本' }
else { Bad 'README 徽章不是当前版本（package-<version>-blue.svg）' }

if ($script:fail -gt 0) {
  Write-Host "`n✗ release-check 失败：$($script:fail) 项" -ForegroundColor Red
  exit 1
}
Write-Host "`n✓ release-check OK ($version)" -ForegroundColor Green
