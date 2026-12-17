#!/bin/bash
# AI Helper — proot Debian auto-start entrypoint
# Launches hub (Next.js), agent (Node poller), and watchdog (self-monitor)
# All components run detached in the background with PID files.
# Run from Termux:Boot or a host Linux system that has proot Debian installed.
#
# Prerequisites (once):
#   1. proot-distro installed: proot-distro install debian debian-arm64
#   2. proot-distro login debian created
#   3. This repo checked out at $HOME/ai-helper inside the Debian rootfs
#   4. Node + pnpm available inside the Debian rootfs
#
# Environment detection:
#   - If $AI_HELPER_PROOT is set, we're already inside proot and skip 'proot login'
#   - Otherwise, we attempt 'proot-distro login debian' (may prompt for first launch)
#   - Paths inside proot are relative to $HOME/ai-helper (typical Termux layout)

set -u

# ── Runtime constants ────────────────────────────────────────────
REPO_DIR="${AI_HELPER_REPO_DIR:-$HOME/ai-helper}"
RUNTIME_DIR="${REPO_DIR}/.runtime"
HUB_PORT="${AI_HELPER_HUB_PORT:-13000}"
AGENT_NAME="${AI_HELPER_AGENT_NAME:-$(hostname)}"
WATCHDOG_INTERVAL="${AI_HELPER_WATCHDOG_INTERVAL:-30}"  # seconds

# ── Ensure runtime directories ───────────────────────────────────
mkdir -p "$RUNTIME_DIR/logs"
mkdir -p "$RUNTIME_DIR/pids"
mkdir -p "$RUNTIME_DIR/state"

# ── Helper: write a PID file ─────────────────────────────────────
write_pid() {
  local name="$1" pid="$2"
  echo "$pid" > "$RUNTIME_DIR/pids/${name}.pid"
  echo "🔢 $name PID written: $pid"
}

# ── Helper: read a PID file, return 0 if missing ─────────────────
read_pid() {
  local name="$1"
  local pid_file="$RUNTIME_DIR/pids/${name}.pid"
  if [ -f "$pid_file" ]; then
    cat "$pid_file"
  else
    echo "0"
  fi
}

# ── Helper: check if a process is alive by PID ──────────────────
is_alive() {
  local pid="$1"
  if [ -z "$pid" ] || [ "$pid" = "0" ]; then
    return 1
  fi
  # /proc/PID must exist and be a running process
  [ -d "/proc/$pid" ] && [ -f "/proc/$pid/cmdline" ]
  return $?
}

# ── Detect if we're already inside proot Debian ────────────────
if [ -n "${AI_HELPER_PROOT:-}" ]; then
  echo "📦 Already inside proot (AI_HELPER_PROOT=$AI_HELPER_PROOT)"
  PROOT_CMD=""
else
  # Attempt to enter proot Debian; if proot-distro not configured, just continue
  # in the hope that dependencies are on the PATH already.
  echo "📦 Attempting proot Debian entry..."
  if command -v proot-distro >/dev/null 2>&1; then
    if proot-distro login debian -- bash -c 'echo proot_ok' 2>/dev/null | grep -q "proot_ok"; then
      PROOT_CMD="proot-distro login debian --"
      echo "✓ proot Debian session started"
    else
      echo "⚠ proot-distro login did not produce a session — continuing anyway"
    fi
  else
    echo "⚠ proot-distro not found on PATH — continuing; ensure Node+pnpm are available"
  fi
fi

# Switch to the repo directory
cd "$REPO_DIR" || {
  echo "❌ Cannot cd to $REPO_DIR — aborting"
  exit 1
}
echo "📁 Using repo directory: $REPO_DIR"

# ── Verify Node/pnpm availability ────────────────────────────────
if ! command -v node >/dev/null 2>&1; then
  echo "❌ node not found on PATH — aborting. Install inside proot Debian."
  exit 1
fi
if ! command -v pnpm >/dev/null 2>&1; then
  echo "⚠ pnpm not found; will try npm run or fallback"
fi
echo "✓ node available: $(node --version)"

# ── 1. Start the Hub (Next.js) ──────────────────────────────────
echo "🚀 Starting Hub (Next.js) on port $HUB_PORT..."
cd "$REPO_DIR"
if [ -f "node_modules/.bin/next" ] || [ -d "node_modules" ]; then
  # Check if already built
  if [ ! -d ".next" ] || [ ! -f ".next/BUILD_ID" ]; then
    echo "📦 Building Next.js (first run or stale)..."
    pnpm install --frozen-lockfile 2>&1 | tail -5
    pnpm build 2>&1 | tail -10
  else
    echo "♻️  Next.js already built — skipping build"
  fi
else
  echo "⚠  node_modules missing; running pnpm install..."
  pnpm install --frozen-lockfile 2>&1 | tail -5
fi

# Start hub in background, capture PID
node_modules/.bin/next start --port "$HUB_PORT" > "$RUNTIME_DIR/logs/hub.log" 2>&1 &
HUB_PID=$!
write_pid "hub" "$HUB_PID"
echo "▶️  Hub started PID=$HUB_PID on http://127.0.0.1:$HUB_PORT"

# Wait briefly for hub to be ready
sleep 3
if curl -s "http://127.0.0.1:$HUB_PORT/api/health" >/dev/null 2>&1; then
  echo "✓ Hub health check passed"
else
  echo "⚠  Hub health check did not pass immediately — it may still be starting"
fi

# ── 2. Start the Agent (Node poller) ────────────────────────────
echo "🤖 Starting Agent (Node poller) as '$AGENT_NAME'..."
cd "$REPO_DIR"
node agent/ai-helper-agent.mjs --hub "http://127.0.0.1:$HUB_PORT" --name "$AGENT_NAME" > "$RUNTIME_DIR/logs/agent.log" 2>&1 &
AGENT_PID=$!
write_pid "agent" "$AGENT_PID"
echo "▶️  Agent started PID=$AGENT_PID"

# ── 3. Start the Watchdog (self-monitor) ────────────────────────
echo "👁️  Starting Watchdog (interval: ${WATCHDOG_INTERVAL}s)..."
cd "$REPO_DIR"

# Write watchdog PID immediately
write_pid "watchdog" "$!"

# Run the watchdog loop in background
(
  set -u
  local_counter=0
  while true; do
    # ── every interval: health check ────────────────────────────
    sleep "$WATCHDOG_INTERVAL"

    # 1) Check hub health
    hub_status="healthy"
    if ! curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:$HUB_PORT/api/health" | grep -qE "^2|^3"; then
      hub_status="dead"
      echo "[$(date '+%Y-%m-%d %H:%M:%S')] 🚨 Hub health check FAILED — attempting restart" >> "$RUNTIME_DIR/logs/watchdog.log"
      # Attempt: kill old hub, restart
      old_hub=$(read_pid "hub")
      if is_alive "$old_hub"; then
        echo "[$(date '+%Y-%m-%d %H:%M:%S')] 🛑 Killing old hub PID=$old_hub" >> "$RUNTIME_DIR/logs/watchdog.log"
        kill "$old_hub" 2>/dev/null || true
        sleep 1
      fi
      # Restart hub
      cd "$REPO_DIR"
      node_modules/.bin/next start --port "$HUB_PORT" > "$RUNTIME_DIR/logs/hub.log" 2>&1 &
      new_hub=$!
      write_pid "hub" "$new_hub"
      echo "[$(date '+%Y-%m-%d %H:%M:%S')] 🔄 Hub restarted PID=$new_hub" >> "$RUNTIME_DIR/logs/watchdog.log"
      hub_status="restarted"
    fi

    # 2) Check agent heartbeat freshness
    agent_status="ok"
    agent_json="$REPO_DIR/.ai-helper-agent.json"
    if [ -f "$agent_json" ]; then
      mtime=$(stat -c %Y "$agent_json" 2>/dev/null || echo 0)
      now=$(date +%s)
      age=$((now - mtime))
      max_age=$((300))  # 5 minutes
      if [ "$age" -gt "$max_age" ]; then
        agent_status="stale"
        echo "[$(date '+%Y-%m-%d %H:%M:%S')] 🚨 Agent heartbeat stale (age=${age}s, max=$max_ages) — attempting restart" >> "$RUNTIME_DIR/logs/watchdog.log"
        old_agent=$(read_pid "agent")
        if is_alive "$old_agent"; then
          echo "[$(date '+%Y-%m-%d %H:%M:%S')] 🛑 Killing old agent PID=$old_agent" >> "$RUNTIME_DIR/logs/watchdog.log"
          kill "$old_agent" 2>/dev/null || true
          sleep 1
        fi
        # Restart agent
        cd "$REPO_DIR"
        node agent/ai-helper-agent.mjs --hub "http://127.0.0.1:$HUB_PORT" --name "$AGENT_NAME" > "$RUNTIME_DIR/logs/agent.log" 2>&1 &
        new_agent=$!
        write_pid "agent" "$new_agent"
        echo "[$(date '+%Y-%m-%d %H:%M:%S')] 🔄 Agent restarted PID=$new_agent" >> "$RUNTIME_DIR/logs/watchdog.log"
        agent_status="restarted"
      else
        echo "[$(date '+%Y-%m-%d %H:%M:%S')] ✓ Agent heartbeat fresh (age=${age}s)" >> "$RUNTIME_DIR/logs/watchdog.log"
      fi
    else
      echo "[$(date '+%Y-%m-%d %H:%M:%S')] ⚠  Agent JSON not found: $agent_json" >> "$RUNTIME_DIR/logs/watchdog.log"
    fi

    # 3) Write combined status file (for external monitoring)
    cat > "$RUNTIME_DIR/state/status.json" <<EOF
{
  "timestamp": "$(date -u --iso-8601=seconds)",
  "hub": {
    "status": "$hub_status",
    "pid": "$(read_pid "hub")",
    "url": "http://127.0.0.1:$HUB_PORT"
  },
  "agent": {
    "status": "$agent_status",
    "pid": "$(read_pid "agent")",
    "name": "$AGENT_NAME",
    "age_s": "$age"
  },
  "watchdog": {
    "status": "running",
    "pid": "$$",
    "interval_s": "$WATCHDOG_INTERVAL"
  }
}
EOF

    local_counter=$((local_counter + 1))
    # Optional: log a heartbeat every N cycles
    if [ "$local_counter" -ge 10 ]; then
      echo "[$(date '+%Y-%m-%d %H:%M:%S')] 💓 Watchdog cycle #${local_counter} — all components monitored" >> "$RUNTIME_DIR/logs/watchdog.log"
      local_counter=0
    fi
  done
) &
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
