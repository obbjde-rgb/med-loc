#!/usr/bin/env bash
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PIDFILE=/tmp/platform3000.pid
LOG=/tmp/platform3000.log

export PORT="${PORT:-3000}"
export HOST="${HOST:-0.0.0.0}"
export NODE_ENV="${NODE_ENV:-production}"
export APP_URL="${APP_URL:-http://127.0.0.1:3000}"
export OPENCODE_HOST="${OPENCODE_HOST:-127.0.0.1}"
export OPENCODE_PORT="${OPENCODE_PORT:-4096}"
export OPENCODE_SERVER_URL="${OPENCODE_SERVER_URL:-http://127.0.0.1:4096}"
export OPENCODE_AUTO_START="${OPENCODE_AUTO_START:-true}"

case "${1:-run}" in
  stop)
    if [ -f "$PIDFILE" ]; then kill "$(cat "$PIDFILE")" 2>/dev/null || true; fi
    pkill -f "[s]erver.ts" 2>/dev/null || true
    rm -f "$PIDFILE"
    echo "platform 3000 stopped"
    exit 0
    ;;
  status)
    curl -s -m 4 "http://127.0.0.1:${PORT}/api/health" >/dev/null && echo "up" || echo "down"
    exit 0
    ;;
esac

if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
  echo "platform 3000 already running (supervisor pid=$(cat "$PIDFILE"))"
  exit 0
fi

pkill -f "[s]erver.ts" 2>/dev/null || true

echo $$ > "$PIDFILE"
echo "[supervisor] up $(date -Is) pid=$$" >> "$LOG"

while true; do
  ( cd "$ROOT" && node_modules/.bin/tsx server.ts ) >> "$LOG" 2>&1
  code=$?
  echo "[supervisor] platform exited code=$code $(date -Is); restarting in 2s" >> "$LOG"
  sleep 2
done
