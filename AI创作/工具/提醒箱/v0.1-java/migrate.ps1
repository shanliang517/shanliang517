# ============================================================
# 一键迁移（Windows）：把旧版（v0.0-python 或上一版 Java）的配置与数据
# 搬到当前 v0.1-java 目录
# ------------------------------------------------------------
# 由 migrate.bat 调用，也可以直接运行：
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\migrate.ps1
#
# 没给 --from 时：先找 ..\v0.0-python，再在同级目录里找唯一的旧版目录；
# 也可以把旧版文件夹直接拖到 migrate.bat 上。
# ============================================================
$ErrorActionPreference = 'Stop'

$root = $PSScriptRoot
if (-not $root) {
  $root = Split-Path -Parent $MyInvocation.MyCommand.Path
}
Set-Location -LiteralPath $root

function Show-Usage {
  Write-Host ""
  Write-Host "用法：migrate.bat [旧版目录] [选项]"
  Write-Host ""
  Write-Host "  --from DIR     指定旧版目录；不给时先找 ..\v0.0-python，再自动找同级旧版目录"
  Write-Host "  --overwrite    新版已有同名数据文件时也覆盖（默认跳过）"
  Write-Host "  --start        迁移完成后直接启动新版"
  Write-Host "  --help         显示这段说明"
  Write-Host ""
  Write-Host "也可以直接把旧版文件夹拖到 migrate.bat 上，等价于 --from。"
}

function Fail([string]$message) {
  Write-Host "[ERROR] $message" -ForegroundColor Red
  exit 1
}

# ---------- 参数 ----------
$From = '..\v0.0-python'
$FromGiven = $false
$Overwrite = $false
$StartIt = $false

$i = 0
while ($i -lt $args.Count) {
  $raw = [string]$args[$i]
  $a = $raw.ToLowerInvariant()
  if ($a -eq '--from' -or $a -eq '-from') {
    if ($i + 1 -ge $args.Count) {
      Fail '--from 后面要跟旧版目录'
    }
    $From = [string]$args[$i + 1]
    $FromGiven = $true
    $i += 2
  } elseif ($a -eq '--overwrite' -or $a -eq '-overwrite') {
    $Overwrite = $true
    $i += 1
  } elseif ($a -eq '--start' -or $a -eq '-start') {
    $StartIt = $true
    $i += 1
  } elseif ($a -eq '--help' -or $a -eq '-h' -or $a -eq '-help' -or $a -eq '/?') {
    Show-Usage
    exit 0
  } else {
    if (Test-Path -LiteralPath $raw -PathType Container) {
      $From = $raw
      $FromGiven = $true
      $i += 1
    } else {
      Write-Host "[ERROR] 未知参数：$raw" -ForegroundColor Red
      Show-Usage
      exit 1
    }
  }
}

# ---------- 自动识别旧版目录 ----------
if (-not $FromGiven) {
  $parent = Split-Path -Parent $root
  $def = $null
  if ($parent) { $def = Join-Path $parent 'v0.0-python' }

  if ($def -and ((Test-Path -LiteralPath (Join-Path $def 'config.json')) -or (Test-Path -LiteralPath (Join-Path $def 'data')))) {
    $From = $def
  } else {
    $cands = @()
    if ($parent) {
      $cands = @(Get-ChildItem -LiteralPath $parent -ErrorAction SilentlyContinue | Where-Object {
        $_.PSIsContainer -and
        ($_.FullName.TrimEnd('\') -ine $root.TrimEnd('\')) -and
        ((Test-Path -LiteralPath (Join-Path $_.FullName 'config.json')) -or (Test-Path -LiteralPath (Join-Path $_.FullName 'data')))
      } | ForEach-Object { $_.FullName })
    }

    if ($cands.Count -eq 1) {
      $From = $cands[0]
      Write-Host "自动识别到旧版目录：$From"
    } elseif ($cands.Count -gt 1) {
      Write-Host "检测到多个可能的旧版目录：" -ForegroundColor Yellow
      foreach ($c in $cands) { Write-Host "  $c" }
      Fail "请用 --from 指定要迁移的目录"
    } else {
      Fail "没有找到旧版目录（默认 ..\v0.0-python 不存在）。`n        可以把旧版文件夹直接拖到 migrate.bat 上，或用 --from 指定`n        如果旧版就是当前目录，直接运行 start.bat 即可，不需要迁移"
    }
  }
}

# ---------- 检查旧版目录 ----------
$srcPath = $null
try {
  $srcPath = (Resolve-Path -LiteralPath $From -ErrorAction Stop).Path
} catch {
  Fail "找不到旧版目录：$From`n        用 --from 指定，或把旧版文件夹拖到 migrate.bat 上"
}

if ($srcPath.TrimEnd('\') -ieq $root.TrimEnd('\')) {
  Fail '旧版目录就是当前目录：数据已经在用，直接运行 start.bat 即可，不需要迁移。'
}

$oldCfg = Join-Path $srcPath 'config.json'
$oldData = Join-Path $srcPath 'data'
if ((-not (Test-Path -LiteralPath $oldCfg)) -and (-not (Test-Path -LiteralPath $oldData))) {
  Fail "$srcPath 里既没有 config.json 也没有 data 目录，不像是旧版安装目录。`n        请先运行一次旧版生成数据，或用 --from 指向正确目录"
}

# ---------- 备份 ----------
$ts = Get-Date -Format 'yyyyMMdd-HHmmss'
$bk = Join-Path $root ('backup\migrate-' + $ts)
New-Item -ItemType Directory -Path $bk -Force | Out-Null

Write-Host "旧版目录：$srcPath"
Write-Host "新版目录：$root"
Write-Host "备份目录：$bk"
Write-Host ""

$newCfg = Join-Path $root 'config.json'
$newData = Join-Path $root 'data'

if (Test-Path -LiteralPath $newCfg) {
  Copy-Item -LiteralPath $newCfg -Destination (Join-Path $bk 'config.json.new') -Force
}
if (Test-Path -LiteralPath $oldCfg) {
  Copy-Item -LiteralPath $oldCfg -Destination (Join-Path $bk 'config.json.old') -Force
}
if (Test-Path -LiteralPath $newData) {
  Copy-Item -LiteralPath $newData -Destination (Join-Path $bk 'data.new') -Recurse -Force
}
if (Test-Path -LiteralPath $oldData) {
  Copy-Item -LiteralPath $oldData -Destination (Join-Path $bk 'data.old') -Recurse -Force
}

# ---------- 配置 ----------
if (Test-Path -LiteralPath $oldCfg) {
  Copy-Item -LiteralPath $oldCfg -Destination $newCfg -Force
  Write-Host "配置：已写入旧版 config.json（原文件在 $bk）"
} else {
  Write-Host "配置：旧版没有 config.json，保留新版；首次启动会自动生成"
}

# ---------- 数据 ----------
if (-not (Test-Path -LiteralPath $newData)) {
  New-Item -ItemType Directory -Path $newData -Force | Out-Null
}

foreach ($name in @('store.json', 'sent.json', 'tasks.json')) {
  $s = Join-Path $oldData $name
  if (-not (Test-Path -LiteralPath $s)) { continue }
  $d = Join-Path $newData $name
  if ((Test-Path -LiteralPath $d) -and (-not $Overwrite)) {
    Write-Host "数据：$name 已存在，跳过（需要覆盖请加 --overwrite）"
    continue
  }
  Copy-Item -LiteralPath $s -Destination $d -Force
  Write-Host "数据：$name 已写入"
}

# ---------- 端口检查 ----------
$port = 8765
if (Test-Path -LiteralPath $newCfg) {
  try {
    $conf = Get-Content -LiteralPath $newCfg -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($conf.port) { $port = [int]$conf.port }
  } catch { }
}

$inUse = $false
try {
  $listen = Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction Stop
  if ($listen) { $inUse = $true }
} catch {
  $hit = & netstat -ano | Select-String -Pattern ":$port\s+.*LISTENING"
  if ($hit) { $inUse = $true }
}

Write-Host ""
if ($inUse) {
  Write-Host "[警告] 端口 $port 仍被占用，多半是旧版还在运行。" -ForegroundColor Yellow
  Write-Host "       请先关掉旧版，否则新版启动会失败，也可能重复推送。"
} else {
  Write-Host "端口 $port 当前空闲。"
}

Write-Host ""
Write-Host "迁移完成。浏览器里的提醒不用搬："
Write-Host "  - 端口保持 $port 不变，用同一个浏览器打开 http://127.0.0.1:$port"
Write-Host "  - 第一次打开 /tasks 时，旧「完成记录」会自动转成周任务（只执行一次）"
Write-Host "  - 换了电脑或浏览器时，用旧版页面的「导出备份」到新版「导入备份」"

if ((-not $StartIt) -and (-not $inUse)) {
  Write-Host ""
  $ans = Read-Host "现在启动新版？[Y/n]"
  if ($null -eq $ans) { $ans = '' }
  $ans = $ans.Trim()
  if ($ans -eq '' -or $ans -match '^(y|yes)$') { $StartIt = $true }
}

if ($StartIt) {
  if ($inUse) {
    Write-Host ""
    Write-Host "[ERROR] 端口被占用，已跳过启动。关掉旧版后再运行 start.bat" -ForegroundColor Red
    exit 1
  }
  Write-Host ""
  Write-Host "启动新版..."
  Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', 'start.bat' -WorkingDirectory $root
  exit 0
}

Write-Host ""
Write-Host "下一步：start.bat"
exit 0
