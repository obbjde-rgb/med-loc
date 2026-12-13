#!/usr/bin/env bash
# Starts the standalone OpenCode bridge (127.0.0.1:4098 -> opencode serve 4096).
# Deliberately independent from start-all/stop-all-3001-3004: stopping the app
# servers must NOT stop OpenCode. Its pid lives in this project directory,
# never in /root/projects/pids (which stop-all-3001-3004.sh kills wholesale).
set -u
cd "$(dirname "$0")"
PORT="${OPENCODE_BRIDGE_PORT:-4098}"
PIDFILE=".opencode-bridge.pid"
LOGFILE="opencode-bridge.log"

if curl -s -o /dev/null --max-time 2 "http://127.0.0.1:$PORT/__bridge_health"; then
  echo "opencode-bridge يعمل مسبقاً على $PORT"
  exit 0
fi

# Supervised loop: restart the bridge automatically if it ever exits.
setsid env OPENCODE_BRIDGE_PORT="$PORT" OPENCODE_SERVER_URL="${OPENCODE_SERVER_URL:-http://127.0.0.1:4096}" \
  bash -c 'while true; do node scripts/opencode-bridge.mjs; sleep 1; done' >> "$LOGFILE" 2>&1 < /dev/null &
echo $! > "$PIDFILE"
sleep 1
if curl -s -o /dev/null --max-time 2 "http://127.0.0.1:$PORT/__bridge_health"; then
  echo "أُطلق opencode-bridge على $PORT (pid $(cat "$PIDFILE")) — لن يتوقف مع stop-all-3001-3004.sh"
else
  echo "فشل تشغيل opencode-bridge، راجع $LOGFILE"
  exit 1
fi
