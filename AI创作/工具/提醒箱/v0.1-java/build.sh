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

# JDK 9+ 用 --release 8：它会同时校验 Java 8 API，避免误用新方法。
# JDK 8 自身不认识 --release，改用 -source/-target。
JAVAC_VER="$(javac -version 2>&1)"
case "$JAVAC_VER" in
  *" 1.8."*)
    javac -source 1.8 -target 1.8 -Xlint:-options -encoding UTF-8 -d build/classes @build/sources.list
    ;;
  *)
    javac --release 8 -Xlint:-options -encoding UTF-8 -d build/classes @build/sources.list
    ;;
esac
# Java 8 的 jar 不支持 --create/--main-class 长参数，使用传统 cfe 写法。
jar cfe build/ReminderBox.jar com.reminderbox.Main \
  -C build/classes . \
  -C . web

echo "Built build/ReminderBox.jar"
