#!/bin/sh
set -eu

CDPATH= cd -- "$(dirname -- "$0")"

if ! command -v javac >/dev/null 2>&1; then
  echo "[ERROR] javac was not found. Please install JDK 11 or newer." >&2
  exit 1
fi
if ! command -v jar >/dev/null 2>&1; then
  echo "[ERROR] jar was not found. Please install a full JDK, not only a JRE." >&2
  exit 1
fi

rm -rf build/classes
mkdir -p build/classes
find src/main/java -name '*.java' -print > build/sources.list

javac --release 11 -encoding UTF-8 -d build/classes @build/sources.list
jar --create --file build/ReminderBox.jar \
  --main-class com.reminderbox.Main \
  -C build/classes . \
  -C . web

echo "Built build/ReminderBox.jar"
