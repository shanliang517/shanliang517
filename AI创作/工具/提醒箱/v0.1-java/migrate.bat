@echo off
rem ============================================================
rem 一键迁移：把 v0.0-python 的配置与数据搬到当前 v0.1-java 目录
rem ------------------------------------------------------------
rem 做的事情：
rem   1. 备份旧版 config.json / data，以及新版将要被覆盖的文件
rem   2. 用旧版 config.json 覆盖（端口、Webhook、提醒时间都沿用）
rem   3. 复制 data\store.json、sent.json、tasks.json（已存在的默认跳过）
rem   4. 检查端口占用，提示浏览器数据为何能直接沿用
rem   5. 可选：迁移完直接启动新版
rem
rem 浏览器里的提醒（IndexedDB）不需要搬：只要端口不变、浏览器不变，
rem 新版打开就能读到；旧「完成记录」会在第一次打开 /tasks 时自动迁移。
rem ============================================================
chcp 65001 >nul
setlocal EnableDelayedExpansion
cd /d "%~dp0"

set "SRC=..\v0.0-python"
set "DO_START=0"
set "OVERWRITE=0"

:parse
if "%~1"=="" goto ready
if /i "%~1"=="--from" goto arg_from
if /i "%~1"=="--overwrite" ( set "OVERWRITE=1" & shift & goto parse )
if /i "%~1"=="--start" ( set "DO_START=1" & shift & goto parse )
if /i "%~1"=="-h" goto usage
if /i "%~1"=="--help" goto usage
echo [ERROR] 未知参数：%~1
goto usage

:arg_from
if "%~2"=="" (
  echo [ERROR] --from 后面要跟旧版目录
  exit /b 1
)
set "SRC=%~2"
shift
shift
goto parse

:ready
if not exist "%SRC%\" (
  echo [ERROR] 找不到旧版目录：%SRC%
  echo         用 --from 指定，例如 migrate.bat --from ..\v0.0-python
  exit /b 1
)
if not exist "%SRC%\config.json" if not exist "%SRC%\data\" (
  echo [ERROR] %SRC% 里既没有 config.json 也没有 data\，不像是旧版安装目录
  echo         请先运行一次旧版生成数据，或用 --from 指向正确目录
  exit /b 1
)

for %%I in ("%SRC%") do set "SRC_FULL=%%~fI"
for %%I in ("%CD%") do set "ROOT_FULL=%%~fI"
if /i "!SRC_FULL!"=="!ROOT_FULL!" (
  echo [ERROR] 旧版目录不能是当前目录
  exit /b 1
)

set "TS="
for /f "usebackq delims=" %%i in (`powershell -NoProfile -Command "Get-Date -Format yyyyMMdd-HHmmss"`) do set "TS=%%i"
if "!TS!"=="" set "TS=manual"
set "BK=backup\migrate-!TS!"

echo 旧版目录：!SRC_FULL!
echo 新版目录：!ROOT_FULL!
echo 备份目录：!BK!
echo.

rem ---------- 1. 备份 ----------
if not exist "backup" mkdir "backup"
mkdir "!BK!" 2>nul
if exist config.json copy /Y config.json "!BK!\config.json.new" >nul
if exist "%SRC%\config.json" copy /Y "%SRC%\config.json" "!BK!\config.json.old" >nul
if exist data xcopy data "!BK!\data.new" /E /I /Y >nul
if exist "%SRC%\data" xcopy "%SRC%\data" "!BK!\data.old" /E /I /Y >nul

rem ---------- 2. 配置 ----------
if exist "%SRC%\config.json" (
  copy /Y "%SRC%\config.json" config.json >nul
  echo 配置：已写入旧版 config.json（原文件在 !BK!）
) else (
  echo 配置：旧版没有 config.json，保留新版；首次启动会自动生成
)

rem ---------- 3. 数据 ----------
if not exist data mkdir data
call :copy_data store.json
call :copy_data sent.json
call :copy_data tasks.json

rem ---------- 4. 端口检查 ----------
set "PORT="
if exist config.json (
  for /f "tokens=2 delims=:," %%p in ('findstr "port" config.json') do set "PORT=%%p"
)
if defined PORT set "PORT=!PORT: =!"
if not defined PORT set "PORT=8765"

set "IN_USE=0"
for /f "delims=" %%l in ('netstat -ano ^| findstr ":!PORT! " ^| findstr "LISTENING"') do set "IN_USE=1"

echo.
if "!IN_USE!"=="1" (
  echo [警告] 端口 !PORT! 仍被占用，多半是旧版还在运行。
  echo     请先关掉旧版，否则新版启动会失败，也可能重复推送。
) else (
  echo 端口 !PORT! 当前空闲。
)

echo.
echo 迁移完成。浏览器里的提醒不用搬：
echo   - 端口保持 !PORT! 不变，用同一个浏览器打开 http://127.0.0.1:!PORT!
echo   - 第一次打开 /tasks 时，旧「完成记录」会自动转成周任务（只执行一次）
echo   - 换了电脑或浏览器时，用旧版页面的「导出备份」到新版「导入备份」

if "%DO_START%"=="0" (
  if "!IN_USE!"=="0" (
    choice /C YN /N /M "现在启动新版？(Y/N) "
    if not errorlevel 2 set "DO_START=1"
  )
)

if "%DO_START%"=="1" (
  if "!IN_USE!"=="1" (
    echo.
    echo [ERROR] 端口被占用，已跳过启动。关掉旧版后再运行 start.bat
    exit /b 1
  )
  echo.
  echo 启动新版...
  call start.bat
  exit /b 0
)

echo.
echo 下一步：start.bat
exit /b 0

rem ---------- 子过程 ----------
:copy_data
if not exist "%SRC%\data\%~1" exit /b 0
if exist "data\%~1" if "%OVERWRITE%"=="1" goto copy_data_do
if exist "data\%~1" (
  echo 数据：%~1 已存在，跳过（需要覆盖请加 --overwrite）
  exit /b 0
)
:copy_data_do
copy /Y "%SRC%\data\%~1" "data\%~1" >nul
echo 数据：%~1 已写入
exit /b 0

:usage
echo.
echo 用法：migrate.bat [选项]
echo.
echo   --from DIR     指定旧版目录，默认 ..\v0.0-python
echo   --overwrite    新版已有同名数据文件时也覆盖（默认跳过）
echo   --start        迁移完成后直接启动新版
echo   -h, --help     显示这段说明
exit /b 0
