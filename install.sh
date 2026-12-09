#!/usr/bin/env bash
# ============================================================================
#  مداد الرحمن — مثبّت ومشغّل بأمر واحد
#  يثبّت: Ubuntu (على Termux) + Node.js 22 LTS + OpenCode + المشروع،
#  ثم يقلع OpenCode (4096) والمنصة (3000) معاً عبر start.sh.
# ============================================================================
set -euo pipefail

REPO_URL="https://github.com/obbjde-rgb/med-loc.git"
NODE_MAJOR="${NODE_MAJOR:-22}"
SELF="${BASH_SOURCE[0]:-$0}"

c_reset='\033[0m'; c_green='\033[1;32m'; c_yellow='\033[1;33m'; c_red='\033[1;31m'; c_cyan='\033[1;36m'
log()  { printf "${c_green}[مداد]${c_reset} %s\n" "$*"; }
note() { printf "${c_cyan}[مداد]${c_reset} %s\n" "$*"; }
warn() { printf "${c_yellow}[مداد]${c_reset} %s\n" "$*" >&2; }
die()  { printf "${c_red}[مداد] ✗ %s${c_reset}\n" "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

is_repo_dir() {
  local d="${1:-.}"
  [ -f "$d/package.json" ] && { [ -f "$d/server.ts" ] || [ -d "$d/src" ]; }
}
is_termux() {
  [ -n "${PREFIX:-}" ] || return 1
  case "$PREFIX" in *com.termux*) return 0 ;; esac
  return 1
}

SUDO=""
if [ "$(id -u)" -ne 0 ] && have sudo; then SUDO="sudo"; fi

# ---------------------------------------------------------------------------
#  مسار Termux / أندرويد: تثبيت Ubuntu ثم إعادة التنفيذ داخله
# ---------------------------------------------------------------------------
setup_termux() {
  log "تم اكتشاف Termux — تهيئة Ubuntu عبر proot-distro..."
  pkg update -y
  pkg install -y proot-distro tar curl
  if ! proot-distro list 2>/dev/null | grep -qi ubuntu; then
    log "تثبيت Ubuntu (قد يستغرق عدة دقائق)..."
    proot-distro install ubuntu
  fi

  local v5="$PREFIX/var/lib/proot-distro/containers/ubuntu/rootfs"
  local old="$PREFIX/var/lib/proot-distro/installed-rootfs/ubuntu"
  local rootfs=""
  [ -d "$v5" ] && rootfs="$v5"
  [ -z "$rootfs" ] && [ -d "$old" ] && rootfs="$old"
  [ -n "$rootfs" ] || die "تعذّر العثور على نظام Ubuntu بعد التثبيت."

  local inner="/root/med-loc"
  if is_repo_dir "$PWD"; then
    log "نسخ المشروع إلى بيئة Ubuntu..."
    mkdir -p "$rootfs$inner"
    tar --exclude=node_modules --exclude=dist --exclude=dev-dist --exclude=.git \
      -cf - . | tar -xf - -C "$rootfs$inner"
    cp "$SELF" "$rootfs$inner/install.sh" 2>/dev/null || true
    chmod +x "$rootfs$inner/install.sh" 2>/dev/null || true
    log "بدء التثبيت داخل Ubuntu..."
    exec proot-distro login ubuntu -- env MEDLOC_INSIDE_UBUNTU=1 MEDLOC_DIR="$inner" \
      bash -c "cd '$inner' && bash install.sh"
  else
    cp "$SELF" "$rootfs/root/med-loc-install.sh" 2>/dev/null || true
    chmod +x "$rootfs/root/med-loc-install.sh" 2>/dev/null || true
    log "بدء التثبيت داخل Ubuntu..."
    exec proot-distro login ubuntu -- env MEDLOC_INSIDE_UBUNTU=1 MEDLOC_DIR="$inner" \
      bash /root/med-loc-install.sh
  fi
}

# ---------------------------------------------------------------------------
#  مسار Ubuntu / Debian
# ---------------------------------------------------------------------------
install_system_deps() {
  note "تثبيت المتطلبات الأساسية (git, curl, أدوات البناء)..."
  if have apt-get; then
    export DEBIAN_FRONTEND=noninteractive
    $SUDO apt-get update -y
    $SUDO apt-get install -y git curl ca-certificates build-essential procps tar
  elif have dnf; then
    $SUDO dnf install -y git curl ca-certificates gcc gcc-c++ make procps-ng tar
  elif have pacman; then
    $SUDO pacman -Sy --noconfirm git curl ca-certificates base-devel procps-ng tar
  else
    warn "لم يُعرف مدير الحزم؛ تأكد يدوياً من توفّر: git, curl, build tools."
  fi
}

install_node() {
  local cur=0
  if have node; then cur="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"; fi
  if [ "$cur" -ge "$NODE_MAJOR" ] 2>/dev/null; then
    note "Node.js موجود (v$cur)."
    return
  fi
  note "تثبيت Node.js ${NODE_MAJOR} LTS..."
  if have apt-get; then
    curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | $SUDO bash -
    $SUDO apt-get install -y nodejs
  elif have dnf; then
    $SUDO dnf module install -y "nodejs:${NODE_MAJOR}/common" 2>/dev/null || $SUDO dnf install -y nodejs npm
  else
    die "ثبّت Node.js ${NODE_MAJOR} يدوياً ثم أعد المحاولة."
  fi
  have node || die "فشل تثبيت Node.js."
  note "تم تثبيت Node.js $(node -v)."
}

resolve_repo() {
  if [ -n "${MEDLOC_DIR:-}" ] && is_repo_dir "$MEDLOC_DIR"; then
    REPO_DIR="$MEDLOC_DIR"; cd "$REPO_DIR"; return
  fi
  if is_repo_dir "$PWD"; then
    REPO_DIR="$PWD"; cd "$REPO_DIR"; return
  fi
  REPO_DIR="${MEDLOC_DIR:-$HOME/med-loc}"
  if is_repo_dir "$REPO_DIR"; then
    cd "$REPO_DIR"
    [ -d .git ] && { git pull --ff-only || warn "تعذّر التحديث؛ المتابعة بالنسخة الحالية."; }
    return
  fi
  note "جلب المشروع من GitHub إلى $REPO_DIR ..."
  git clone "$REPO_URL" "$REPO_DIR"
  cd "$REPO_DIR"
}

prepare_env() {
  if [ ! -f .env ] && [ -f .env.example ]; then
    cp .env.example .env
    note "أُنشئ ملف .env من .env.example."
  fi
}

npm_install() {
  note "تثبيت حزم المشروع (قد يستغرق دقائق)..."
  npm install --legacy-peer-deps --no-audit --no-fund
}

build_project() {
  note "بناء المشروع واستعادة تنفيذي OpenCode..."
  npm run build
}

ensure_opencode() {
  local c
  for c in ./node_modules/.bin/opencode ./node_modules/opencode-ai/bin/opencode.exe; do
    [ -x "$c" ] && { note "OpenCode جاهز: $c"; return 0; }
  done
  if have opencode; then note "OpenCode جاهز: $(command -v opencode)"; return 0; fi
  note "تثبيت OpenCode CLI عبر المثبّت الرسمي..."
  curl -fsSL https://opencode.ai/install | bash || warn "تعذّر المثبّت الرسمي؛ سيُستخدم نسخة الحزم."
  export PATH="$HOME/.opencode/bin:$PATH"
}

main() {
  if is_termux && [ -z "${MEDLOC_INSIDE_UBUNTU:-}" ]; then
    setup_termux
    return
  fi
  install_system_deps
  install_node
  resolve_repo
  prepare_env
  npm_install
  build_project
  ensure_opencode
  log "اكتمل التثبيت — إقلاع OpenCode (4096) والمنصة (3000) معاً..."
  exec bash ./start.sh
}

main "$@"
