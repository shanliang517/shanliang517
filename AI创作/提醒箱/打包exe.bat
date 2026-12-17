@echo off
setlocal
cd /d "%~dp0"

rem ============================================================
rem  Reminder Box - build a standalone Windows exe
rem  Requires Python on this computer (only for building).
rem
rem  The exe is written to this folder as ReminderBox.exe.
rem  It bundles Python and the web page, so it can run on
rem  computers without Python installed.
rem
rem  This file is ASCII-only with CRLF line endings.
rem ============================================================

echo ==========================================
echo   Reminder Box - build Windows exe
echo ==========================================
echo.

rem ---------- 1. Find Python ----------
set "PY=python"
where python >nul 2>nul
if errorlevel 1 (
  where py >nul 2>nul
  if errorlevel 1 (
    echo [ERROR] Python not found.
    echo Install it from https://www.python.org/ and check
    echo "Add python.exe to PATH" during setup, then run this file again.
    echo.
    pause
    exit /b 1
  )
  set "PY=py"
)

rem ---------- 2. Install PyInstaller if needed ----------
"%PY%" -c "import PyInstaller" >nul 2>nul
if errorlevel 1 (
  echo Installing PyInstaller, please wait...
  "%PY%" -m pip install pyinstaller
  if errorlevel 1 (
    echo.
    echo [ERROR] Failed to install PyInstaller.
    echo Check your network connection, then run this file again.
    echo.
    pause
    exit /b 1
  )
)

rem ---------- 3. Build one-file exe ----------
echo Building ReminderBox.exe, this may take a few minutes...
"%PY%" -m PyInstaller --noconfirm --clean --onefile --console ^
  --name ReminderBox --icon "%~dp0icon.ico" --distpath . --workpath build --specpath build ^
  --add-data "%~dp0web;web" start.py
if errorlevel 1 (
  echo.
  echo [ERROR] Build failed. See the messages above.
  echo If ReminderBox.exe is currently running, close it and try again.
  echo.
  pause
  exit /b 1
)

echo.
echo Done: %~dp0ReminderBox.exe
echo Double-click ReminderBox.exe to start.
echo It will create config.json and a data folder next to itself.
echo.
pause
exit /b 0
