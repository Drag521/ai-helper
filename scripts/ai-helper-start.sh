#!/data/data/com.termux/files/usr/bin/bash
# AI Helper — HOST Termux entrypoint (run this one).
# The full Next.js hub can't run in host Termux (no Android SWC binary),
# so this wrapper launches scripts/ai-helper-start-inner.sh inside
# proot-Debian and backgrounds the proot session.
#
# Usage (host Termux):
#   bash ~/ai-helper/scripts/ai-helper-start.sh
# Auto-start: Termux:Boot script calls this same file (see TERMUX-PROOT.md).
set -u

REPO_DIR="${AI_HELPER_REPO_DIR:-$HOME/ai-helper}"
RUNTIME_DIR="${REPO_DIR}/.runtime"

# Already inside proot-Debian (fake root)? Just run the inner starter.
if [ "$(id -u)" = "0" ]; then
  exec bash "$REPO_DIR/scripts/ai-helper-start-inner.sh"
fi

if ! command -v proot-distro >/dev/null 2>&1; then
  echo "❌ proot-distro not found in host Termux."
  echo "   Install it and Debian first — step-by-step: TERMUX-PROOT.md"
  echo "     pkg install proot-distro"
  echo "     proot-distro install debian"
  exit 1
fi
if [ ! -f "$REPO_DIR/scripts/ai-helper-start-inner.sh" ]; then
  echo "❌ Inner starter missing at $REPO_DIR/scripts/ai-helper-start-inner.sh"
  echo "   git pull, then retry."
  exit 1
fi

mkdir -p "$RUNTIME_DIR/logs" "$RUNTIME_DIR/pids"
command -v termux-wake-lock >/dev/null 2>&1 && termux-wake-lock || true

# Already running? The inner starter is idempotent; the wrapper pid tells us.
WRAPPER_PID="$(cat "$RUNTIME_DIR/pids/proot-wrapper.pid" 2>/dev/null || echo 0)"
if [ -n "$WRAPPER_PID" ] && [ "$WRAPPER_PID" != "0" ] && [ -d "/proc/$WRAPPER_PID" ]; then
  echo "✅ proot session already running (wrapper PID $WRAPPER_PID)"
  echo "   Logs: $RUNTIME_DIR/logs/  —  stop with: bash $REPO_DIR/scripts/ai-helper-stop.sh"
  exit 0
fi

echo "🚀 Launching ai-helper inside proot-Debian (background)..."
echo "   First start builds Next.js — can take several minutes. Watch:"
echo "   tail -f $RUNTIME_DIR/logs/proot-boot.log"
nohup proot-distro login debian -- bash -c \
  "export AI_HELPER_IN_PROOT=1; bash '$REPO_DIR/scripts/ai-helper-start-inner.sh'; echo '[stay-alive] proot session kept open — stop via ai-helper-stop.sh'; while true; do sleep 3600; done" \
  > "$RUNTIME_DIR/logs/proot-boot.log" 2>&1 &
echo "$!" > "$RUNTIME_DIR/pids/proot-wrapper.pid"
echo "▶️  proot wrapper PID $! — hub will be on http://127.0.0.1:13000 shortly."
echo "   Health:  curl -s localhost:13000/api/health"
echo "   Nodes:   curl -s localhost:13000/api/nodes"
