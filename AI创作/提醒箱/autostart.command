#!/bin/bash
# 提醒箱开机自启安装脚本（macOS）
# 用法：
#   bash autostart.command            安装并立即启动
#   bash autostart.command --uninstall 卸载
# 也可以直接双击运行（首次可能需要在 系统设置 → 隐私与安全性 里允许）。

set -u

LABEL="com.reminderbox.server"
DIR="$(cd "$(dirname "$0")" && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/reminderbox.log"
UID_NUM="$(id -u)"

if [ "${1:-}" = "--uninstall" ]; then
  launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || launchctl unload -w "$PLIST" 2>/dev/null || true
  rm -f "$PLIST"
  echo "已卸载开机自启（服务已停止，日志保留在 $LOG）"
  exit 0
fi

PY="$(command -v python3 || true)"
if [ -z "$PY" ]; then
  echo "找不到 python3。请先安装：xcode-select --install 或 brew install python"
  exit 1
fi

if [ ! -f "$DIR/server.py" ]; then
  echo "当前目录下没有 server.py，请把本脚本放到「提醒箱」目录里运行"
  exit 1
fi

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"

# 端口被占用时先退出（避免自启后反复失败）
PORT="$(python3 -c "import json;print(json.load(open('$DIR/config.json')).get('port',8765))" 2>/dev/null || echo 8765)"
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "端口 $PORT 已被占用，先停掉占用的进程再安装：lsof -i :$PORT"
  exit 1
fi

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>$LABEL</string>
    <key>ProgramArguments</key>
    <array>
        <string>$PY</string>
        <string>$DIR/server.py</string>
    </array>
    <key>WorkingDirectory</key>
    <string>$DIR</string>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>ThrottleInterval</key>
    <integer>10</integer>
    <key>ProcessType</key>
    <string>Background</string>
    <key>StandardOutPath</key>
    <string>$LOG</string>
    <key>StandardErrorPath</key>
    <string>$LOG</string>
</dict>
</plist>
EOF

echo "已生成：$PLIST"
echo "日志文件：$LOG"

if ! command -v launchctl >/dev/null 2>&1; then
  echo "当前不是 macOS 环境，只生成了 plist，没有加载"
  exit 0
fi

launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$UID_NUM" "$PLIST" 2>/dev/null || launchctl load -w "$PLIST"
launchctl enable "gui/$UID_NUM/$LABEL" 2>/dev/null || true

sleep 2
if curl -s -m 3 "http://127.0.0.1:$PORT/api/health" >/dev/null; then
  echo "安装成功，服务已在运行：http://127.0.0.1:$PORT"
else
  echo "plist 已加载，但健康检查没通过。看看日志：tail -20 $LOG"
fi
