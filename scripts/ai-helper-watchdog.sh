#!/bin/bash
# AI Helper — Self-monitoring watchdog
# Runs as a background process inside proot Debian.
# Every ${AI_HELPER_WATCHDOG_INTERVAL:-30} seconds:
#   1. Pings hub health endpoint
#   2. Checks agent heartbeat freshness (mtime of ~/.ai-helper-agent.json)
#   3. Restarts dead components
#   4. Writes combined status to $RUNTIME_DIR/state/status.json
#   5. Logs restarts to $RUNTIME_DIR/logs/watchdog.log
#
# Usage: start it detached from ai-helper-start.sh, or run standalone:
#   bash ai-helper/scripts/ai-helper-watchdog.sh
#
# Environment vars (all optional):
#   AI_HELPER_HUB_PORT         = 13000 (hub HTTP port)
#   AI_HELPER_WATCHDOG_INTERVAL = 30   (seconds between checks)
#   AI_HELPER_REPO_DIR         = $HOME/ai-helper (repo root)
#   AI_HELPER_AGENT_NAME       = $(hostname) (agent display name)

set -u

# ── Resolve paths ────────────────────────────────────────────────
REPO_DIR="${AI_HELPER_REPO_DIR:-$HOME/ai-helper}"
RUNTIME_DIR="${REPO_DIR}/.runtime"
HUB_PORT="${AI_HELPER_HUB_PORT:-13000}"
WATCHDOG_INTERVAL="${AI_HELPER_WATCHDOG_INTERVAL:-30}"
AGENT_NAME="${AI_HELPER_AGENT_NAME:-$(hostname)}"

# ── Ensure runtime dirs ──────────────────────────────────────────
mkdir -p "$RUNTIME_DIR/logs"
mkdir -p "$RUNTIME_DIR/pids"
mkdir -p "$RUNTIME_DIR/state"

write_pid() {
  local name="$1" pid="$2"
  echo "$pid" > "$RUNTIME_DIR/pids/${name}.pid"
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

# ── Main watchdog loop ───────────────────────────────────────────
echo "👁️  Watchdog starting — interval ${WATCHDOG_INTERVAL}s — PID $$"
write_pid "watchdog" "$$"

write_status() {
  local hub_status="unreachable"
  local agent_status="missing"
  local age=0

  if curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:$HUB_PORT/api/health" 2>/dev/null | grep -qE "^2|^3"; then
    hub_status="healthy"
  fi

  local agent_json="$REPO_DIR/.ai-helper-agent.json"
  if [ -f "$agent_json" ]; then
    mtime=$(stat -c %Y "$agent_json" 2>/dev/null || echo 0)
    now=$(date +%s)
    age=$((now - mtime))
    if [ "$age" -gt 300 ]; then
      agent_status="stale"
    else
      agent_status="ok"
    fi
  fi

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
}

write_status

cycle=0
while true; do
  sleep "$WATCHDOG_INTERVAL"

  # ── 1) Hub health ────────────────────────────────────────────
  hub_http_code="$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:$HUB_PORT/api/health" 2>/dev/null || echo "000")"

  if ! echo "$hub_http_code" | grep -qE "^2|^3"; then
    # Hub appears dead — restart it
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] 🚨 Hub health check FAILED (HTTP $hub_http_code) — restarting hub" >> "$RUNTIME_DIR/logs/watchdog.log"
    old_hub=$(read_pid "hub")
    if is_alive "$old_hub"; then
      echo "[$(date '+%Y-%m-%d %H:%M:%S')] 🛑 Killing old hub PID=$old_hub" >> "$RUNTIME_DIR/logs/watchdog.log"
      kill "$old_hub" 2>/dev/null || true
      sleep 1
    fi
    # Restart hub in background (micro-hub, not Next.js)
    cd "$REPO_DIR"
    nohup node hub/server.mjs > "$RUNTIME_DIR/logs/hub.log" 2>&1 &
    new_hub=$!
    write_pid "hub" "$new_hub"
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] 🔄 Hub restarted PID=$new_hub" >> "$RUNTIME_DIR/logs/watchdog.log"
  else
    hub_was_healthy="$(jq -r '.hub.status' "$RUNTIME_DIR/state/status.json" 2>/dev/null || echo "old")"
    [ "$hub_was_healthy" != "healthy" ] && echo "[$(date '+%Y-%m-%d %H:%M:%S')] ✓ Hub recovered (HTTP $hub_http_code)" >> "$RUNTIME_DIR/logs/watchdog.log"
  fi

  # ── 2) Agent heartbeat freshness ───────────────────────────────
  agent_json="$REPO_DIR/.ai-helper-agent.json"
  if [ -f "$agent_json" ]; then
    mtime=$(stat -c %Y "$agent_json" 2>/dev/null || echo 0)
    now=$(date +%s)
    age=$((now - mtime))
    max_age=300  # 5 minutes

    if [ "$age" -gt "$max_age" ]; then
      echo "[$(date '+%Y-%m-%d %H:%M:%S')] 🚨 Agent heartbeat stale (age=${age}s, max=${max_age}s) — restarting agent" >> "$RUNTIME_DIR/logs/watchdog.log"
      old_agent=$(read_pid "agent")
      if is_alive "$old_agent"; then
        echo "[$(date '+%Y-%m-%d %H:%M:%S')] 🛑 Killing old agent PID=$old_agent" >> "$RUNTIME_DIR/logs/watchdog.log"
        kill "$old_agent" 2>/dev/null || true
        sleep 1
      fi
      # Restart agent
      cd "$REPO_DIR"
      nohup node agent/ai-helper-agent.mjs --hub "http://127.0.0.1:$HUB_PORT" --name "$AGENT_NAME" > "$RUNTIME_DIR/logs/agent.log" 2>&1 &
      new_agent=$!
      write_pid "agent" "$new_agent"
      echo "[$(date '+%Y-%m-%d %H:%M:%S')] 🔄 Agent restarted PID=$new_agent" >> "$RUNTIME_DIR/logs/watchdog.log"
    else
      echo "[$(date '+%Y-%m-%d %H:%M:%S')] ✓ Agent heartbeat fresh (age=${age}s)" >> "$RUNTIME_DIR/logs/watchdog.log" 2>/dev/null || true
    fi
  else
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] ⚠  Agent JSON not found: $agent_json" >> "$RUNTIME_DIR/logs/watchdog.log"
  fi

  # ── 3) Write combined status file ─────────────────────────────
  write_status

  # ── 4) Periodic log heartbeat ─────────────────────────────────
  cycle=$((cycle + 1))
  if [ "$cycle" -ge 20 ]; then
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] 💓 Watchdog cycle #${cycle} — monitoring hub+agent" >> "$RUNTIME_DIR/logs/watchdog.log"
    cycle=0
  fi
done
