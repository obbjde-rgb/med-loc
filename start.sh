#!/bin/bash
set -e
export PATH="$HOME/.opencode/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export PORT=3000 HOST=0.0.0.0 APP_URL="http://127.0.0.1:3000"
export OPENCODE_HOST="127.0.0.1" OPENCODE_PORT=4096 OPENCODE_SERVER_URL="http://127.0.0.1:4096" OPENCODE_AUTO_START=true
cd "$(dirname "$0")"
cleanup() { pkill -9 -x opencode 2>/dev/null || true; pkill -9 -f "[o]pencode serve" 2>/dev/null || true; pkill -9 -f "[s]erver.ts" 2>/dev/null || true; pkill -9 -f "[d]ist/server.cjs" 2>/dev/null || true; }
trap cleanup EXIT
echo "جاري تشغيل OpenCode على المنفذ 4096..."
cleanup; sleep 1
OC_BIN="$(command -v opencode || echo ./node_modules/.bin/opencode)"
"$OC_BIN" serve --hostname 127.0.0.1 --port 4096 --cors http://localhost:3000 --cors https://obbjde-rgb.github.io --cors http://127.0.0.1:3000 --print-logs >/tmp/opencode-serve.log 2>&1 &
OC_PID=$!; sleep 2
if ! kill -0 "$OC_PID" 2>/dev/null; then
  rm -rf ~/.cache/opencode
  "$OC_BIN" serve --hostname 127.0.0.1 --port 4096 --cors http://localhost:3000 --cors https://obbjde-rgb.github.io --cors http://127.0.0.1:3000 --print-logs >/tmp/opencode-serve.log 2>&1 &
  OC_PID=$!; sleep 2
fi
for i in $(seq 1 20); do curl -s --connect-timeout 1 --max-time 2 http://127.0.0.1:4096/session >/dev/null 2>&1 && break; sleep 1; done
kill -0 "$OC_PID" 2>/dev/null || { echo "فشل تشغيل OpenCode:"; cat /tmp/opencode-serve.log; exit 1; }
echo "OpenCode يعمل على: http://127.0.0.1:4096"
bash ./start-opencode-bridge.sh || true
echo "جسر GitHub Pages OpenCode: http://127.0.0.1:4098 (يبقى بعد إيقاف سيرفرات المنصة)"
export CHAT_TOKEN="${CHAT_TOKEN:-midad-ra7man-8788}"
setsid nohup bash ./scripts/chatui-8788.sh >/dev/null 2>&1 &
echo "دردشة 8788: http://127.0.0.1:8788/?t=${CHAT_TOKEN}"
echo "المنصة جاهزة! افتح المتصفح على: http://127.0.0.1:3000"
if [ -f "dist/index.html" ] && grep -q '"start"' package.json; then NODE_ENV=production npm run start; else npm run dev; fi
