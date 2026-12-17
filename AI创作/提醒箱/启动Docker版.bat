@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ==========================================
echo   提醒箱 Docker 版
echo ==========================================
echo.

rem ------------------------------------------------------------
rem 1. 检查 Docker Desktop 是否已经启动
rem ------------------------------------------------------------
docker info >nul 2>nul
if errorlevel 1 (
  echo [错误] 没有连上 Docker。
  echo 请先启动 Docker Desktop，等右下角鲸鱼图标显示运行中，再双击本文件。
  echo.
  pause
  exit /b 1
)

rem ------------------------------------------------------------
rem 2. 确保 config.json 存在
rem    首次运行时从 config.example.json 复制一份
rem ------------------------------------------------------------
if not exist "config.json" (
  copy "config.example.json" "config.json" >nul
  echo [提示] 首次运行，已生成 config.json。
  echo        需要推送到企业微信的话，用记事本打开 config.json，
  echo        填好 webhook_url 后重新双击本文件即可。
  echo.
)

rem ------------------------------------------------------------
rem 3. 停掉旧的 Windows 计划任务，避免同一批提醒被推送两次
rem ------------------------------------------------------------
schtasks /query /tn ReminderBox >nul 2>nul
if not errorlevel 1 (
  schtasks /end /tn ReminderBox >nul 2>nul
  echo [提示] 已临时停止 Windows 计划任务 ReminderBox。
  echo        如果以后都改用 Docker 版，建议卸载它：
  echo            python scripts\autostart_windows.py --uninstall
  echo.
  timeout /t 2 >nul
)

rem ------------------------------------------------------------
rem 4. 检查 8765 端口是否被其它程序占用
rem ------------------------------------------------------------
netstat -ano | findstr ":8765" | findstr "LISTENING" >nul
if not errorlevel 1 (
  echo [错误] 端口 8765 已被占用，Docker 版无法启动。
  echo 可能是本地 Python 版还在运行，请先在任务管理器里结束对应的 python.exe，
  echo 或执行：python scripts\autostart_windows.py --uninstall
  echo.
  pause
  exit /b 1
)

rem ------------------------------------------------------------
rem 5. 构建并后台启动容器
rem    --force-recreate 保证改了 config.json 后重启能读到新配置
rem ------------------------------------------------------------
echo 正在构建并启动容器（第一次会慢一些，请耐心等待）...
docker compose up -d --build --force-recreate
if errorlevel 1 (
  echo.
  echo [错误] 启动失败。可以查看详细日志：
  echo     docker compose logs --tail 50
  echo.
  pause
  exit /b 1
)

rem ------------------------------------------------------------
rem 6. 等待服务就绪，然后自动打开浏览器
rem ------------------------------------------------------------
echo 等待服务就绪...
for /l %%i in (1,1,30) do (
  curl -s -o NUL "http://127.0.0.1:8765/api/health"
  if not errorlevel 1 goto :ready
  timeout /t 1 >nul
)

echo [错误] 等待超时，容器可能没有正常启动。最近日志：
docker compose logs --tail 30
echo.
pause
exit /b 1

:ready
start "" "http://127.0.0.1:8765"
echo.
echo 已启动：http://127.0.0.1:8765
echo 停止服务：docker compose down
echo 查看日志：docker compose logs -f
echo.
pause
exit /b 0
