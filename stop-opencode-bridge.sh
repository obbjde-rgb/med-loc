#!/usr/bin/env bash
# Stops only the standalone OpenCode bridge started by start-opencode-bridge.sh.
set -u
cd "$(dirname "$0")"
if [ -f .opencode-bridge.pid ]; then
  p=$(cat .opencode-bridge.pid 2>/dev/null)
  [ -n "$p" ] && kill -- -"$p" 2>/dev/null || [ -n "$p" ] && kill "$p" 2>/dev/null || true
  rm -f .opencode-bridge.pid
  echo "أُوقف opencode-bridge ($p)"
else
  echo "لا يوجد ملف pid للجسر؛ لا شيء لإيقافه"
fi
