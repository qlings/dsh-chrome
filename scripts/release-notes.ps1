# release-notes.ps1 — 从 CHANGELOG 抽「上一公开 Release 以来」的 Release 正文骨架
#
# 用法:
#   powershell -ExecutionPolicy Bypass -File .\scripts\release-notes.ps1
#   powershell -ExecutionPolicy Bypass -File .\scripts\release-notes.ps1 -Since v1.38.0
#   powershell -ExecutionPolicy Bypass -File .\scripts\release-notes.ps1 -Since v1.38.0 -Full -OutFile notes.md
#
# 默认把每个版本的第一段（通常是「任务：…」）带出来；-Full 带整节。
# 这只是骨架，发布前请改写成 .github/RELEASE_BODY.md 的正文并补升级注意/已知限制。

param(
  [string]$Since = '',
  [switch]$Full,
  [string]$OutFile = ''
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$version = ([IO.File]::ReadAllText((Join-Path $root 'package.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json).version

$lines = [IO.File]::ReadAllLines((Join-Path $root 'CHANGELOG.md'), [Text.Encoding]::UTF8)
$sections = @()
$curVersion = $null
$curTitle = ''
$buf = @()
foreach ($line in $lines) {
  $mm = [regex]::Match($line, '^##\s+(\d+\.\d+\.\d+)\s*(.*)$')
  if ($mm.Success) {
    if ($curVersion) {
      $sections += [pscustomobject]@{ Version = $curVersion; Title = $curTitle; Body = (($buf -join "`n").Trim()) }
    }
    $curVersion = $mm.Groups[1].Value
    $curTitle = $mm.Groups[2].Value.Trim()
    $buf = @()
  } elseif ($curVersion) {
    $buf += $line
  }
}
if ($curVersion) {
  $sections += [pscustomobject]@{ Version = $curVersion; Title = $curTitle; Body = (($buf -join "`n").Trim()) }
}

if (-not $Since) {
  # 自动找比当前版本小、版本号最大的 v* tag（通常是上一个公开 Release）
  $tags = @(& git -C $root tag --list 'v*' 2>$null)
  $cands = @()
  foreach ($t in $tags) {
    if ($t -match '^v(\d+\.\d+\.\d+)$') {
      $tv = [version]$Matches[1]
      if ($tv -lt [version]$version) { $cands += [pscustomobject]@{ Tag = $t; V = $tv } }
    }
  }
  if ($cands.Count -eq 0) { throw "找不到比 $version 更早的 v* tag；请用 -Since vX.Y.Z 指定" }
  $Since = ($cands | Sort-Object V -Descending | Select-Object -First 1).Tag
}
if (-not $Since.StartsWith('v')) { $Since = 'v' + $Since }
$sinceV = $Since.Substring(1)

$sel = @($sections | Where-Object {
  ([version]$_.Version -gt [version]$sinceV) -and ([version]$_.Version -le [version]$version)
})
$sel = @($sel | Sort-Object @{ Expression = { [version]$_.Version }; Descending = $true })
if ($sel.Count -eq 0) { throw "CHANGELOG 里找不到 ($sinceV, $version] 范围内的版本" }

$out = New-Object System.Collections.ArrayList
[void]$out.Add('## 这一版是什么')
[void]$out.Add('')
$labels = @($sel | ForEach-Object { '`' + $_.Version + '`' })
[void]$out.Add('`' + $version + '` 汇总上一个公开 Release（`' + $sinceV + '`）之后的 ' + ($labels -join '、') + '。')
foreach ($s in $sel) {
  [void]$out.Add('')
  [void]$out.Add('### ' + $s.Version + '：' + $s.Title)
  [void]$out.Add('')
  $bodyText = $s.Body
  if (-not $Full) {
    $paras = @($bodyText -split "(`r?`n){2,}" | Where-Object { $_.Trim() -ne '' })
    if ($paras.Count -gt 0) { $bodyText = $paras[0].Trim() }
  }
  [void]$out.Add($bodyText)
}
$text = ($out -join "`n") + "`n"

if ($OutFile -ne '') {
  $target = if ([IO.Path]::IsPathRooted($OutFile)) { $OutFile } else { Join-Path $root $OutFile }
  [IO.File]::WriteAllText($target, $text, (New-Object Text.UTF8Encoding($false)))
  Write-Host "已写入：$target ($($text.Length) 字)"
} else {
  Write-Output $text
}
