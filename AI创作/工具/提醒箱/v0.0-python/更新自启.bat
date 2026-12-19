@echo off
setlocal
cd /d "%~dp0"

rem ============================================================
rem  Reminder Box - update Windows autostart task
rem  Double-click this file to register / update the scheduled task.
rem
rem  This file is intentionally ASCII-only and uses CRLF line
rem  endings, so it works with any Windows code page.
rem ============================================================

echo ==========================================
echo   Reminder Box - update autostart
echo ==========================================
echo.

where python >nul 2>nul
if errorlevel 1 (
  where py >nul 2>nul
  if errorlevel 1 (
    echo [ERROR] Python not found.
    echo Install Python from https://www.python.org/ and check
    echo "Add python.exe to PATH" during setup, then run this file again.
    echo.
    pause
    exit /b 1
  )
  py scripts\autostart_windows.py
) else (
  python scripts\autostart_windows.py
)

echo.
pause
