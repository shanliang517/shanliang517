@echo off
chcp 65001 >nul
rem ============================================================
rem  提醒箱：一键更新 Windows 开机自启任务
rem  双击运行即可。作用等同于在当前目录执行：
rem      python scripts\autostart_windows.py
rem ============================================================

cd /d "%~dp0"

where python >nul 2>nul
if errorlevel 1 (
  where py >nul 2>nul
  if errorlevel 1 (
    echo 没有找到 Python。请先安装 Python，并勾选 "Add python.exe to PATH"。
    pause
    exit /b 1
  )
  py scripts\autostart_windows.py
) else (
  python scripts\autostart_windows.py
)

echo.
pause
