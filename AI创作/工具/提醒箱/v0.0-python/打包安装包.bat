@echo off
setlocal
cd /d "%~dp0"

rem ============================================================
rem  Reminder Box - rebuild exe and create a Windows installer
rem  Requirements:
rem    1. Python (only for building the exe)
rem    2. Inno Setup 6 (only for building the installer)
rem       https://jrsoftware.org/isdl.php
rem  Output: installer\ReminderBox-Setup.exe
rem  This file is ASCII-only with CRLF line endings.
rem ============================================================

echo ==========================================
echo   Reminder Box - exe and installer build
echo ==========================================
echo.

rem ---------- 1. Rebuild the exe from the latest source ----------
rem stdin is redirected from NUL so the pause in build_exe.bat does not
rem block this unattended build.
call build_exe.bat <nul
if errorlevel 1 (
  echo [ERROR] Exe build failed. Fix the error above and try again.
  echo.
  pause
  exit /b 1
)
if not exist "ReminderBox.exe" (
  echo [ERROR] ReminderBox.exe was not created.
  pause
  exit /b 1
)

rem ---------- 2. Find Inno Setup compiler ----------
set "ISCC="
where ISCC.exe >nul 2>nul
if not errorlevel 1 set "ISCC=ISCC.exe"
if not defined ISCC if exist "%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe" set "ISCC=%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe"
if not defined ISCC if exist "%ProgramFiles%\Inno Setup 6\ISCC.exe" set "ISCC=%ProgramFiles%\Inno Setup 6\ISCC.exe"
if not defined ISCC if exist "%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe" set "ISCC=%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe"

if not defined ISCC (
  echo [ERROR] Inno Setup 6 was not found.
  echo Install it from https://jrsoftware.org/isdl.php
  echo Keep the default install location, then run this file again.
  echo.
  pause
  exit /b 1
)

rem ---------- 3. Compile the installer ----------
echo.
echo Building the installer...
"%ISCC%" "ReminderBox.iss"
if errorlevel 1 (
  echo.
  echo [ERROR] Installer build failed. See the messages above.
  pause
  exit /b 1
)

echo.
echo Done: %~dp0installer\ReminderBox-Setup.exe
echo The installer can run on computers without Python.
echo Existing config.json and data\ are preserved during upgrades.
echo.
pause
exit /b 0
