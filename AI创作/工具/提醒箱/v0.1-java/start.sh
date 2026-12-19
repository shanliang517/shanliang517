#!/bin/sh
set -eu

CDPATH= cd -- "$(dirname -- "$0")"
./build.sh
exec java -jar build/ReminderBox.jar "$@"
