#!/bin/bash
set -e
export PATH="$HOME/.opencode/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export PORT=3000 HOST=0.0.0.0 APP_URL="http://127.0.0.1:3000"
export OPENCODE_HOST="127.0.0.1" OPENCODE_PORT=4096 OPENCODE_SERVER_URL="http://127.0.0.1:4096" OPENCODE_AUTO_START=true
cd "$(dirname "$0")"
[ -f .env ] || { [ -f .env.example ] && cp .env.example .env; }
# Dedicated minimal OpenCode config: no static MCP servers. The platform registers
# its own "midad_tools" MCP dynamically. This avoids broken global MCP servers
# hanging tool resolution and crashing /mcp with HTTP 499.
export OPENCODE_CONFIG_DIR="$PWD/.opencode-platform-config"
mkdir -p "$OPENCODE_CONFIG_DIR"
[ -f "$OPENCODE_CONFIG_DIR/opencode.json" ] || printf '%s' '{"$schema":"https://opencode.ai/config.json","mcp":{}}' > "$OPENCODE_CONFIG_DIR/opencode.json"
cleanup() { pkill -9 -x opencode 2>/dev/null || true; pkill -9 -f "[o]pencode serve" 2>/dev/null || true; pkill -9 -f "tsx server.ts" 2>/dev/null || true; pkill -9 -f "dist/server.cjs" 2>/dev/null || true; }
trap cleanup EXIT
if [ ! -d node_modules ]; then echo "تثبيت الاعتمادات..."; npm install --legacy-peer-deps; fi
echo "جاري تشغيل OpenCode على 4096..."
cleanup; sleep 1
OC_BIN="$(command -v opencode || echo ./node_modules/.bin/opencode)"
"$OC_BIN" serve --hostname 127.0.0.1 --port 4096 --cors http://localhost:3000 --print-logs >/tmp/opencode-serve.log 2>&1 &
OC_PID=$!; sleep 2
if ! kill -0 "$OC_PID" 2>/dev/null; then
  rm -rf ~/.cache/opencode
  "$OC_BIN" serve --hostname 127.0.0.1 --port 4096 --cors http://localhost:3000 --print-logs >/tmp/opencode-serve.log 2>&1 &
  OC_PID=$!; sleep 2
fi
for i in $(seq 1 20); do curl -s --connect-timeout 1 --max-time 2 http://127.0.0.1:4096/session >/dev/null 2>&1 && break; sleep 1; done
kill -0 "$OC_PID" 2>/dev/null || { echo "فشل OpenCode:"; cat /tmp/opencode-serve.log; exit 1; }
echo "OpenCode متصل: http://127.0.0.1:4096 | المنصة: http://127.0.0.1:3000"
if [ -f "dist/index.html" ] && grep -q '"start"' package.json; then NODE_ENV=production npm run start; else npm run dev; fi
