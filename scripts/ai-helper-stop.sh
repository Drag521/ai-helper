#!/bin/bash
# AI Helper — Clean shutdown / stop script
# Reads the master PID file and terminates all components gracefully.
# Usage: bash ai-helper/scripts/ai-helper-stop.sh
#
# What it stops:
#   - Watchdog (the monitoring loop)
#   - Agent (Node poller)
#   - Hub (micro-hub server.mjs)
# All components receive SIGTERM; wait up to 5s for graceful exit, then SIGKILL.

set -u

REPO_DIR="${AI_HELPER_REPO_DIR:-$HOME/ai-helper}"
RUNTIME_DIR="${REPO_DIR}/.runtime"
PID_FILE="$RUNTIME_DIR/pids/master.pid"

echo "🛑 AI Helper — initiating clean shutdown..."

# ── Helpers (self-contained so stop works standalone) ─────────────
read_pid() {
  local name="$1"
  local pid_file="$RUNTIME_DIR/pids/${name}.pid"
  if [ -f "$pid_file" ]; then
    cat "$pid_file"
  else
    echo "0"
  fi
}

is_alive() {
  local pid="$1"
  if [ -z "$pid" ] || [ "$pid" = "0" ]; then
    return 1
  fi
  [ -d "/proc/$pid" ] && [ -f "/proc/$pid/cmdline" ]
}

# ── Read master PID file ─────────────────────────────────────────
if [ ! -f "$PID_FILE" ]; then
  echo "⚠  Master PID file not found: $PID_FILE"
  echo "   Looking for individual PIDs..."
  HUB_PID=$(read_pid "hub")
  AGENT_PID=$(read_pid "agent")
  WATCHDOG_PID=$(read_pid "watchdog")
else
  # Parse master file (format: "hub: 1234")
  HUB_PID=0; AGENT_PID=0; WATCHDOG_PID=0
  while IFS=':' read -r key val; do
    val=$(echo "$val" | xargs)
    case "$key" in
      hub)      HUB_PID="$val" ;;
      agent)    AGENT_PID="$val" ;;
      watchdog) WATCHDOG_PID="$val" ;;
    esac
  done < "$PID_FILE"
fi

# ── Stop each component ──────────────────────────────────────────
stop_component() {
  local name="$1" pid="$2"
  if is_alive "$pid"; then
    echo "▶️  Sending SIGTERM to $name PID=$pid"
    kill "$pid" 2>/dev/null || true
    # Wait up to 5s for graceful exit
    waited=0
    while is_alive "$pid" && [ "$waited" -lt 5 ]; do
      sleep 1
      waited=$((waited + 1))
    done
    # If still alive after 5s, force kill
    if is_alive "$pid"; then
      echo "⚠  $name still alive after 5s — forcing SIGKILL"
      kill -9 "$pid" 2>/dev/null || true
    else
      echo "✓ $name terminated gracefully"
    fi
  else
    echo "✓ $name already stopped (PID $pid no longer active)"
  fi
}

# Stop in reverse order: watchdog first, then agent, then hub
stop_component "watchdog" "$WATCHDOG_PID"
stop_component "agent" "$AGENT_PID"
stop_component "hub" "$HUB_PID"

# ── Clean up PID files ───────────────────────────────────────────
rm -f "$RUNTIME_DIR/pids/master.pid"
rm -f "$RUNTIME_DIR/pids/hub.pid"
rm -f "$RUNTIME_DIR/pids/agent.pid"
rm -f "$RUNTIME_DIR/pids/watchdog.pid"

# ── Optional: clean runtime logs older than 7 days ──────────────
find "$RUNTIME_DIR/logs" -type f -name "*.log" -mtime +7 -delete 2>/dev/null || true

echo "✓ AI Helper stack fully stopped"
echo "  PID files removed from: $RUNTIME_DIR/pids/"
echo "  Status: $RUNTIME_DIR/state/status.json (will be stale, that's ok)"
