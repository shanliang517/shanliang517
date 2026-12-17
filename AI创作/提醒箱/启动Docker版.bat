@echo off
setlocal
cd /d "%~dp0"

rem ============================================================
rem  Reminder Box - Docker edition
rem  Double-click this file to build and start the container.
rem
rem  This file is intentionally ASCII-only and uses CRLF line
rem  endings, so it works with any Windows code page.
rem ============================================================

echo ==========================================
echo   Reminder Box - Docker edition
echo ==========================================
echo.

rem ---------- 1. Check docker command ----------
where docker >nul 2>nul
if errorlevel 1 (
  echo [ERROR] "docker" command not found.
  echo Please install Docker Desktop, then start it and run this file again:
  echo     https://www.docker.com/products/docker-desktop/
  echo.
  echo Tip: after installing, close this window and open a NEW one,
  echo      so the PATH change takes effect.
  echo.
  pause
  exit /b 1
)

docker info >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Docker is installed but not running.
  echo Start Docker Desktop, wait until the whale icon is steady,
  echo then run this file again.
  echo.
  pause
  exit /b 1
)

docker compose version >nul 2>nul
if errorlevel 1 (
  echo [ERROR] "docker compose" is not available.
  echo Please update Docker Desktop to a recent version.
  echo.
  pause
  exit /b 1
)

rem ---------- 2. Make sure config.json exists ----------
if not exist "config.json" (
  copy "config.example.json" "config.json" >nul
  echo [INFO] config.json was created from config.example.json.
  echo        To push reminders to WeCom, open config.json in Notepad,
  echo        fill in webhook_url, then run this file again.
  echo.
)

rem ---------- 3. Stop the old Windows scheduled task ----------
rem Otherwise the native Python service and Docker would push twice.
schtasks /query /tn ReminderBox >nul 2>nul
if not errorlevel 1 (
  schtasks /end /tn ReminderBox >nul 2>nul
  echo [INFO] Windows task "ReminderBox" was stopped.
  echo        If you switch to Docker permanently, uninstall it with:
  echo            python scripts\autostart_windows.py --uninstall
  echo.
  timeout /t 2 >nul
)

rem ---------- 4. Check whether port 8765 is in use ----------
netstat -ano | findstr ":8765" | findstr "LISTENING" >nul
if not errorlevel 1 (
  echo [ERROR] Port 8765 is already in use.
  echo Close the program that uses it (maybe the native Python version),
  echo or run:  python scripts\autostart_windows.py --uninstall
  echo.
  pause
  exit /b 1
)

rem ---------- 5. Build and start the container ----------
rem --force-recreate makes sure a new config.json takes effect.
echo Building and starting the container (first run may take a while)...
docker compose up -d --build --force-recreate
if errorlevel 1 (
  echo.
  echo [ERROR] Failed to start. Check the details with:
  echo     docker compose logs --tail 50
  echo.
  pause
  exit /b 1
)

rem ---------- 6. Wait for the service, then open the browser ----------
echo Waiting for the service...
for /l %%i in (1,1,30) do (
  curl -s -o NUL "http://127.0.0.1:8765/api/health"
  if not errorlevel 1 goto :ready
  timeout /t 1 >nul
)

echo [ERROR] Timed out waiting for the service. Recent logs:
docker compose logs --tail 30
echo.
pause
exit /b 1

:ready
start "" "http://127.0.0.1:8765"
echo.
echo Started: http://127.0.0.1:8765
echo Stop:    docker compose down
echo Logs:    docker compose logs -f
echo.
pause
exit /b 0
