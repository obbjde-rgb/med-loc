#!/usr/bin/env bash
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PIDFILE=/tmp/chatui8788.pid
LOG=/tmp/chatui8788.log

export CHAT_PORT=8788
export CHAT_HOST=127.0.0.1
export CHAT_TOKEN="${CHAT_TOKEN:-midad-ra7man-8788}"
export OPENCODE_SERVER_URL="${OPENCODE_SERVER_URL:-http://127.0.0.1:4096}"

case "${1:-run}" in
  stop)
    if [ -f "$PIDFILE" ]; then kill "$(cat "$PIDFILE")" 2>/dev/null || true; fi
    pkill -f "[c]hatui/server.mjs" 2>/dev/null || true
    rm -f "$PIDFILE"
    echo "chatui 8788 stopped"
    exit 0
    ;;
  status)
    curl -s -m 4 "http://127.0.0.1:8788/api/health?t=${CHAT_TOKEN}" || echo "unreachable"
    echo
    exit 0
    ;;
esac

if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
  echo "chatui 8788 already running (supervisor pid=$(cat "$PIDFILE"))"
  exit 0
fi

pkill -f "[c]hatui/server.mjs" 2>/dev/null || true

echo $$ > "$PIDFILE"
echo "[supervisor] up $(date -Is) pid=$$ token=${CHAT_TOKEN}" >> "$LOG"

while true; do
  node "$ROOT/chatui/server.mjs" >> "$LOG" 2>&1
  code=$?
  echo "[supervisor] child exited code=$code $(date -Is); restarting in 2s" >> "$LOG"
  sleep 2
done
