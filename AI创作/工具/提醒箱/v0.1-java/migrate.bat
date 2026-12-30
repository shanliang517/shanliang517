@echo off
rem One-click migration wrapper. The real logic lives in migrate.ps1,
rem so the batch file stays ASCII-only and safe for cmd to parse.
setlocal
cd /d "%~dp0"

where powershell >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Windows PowerShell not found.
  echo         Use migrate.ps1 with PowerShell 5.1 or newer, or migrate.sh on Linux/macOS.
  pause
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0migrate.ps1" %*
set "CODE=%errorlevel%"

echo.
pause
exit /b %CODE%
