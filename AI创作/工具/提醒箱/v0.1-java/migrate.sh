#!/bin/sh
# ============================================================
# 一键迁移：把 v0.0-python 的配置与数据搬到当前 v0.1-java 目录
# ------------------------------------------------------------
# 做的事情：
#   1. 备份旧版 config.json / data，以及新版将要被覆盖的文件
#   2. 用旧版 config.json 覆盖（端口、Webhook、提醒时间都沿用）
#   3. 复制 data/store.json、sent.json、tasks.json（已存在的默认跳过）
#   4. 检查端口占用，提示浏览器数据为何能直接沿用
#   5. 可选：迁移完直接启动新版
#
# 浏览器里的提醒（IndexedDB）不需要搬：只要端口不变、浏览器不变，
# 新版打开就能读到；旧「完成记录」会在第一次打开 /tasks 时自动迁移。
# ============================================================
set -eu

CDPATH= cd -- "$(dirname -- "$0")"
ROOT="$(pwd -P)"

SRC="../v0.0-python"
FROM_GIVEN=0
DO_START=0
OVERWRITE=0

usage() {
  cat <<'EOF'
用法：./migrate.sh [旧版目录] [选项]

  --from DIR     指定旧版目录；不给时先找 ../v0.0-python，再自动找同级的旧版目录
  --overwrite    新版已有同名数据文件时也覆盖（默认跳过）
  --start        迁移完成后直接启动新版
  -h, --help     显示这段说明

也可以直接把旧版文件夹拖到 migrate.sh 上，等价于 --from。
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --from)
      if [ $# -lt 2 ]; then
        echo "[ERROR] --from 后面要跟旧版目录" >&2
        exit 1
      fi
      SRC="$2"
      FROM_GIVEN=1
      shift 2
      ;;
    --overwrite) OVERWRITE=1; shift ;;
    --start) DO_START=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *)
      if [ -d "$1" ]; then
        SRC="$1"
        FROM_GIVEN=1
        shift
      else
        echo "[ERROR] 未知参数：$1" >&2
        usage >&2
        exit 1
      fi
      ;;
  esac
done

# 没指定旧版目录时：先试 ../v0.0-python，再在同级目录里找唯一候选
if [ "$FROM_GIVEN" -eq 0 ]; then
  if [ -f "$ROOT/../v0.0-python/config.json" ] || [ -d "$ROOT/../v0.0-python/data" ]; then
    SRC="../v0.0-python"
  else
    CAND_COUNT=0
    CAND_LIST=""
    for dir in "$ROOT"/../*/; do
      [ -d "$dir" ] || continue
      cand="$(cd "$dir" && pwd -P)"
      if [ "$cand" = "$ROOT" ]; then
        continue
      fi
      if [ -f "$cand/config.json" ] || [ -d "$cand/data" ]; then
        CAND_COUNT=$((CAND_COUNT + 1))
        CAND_LIST="$CAND_LIST$cand
"
      fi
    done
    if [ "$CAND_COUNT" -eq 1 ]; then
      SRC="$(printf '%s' "$CAND_LIST" | sed -n '1p')"
      echo "自动识别到旧版目录：$SRC"
    elif [ "$CAND_COUNT" -gt 1 ]; then
      echo "检测到多个可能的旧版目录：" >&2
      printf '%s' "$CAND_LIST" | sed 's/^/  /' >&2
      echo "[ERROR] 请用 --from 指定要迁移的目录" >&2
      exit 1
    else
      echo "[ERROR] 没有找到旧版目录（默认 ../v0.0-python 不存在）。" >&2
      echo "        可以把旧版文件夹直接拖到 migrate.sh 上，或用 --from 指定" >&2
      echo "        如果旧版就是当前目录，直接 ./start.sh 启动即可，不需要迁移" >&2
      exit 1
    fi
  fi
fi

case "$SRC" in
  /*) SRC_ABS="$SRC" ;;
  *) SRC_ABS="$ROOT/$SRC" ;;
esac

if [ ! -d "$SRC_ABS" ]; then
  echo "[ERROR] 找不到旧版目录：$SRC_ABS" >&2
  echo "        用 --from 指定，例如 ./migrate.sh --from ../v0.0-python" >&2
  exit 1
fi

SRC_ABS="$(cd "$SRC_ABS" && pwd -P)"

if [ "$SRC_ABS" = "$ROOT" ]; then
  echo "[ERROR] 旧版目录就是当前目录：数据已经在用，直接 ./start.sh 启动即可，不需要迁移。" >&2
  exit 1
fi

OLD_CFG="$SRC_ABS/config.json"
OLD_DATA="$SRC_ABS/data"

if [ ! -f "$OLD_CFG" ] && [ ! -d "$OLD_DATA" ]; then
  echo "[ERROR] $SRC_ABS 里既没有 config.json 也没有 data/，不像是旧版安装目录" >&2
  echo "        请先运行一次旧版生成数据，或用 --from 指向正确目录" >&2
  exit 1
fi

TS="$(date +%Y%m%d-%H%M%S)-$$"
BK="$ROOT/backup/migrate-$TS"
mkdir -p "$BK"

echo "旧版目录：$SRC_ABS"
echo "新版目录：$ROOT"
echo "备份目录：$BK"
echo

# ---------- 1. 备份 ----------
if [ -f "$ROOT/config.json" ]; then
  cp -p "$ROOT/config.json" "$BK/config.json.new"
fi
if [ -f "$OLD_CFG" ]; then
  cp -p "$OLD_CFG" "$BK/config.json.old"
fi
if [ -d "$ROOT/data" ]; then
  cp -Rp "$ROOT/data" "$BK/data.new"
fi
if [ -d "$OLD_DATA" ]; then
  cp -Rp "$OLD_DATA" "$BK/data.old"
fi

# ---------- 2. 配置 ----------
if [ -f "$OLD_CFG" ]; then
  cp -p "$OLD_CFG" "$ROOT/config.json"
  echo "配置：已写入旧版 config.json（原文件在 $BK）"
else
  echo "配置：旧版没有 config.json，保留新版；首次启动会自动生成"
fi

# ---------- 3. 数据 ----------
mkdir -p "$ROOT/data"

copy_data() {
  name="$1"
  if [ ! -f "$OLD_DATA/$name" ]; then
    return 0
  fi
  if [ -f "$ROOT/data/$name" ] && [ "$OVERWRITE" -ne 1 ]; then
    echo "数据：$name 已存在，跳过（需要覆盖请加 --overwrite）"
    return 0
  fi
  cp -p "$OLD_DATA/$name" "$ROOT/data/$name"
  echo "数据：$name 已写入"
}

copy_data store.json
copy_data sent.json
copy_data tasks.json

# ---------- 4. 端口检查 ----------
PORT="$(sed -n 's/.*"port"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$ROOT/config.json" 2>/dev/null | head -n 1)"
if [ -z "${PORT:-}" ]; then
  PORT=8765
fi

IN_USE=0
if command -v lsof >/dev/null 2>&1; then
  if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    IN_USE=1
  fi
elif command -v ss >/dev/null 2>&1; then
  if ss -ltn 2>/dev/null | grep -q ":$PORT "; then
    IN_USE=1
  fi
fi

echo
if [ "$IN_USE" -eq 1 ]; then
  echo "[!] 端口 $PORT 仍被占用，多半是旧版还在运行。"
  echo "    请先关掉旧版，否则新版启动会失败，也可能重复推送。"
else
  echo "端口 $PORT 当前空闲。"
fi

echo
echo "迁移完成。浏览器里的提醒不用搬："
echo "  - 端口保持 $PORT 不变，用同一个浏览器打开 http://127.0.0.1:$PORT"
echo "  - 第一次打开 /tasks 时，旧「完成记录」会自动转成周任务（只执行一次）"
echo "  - 换了电脑或浏览器时，用旧版页面的「导出备份」到新版「导入备份」"

# 交互终端里直接问一句，双击 / 直接运行也能一步到位
if [ "$DO_START" -ne 1 ] && [ "$IN_USE" -eq 0 ] && [ -t 0 ]; then
  printf "现在启动新版？[Y/n] "
  read -r ans || ans=""
  case "$ans" in
    ""|y|Y|yes|YES) DO_START=1 ;;
  esac
fi

if [ "$DO_START" -eq 1 ]; then
  if [ "$IN_USE" -eq 1 ]; then
    echo
    echo "[ERROR] 端口被占用，已跳过启动。关掉旧版后再运行 ./start.sh" >&2
    exit 1
  fi
  echo
  echo "启动新版..."
  exec ./start.sh
fi

echo
echo "下一步：./start.sh"
