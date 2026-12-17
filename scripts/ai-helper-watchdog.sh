#!/bin/bash
# AI Helper — Self-monitoring watchdog (runs INSIDE proot-Debian).
# Every AI_HELPER_WATCHDOG_INTERVAL seconds:
#   1. Pings the Next hub health endpoint; restarts it (pnpm start) if dead
#   2. Checks agent heartbeat freshness; restarts the agent if stale
#   3. Writes combined status to $REPO/.runtime/state/status.json
# Started by scripts/ai-helper-start-inner.sh; also runnable standalone
# inside proot:  proot-distro login debian -- bash ~/ai-helper/scripts/ai-helper-watchdog.sh
set -u

if [ -n "${AI_HELPER_REPO_DIR:-}" ] && [ -f "${AI_HELPER_REPO_DIR}/package.json" ]; then
  REPO_DIR="$AI_HELPER_REPO_DIR"
elif [ -f "/data/data/com.termux/files/home/ai-helper/package.json" ]; then
  REPO_DIR="/data/data/com.termux/files/home/ai-helper"
else
  REPO_DIR="${AI_HELPER_REPO_DIR:-$HOME/ai-helper}"
fi
export PATH="/usr/local/bin:/usr/bin:/bin:/data/data/com.termux/files/usr/bin:$PATH"
for env_file in "/data/data/com.termux/files/home/.ai-helper-env" "$HOME/.ai-helper-env"; do
  [ -f "$env_file" ] && { set -a; . "$env_file"; set +a; }
done

RUNTIME_DIR="${REPO_DIR}/.runtime"
HUB_PORT="${AI_HELPER_HUB_PORT:-13000}"
WATCHDOG_INTERVAL="${AI_HELPER_WATCHDOG_INTERVAL:-30}"
AGENT_NAME="${AI_HELPER_AGENT_NAME:-my-phone}"
mkdir -p "$RUNTIME_DIR/logs" "$RUNTIME_DIR/pids" "$RUNTIME_DIR/state"

write_pid() { echo "$2" > "$RUNTIME_DIR/pids/$1.pid"; }
read_pid() {
  local f="$RUNTIME_DIR/pids/$1.pid"
  if [ -f "$f" ]; then cat "$f"; else echo "0"; fi
}
is_alive() {
  local p="$1"
  [ -n "$p" ] && [ "$p" != "0" ] && [ -d "/proc/$p" ] && [ -f "/proc/$p/cmdline" ]
}
hub_healthy() {
  curl -s "http://127.0.0.1:$HUB_PORT/api/health" 2>/dev/null | grep -q '"success":true'
}
logline() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*" >> "$RUNTIME_DIR/logs/watchdog.log"; }

# Agent heartbeat file: prefer the shared config path from the env file,
# fall back to this proot's home, then the repo copy.
agent_json_path() {
  if [ -n "${AI_HELPER_AGENT_CONFIG:-}" ] && [ -f "$AI_HELPER_AGENT_CONFIG" ]; then
    echo "$AI_HELPER_AGENT_CONFIG"
  elif [ -f "$HOME/.ai-helper-agent.json" ]; then
    echo "$HOME/.ai-helper-agent.json"
  else
    echo "$REPO_DIR/.ai-helper-agent.json"
  fi
}

start_hub() {
  cd "$REPO_DIR" || return 1
  [ ! -f .next/BUILD_ID ] && { pnpm install --frozen-lockfile && pnpm build; }
  nohup pnpm start > "$RUNTIME_DIR/logs/hub.log" 2>&1 &
  write_pid "hub" "$!"
  logline "🔄 Hub (re)started PID=$!"
}
start_agent() {
  cd "$REPO_DIR" || return 1
  nohup node agent/ai-helper-agent.mjs --hub "http://127.0.0.1:$HUB_PORT" --name "$AGENT_NAME" > "$RUNTIME_DIR/logs/agent.log" 2>&1 &
  write_pid "agent" "$!"
  logline "🔄 Agent (re)started PID=$!"
}

echo "👁️  Watchdog starting — interval ${WATCHDOG_INTERVAL}s — PID $$"
write_pid "watchdog" "$$"
cycle=0
while true; do
  sleep "$WATCHDOG_INTERVAL"

  # ── 1) Hub ──────────────────────────────────────────────────────
  hub_status="healthy"
  if ! hub_healthy; then
    hub_status="restarting"
    logline "🚨 Hub health check failed — restarting Next hub"
    old_hub="$(read_pid hub)"
    if is_alive "$old_hub"; then kill "$old_hub" 2>/dev/null || true; sleep 2; fi
    start_hub
    tries=0
    while [ "$tries" -lt 15 ] && ! hub_healthy; do tries=$((tries + 1)); sleep 2; done
    hub_healthy && hub_status="recovered" || hub_status="down"
  fi

  # ── 2) Agent heartbeat ───────────────────────────────────────────
  agent_status="missing"; age=0
  agent_json="$(agent_json_path)"
  if [ -f "$agent_json" ]; then
    mtime=$(stat -c %Y "$agent_json" 2>/dev/null || echo 0)
    age=$(( $(date +%s) - mtime ))
    if [ "$age" -gt 300 ]; then
      agent_status="stale"
      logline "🚨 Agent heartbeat stale (age=${age}s, max=300s) — restarting agent"
      old_agent="$(read_pid agent)"
      if is_alive "$old_agent"; then kill "$old_agent" 2>/dev/null || true; sleep 1; fi
      start_agent
      agent_status="restarted"
    else
      agent_status="ok"
    fi
  else
    logline "⚠  Agent JSON not found: $agent_json (agent may need --register)"
  fi

  # ── 3) Status file (heredoc UNQUOTED so $vars expand at write time) ──
  cat > "$RUNTIME_DIR/state/status.json" <<EOF
{
  "timestamp": "$(date -u --iso-8601=seconds)",
  "hub": { "status": "$hub_status", "pid": "$(read_pid hub)", "url": "http://127.0.0.1:$HUB_PORT" },
  "agent": { "status": "$agent_status", "pid": "$(read_pid agent)", "name": "$AGENT_NAME", "age_s": "$age" },
  "watchdog": { "status": "running", "pid": "$$", "interval_s": "$WATCHDOG_INTERVAL" }
}
EOF

  cycle=$((cycle + 1))
  if [ "$cycle" -ge 20 ]; then
    logline "💓 Watchdog cycle #$cycle — hub=$hub_status agent=$agent_status"
    cycle=0
  fi
done
