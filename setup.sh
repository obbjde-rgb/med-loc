#!/data/data/com.termux/files/usr/bin/bash
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
APP="$(basename "$DIR")"
V5="$PREFIX/var/lib/proot-distro/containers/ubuntu/rootfs"
OLD="$PREFIX/var/lib/proot-distro/installed-rootfs/ubuntu"
pkg update -y && pkg install -y proot-distro
[ -d "$OLD" ] && [ ! -d "$V5" ] && proot-distro login ubuntu -- /bin/true || true
if [ -d "$V5" ]; then ROOTFS="$V5"; elif [ -d "$OLD" ]; then ROOTFS="$OLD"; else proot-distro install ubuntu; [ -d "$V5" ] && ROOTFS="$V5" || ROOTFS="$OLD"; fi
rm -rf "$ROOTFS/root/$APP" && mkdir -p "$ROOTFS/root/$APP"
tar --exclude="node_modules" --exclude="dist" --exclude=".git" -cf - -C "$DIR" . | tar --no-same-owner -xf - -C "$ROOTFS/root/$APP"
cat > "$ROOTFS/root/$APP/start.sh" << 'S'
#!/bin/bash
set -e
export PATH="$HOME/.opencode/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export PORT=3000 HOST=0.0.0.0 APP_URL="http://127.0.0.1:3000"
export OPENCODE_HOST="127.0.0.1" OPENCODE_PORT=4096 OPENCODE_SERVER_URL="http://127.0.0.1:4096" OPENCODE_AUTO_START=true
cd "$(dirname "$0")"
cleanup() { pkill -9 -x opencode 2>/dev/null || true; pkill -9 -f "[o]pencode serve" 2>/dev/null || true; pkill -9 -f "tsx server.ts" 2>/dev/null || true; pkill -9 -f "dist/server.cjs" 2>/dev/null || true; }
trap cleanup EXIT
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
S
chmod +x "$ROOTFS/root/$APP/start.sh"
proot-distro login ubuntu -- /bin/bash -c "
  set -e; export DEBIAN_FRONTEND=noninteractive
  export PATH=\"\$HOME/.opencode/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin\"
  apt-get update && apt-get install -y curl git ca-certificates procps
  [ -x /usr/bin/node ] || { curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs; }
  [ -x \"\$HOME/.opencode/bin/opencode\" ] || curl -fsSL https://opencode.ai/install | bash
  grep -q '.opencode/bin' ~/.bashrc || echo 'export PATH=\"\$HOME/.opencode/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin\"' >> ~/.bashrc
  cd '/root/$APP' && rm -rf node_modules package-lock.json ~/.cache/opencode
  npm install --legacy-peer-deps && { npm run build --if-present || true; }
"
cat > "$PREFIX/bin/$APP" << L
#!/data/data/com.termux/files/usr/bin/bash
( for i in \$(seq 1 30); do (echo >/dev/tcp/127.0.0.1/3000) >/dev/null 2>&1 && { termux-open-url "http://127.0.0.1:3000" 2>/dev/null || true; break; }; sleep 1; done ) &
exec proot-distro login ubuntu -- /bin/bash "/root/$APP/start.sh"
L
chmod +x "$PREFIX/bin/$APP"
ln -sf "$PREFIX/bin/$APP" "$PREFIX/bin/medloc"
cp "$PREFIX/bin/$APP" "$DIR/run-termux.sh" 2>/dev/null || true
echo "تم! للتشغيل لاحقاً اكتب: med-loc أو medloc"
exec "$PREFIX/bin/$APP"
