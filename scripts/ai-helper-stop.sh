#!/data/data/com.termux/files/usr/bin/bash
# AI Helper — Clean shutdown. Works from host Termux OR inside proot-Debian
# (proot has no PID namespace, so PIDs in .runtime/pids are visible/killable
# from both sides).
# Usage:  bash ~/ai-helper/scripts/ai-helper-stop.sh
set -u

# ── Repo detection (host $HOME=/data/data/.../home; proot $HOME=/root) ──
if [ -n "${AI_HELPER_REPO_DIR:-}" ] && [ -d "${AI_HELPER_REPO_DIR}/.runtime" ]; then
  REPO_DIR="$AI_HELPER_REPO_DIR"
elif [ -d "/data/data/com.termux/files/home/ai-helper/.runtime" ]; then
  REPO_DIR="/data/data/com.termux/files/home/ai-helper"
elif [ -d "$HOME/ai-helper/.runtime" ]; then
  REPO_DIR="$HOME/ai-helper"
else
  REPO_DIR="${AI_HELPER_REPO_DIR:-$HOME/ai-helper}"
fi
RUNTIME_DIR="${REPO_DIR}/.runtime"
echo "🛑 AI Helper — stopping stack in $REPO_DIR ..."

read_pid() {
  local f="$RUNTIME_DIR/pids/$1.pid"
  if [ -f "$f" ]; then cat "$f"; else echo "0"; fi
}
is_alive() {
  local p="$1"
  [ -n "$p" ] && [ "$p" != "0" ] && [ -d "/proc/$p" ] && [ -f "/proc/$p/cmdline" ]
}

# PIDs: master file first ("hub: 1234"), fall back to per-component files.
HUB_PID=0; AGENT_PID=0; POSTER_PID=0; WATCHDOG_PID=0
if [ -f "$RUNTIME_DIR/pids/master.pid" ]; then
  while IFS=':' read -r key val; do
    val=$(echo "$val" | tr -d ' \r')
    case "$key" in
      hub) HUB_PID="$val" ;; agent) AGENT_PID="$val" ;;
      poster) POSTER_PID="$val" ;; watchdog) WATCHDOG_PID="$val" ;;
    esac
  done < "$RUNTIME_DIR/pids/master.pid"
fi
[ "$HUB_PID" = "0" ] && HUB_PID="$(read_pid hub)"
[ "$AGENT_PID" = "0" ] && AGENT_PID="$(read_pid agent)"
[ "$POSTER_PID" = "0" ] && POSTER_PID="$(read_pid poster)"
[ "$WATCHDOG_PID" = "0" ] && WATCHDOG_PID="$(read_pid watchdog)"
WRAPPER_PID="$(read_pid proot-wrapper)"

stop_one() {
  local name="$1" pid="$2"
  if is_alive "$pid"; then
    echo "▶️  SIGTERM $name PID=$pid"; kill "$pid" 2>/dev/null || true
    waited=0
    while is_alive "$pid" && [ "$waited" -lt 5 ]; do sleep 1; waited=$((waited + 1)); done
    if is_alive "$pid"; then
      echo "⚠  $name still alive after 5s — SIGKILL"; kill -9 "$pid" 2>/dev/null || true
    else
      echo "✓ $name stopped"
    fi
  else
    echo "✓ $name already stopped (PID $pid)"
  fi
}

# Children first, proot wrapper (stay-alive parent) last.
stop_one "watchdog" "$WATCHDOG_PID"
stop_one "poster" "$POSTER_PID"
stop_one "agent" "$AGENT_PID"
stop_one "hub" "$HUB_PID"
stop_one "proot-wrapper" "$WRAPPER_PID"

rm -f "$RUNTIME_DIR/pids/master.pid" "$RUNTIME_DIR/pids/hub.pid" \
      "$RUNTIME_DIR/pids/agent.pid" "$RUNTIME_DIR/pids/poster.pid" \
      "$RUNTIME_DIR/pids/watchdog.pid" "$RUNTIME_DIR/pids/proot-wrapper.pid"
find "$RUNTIME_DIR/logs" -type f -name '*.log' -mtime +7 -delete 2>/dev/null || true

echo "✓ AI Helper stack fully stopped"
echo "  Restart (host Termux): bash $REPO_DIR/scripts/ai-helper-start.sh"
