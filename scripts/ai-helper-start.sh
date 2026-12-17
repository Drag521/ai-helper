#!/bin/bash
# AI Helper — proot Debian auto-start entrypoint
# Launches hub (micro-hub server.mjs), agent (Node poller), and watchdog (self-monitor)
# All components run detached in the background with PID files.
# Run from Termux:Boot or a host Linux system that has proot Debian installed.

set -u

# ── Runtime constants ────────────────────────────────────────────
REPO_DIR="${AI_HELPER_REPO_DIR:-$HOME/ai-helper}"
RUNTIME_DIR="${REPO_DIR}/.runtime"
HUB_PORT="${AI_HELPER_HUB_PORT:-13000}"
AGENT_NAME="${AI_HELPER_AGENT_NAME:-$(hostname)}"
WATCHDOG_INTERVAL="${AI_HELPER_WATCHDOG_INTERVAL:-30}"  # seconds

# ── Ensure runtime directories ─────────────────────────────────────
mkdir -p "$RUNTIME_DIR/logs"
mkdir -p "$RUNTIME_DIR/pids"
mkdir -p "$RUNTIME_DIR/state"

# ── Helper: write a PID file ─────────────────────────────────────
write_pid() {
  local name="$1" pid="$2"
  echo "$pid" > "$RUNTIME_DIR/pids/${name}.pid"
  echo "🔢 $name PID written: $pid"
}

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

# ── 1. Start the micro-hub ─────────────────────────────────────────
echo "🚀 Starting micro-hub on port $HUB_PORT..."
cd "$REPO_DIR"
nohup node hub/server.mjs > "$RUNTIME_DIR/logs/hub.log" 2>&1 &
HUB_PID=$!
write_pid "hub" "$HUB_PID"
echo "▶️  Hub started PID=$HUB_PID"

# Give hub a moment to bind
sleep 2

# Verify hub is up
if ! curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:$HUB_PORT/api/health" 2>/dev/null | grep -qE "^2|^3"; then
  echo "❌ Hub failed to start — check $RUNTIME_DIR/logs/hub.log"
  exit 1
fi
echo "✅ Hub healthy on 127.0.0.1:$HUB_PORT"

# ── 2. Start the agent ─────────────────────────────────────────────
echo "🤖 Starting agent..."
nohup node agent/ai-helper-agent.mjs --hub "http://127.0.0.1:$HUB_PORT" --name "$AGENT_NAME" > "$RUNTIME_DIR/logs/agent.log" 2>&1 &
AGENT_PID=$!
write_pid "agent" "$AGENT_PID"
echo "▶️  Agent started PID=$AGENT_PID (name=$AGENT_NAME)"

# ── 3. Start the watchdog ──────────────────────────────────────────
echo "👁️  Starting watchdog (interval ${WATCHDOG_INTERVAL}s)..."
bash "$REPO_DIR/scripts/ai-helper-watchdog.sh" &
WATCHDOG_PID=$!
write_pid "watchdog" "$WATCHDOG_PID"
echo "▶️  Watchdog started PID=$WATCHDOG_PID (loop every ${WATCHDOG_INTERVAL}s)"

# ── 4. Write master PID file for clean stop ──────────────────────
cat > "$RUNTIME_DIR/pids/master.pid" <<MASTER
hub: $HUB_PID
agent: $AGENT_PID
watchdog: $WATCHDOG_PID
MASTER

echo ""
echo "========================================="
echo "  AI Helper stack is running"
echo "  Hub:        http://127.0.0.1:$HUB_PORT (PID=$HUB_PID)"
echo "  Agent:      PID=$AGENT_PID (name=$AGENT_NAME)"
echo "  Watchdog:   PID=$WATCHDOG_PID (interval=${WATCHDOG_INTERVAL}s)"
echo "  Status:     $RUNTIME_DIR/state/status.json"
echo "  Logs:       $RUNTIME_DIR/logs/"
echo "  Stop:       bash $REPO_DIR/scripts/ai-helper-stop.sh"
echo "========================================="
