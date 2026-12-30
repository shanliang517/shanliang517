# ============================================================
# 一键迁移（Windows）：把 v0.0-python 的配置与数据搬到 v0.1-java
# ------------------------------------------------------------
# 由 migrate.bat 调用，也可以直接运行：
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\migrate.ps1
#
# 做的事情：
#   1. 备份旧版 config.json / data，以及新版将要被覆盖的文件
#   2. 用旧版 config.json 覆盖（端口、Webhook、提醒时间都沿用）
#   3. 复制 data\store.json、sent.json、tasks.json（已存在的默认跳过）
#   4. 检查端口占用，提示浏览器数据为何能直接沿用
#   5. 可选：迁移完直接启动新版
# ============================================================
$ErrorActionPreference = 'Stop'

$root = $PSScriptRoot
if (-not $root) {
  $root = Split-Path -Parent $MyInvocation.MyCommand.Path
}
Set-Location -LiteralPath $root

function Show-Usage {
  Write-Host ""
  Write-Host "用法：migrate.bat [选项]"
  Write-Host ""
  Write-Host "  --from DIR     指定旧版目录，默认 ..\v0.0-python"
  Write-Host "  --overwrite    新版已有同名数据文件时也覆盖（默认跳过）"
  Write-Host "  --start        迁移完成后直接启动新版"
  Write-Host "  --help         显示这段说明"
}

function Fail([string]$message) {
  Write-Host "[ERROR] $message" -ForegroundColor Red
  exit 1
}

# ---------- 参数 ----------
$From = '..\v0.0-python'
$Overwrite = $false
$StartIt = $false

$i = 0
while ($i -lt $args.Count) {
  $a = ([string]$args[$i]).ToLowerInvariant()
  if ($a -eq '--from' -or $a -eq '-from') {
    if ($i + 1 -ge $args.Count) {
      Fail '--from 后面要跟旧版目录'
    }
    $From = [string]$args[$i + 1]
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
    Write-Host "[ERROR] 未知参数：$a" -ForegroundColor Red
    Show-Usage
    exit 1
  }
}

# ---------- 检查旧版目录 ----------
$srcPath = $null
try {
  $srcPath = (Resolve-Path -LiteralPath $From -ErrorAction Stop).Path
} catch {
  Fail "找不到旧版目录：$From`n        用 --from 指定，例如 migrate.bat --from ..\v0.0-python"
}

if ($srcPath.TrimEnd('\') -ieq $root.TrimEnd('\')) {
  Fail '旧版目录不能是当前目录'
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
