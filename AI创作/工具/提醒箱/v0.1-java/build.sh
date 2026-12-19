#!/bin/sh
set -eu

CDPATH= cd -- "$(dirname -- "$0")"

if ! command -v javac >/dev/null 2>&1; then
  echo "[ERROR] javac was not found. Please install JDK 8 or newer." >&2
  exit 1
fi
if ! command -v jar >/dev/null 2>&1; then
  echo "[ERROR] jar was not found. Please install a full JDK, not only a JRE." >&2
  exit 1
fi

rm -rf build/classes
mkdir -p build/classes
find src/main/java -name '*.java' -print > build/sources.list

# -source/-target 而不是 --release：这样 JDK 8 自己也能执行构建脚本。
# 代码只使用 Java 8 API；当前 JDK 25 仅负责编译验证。
javac -source 1.8 -target 1.8 -encoding UTF-8 -d build/classes @build/sources.list
# Java 8 的 jar 不支持 --create/--main-class 长参数，使用传统 cfe 写法。
jar cfe build/ReminderBox.jar com.reminderbox.Main \
  -C build/classes . \
  -C . web

echo "Built build/ReminderBox.jar"
