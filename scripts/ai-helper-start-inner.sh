#!/bin/bash
# AI Helper — inside-proot-Debian starter (full Next.js hub).
# Runs INSIDE proot-Debian (fake root). Launched by:
#   - scripts/ai-helper-start.sh  (host Termux wrapper, preferred)
#   - hub/start-all.sh            (back-compat alias, delegates here)
# Do NOT run this directly in host Termux: Next/SWC has no Android binary.
set -u

# ── Resolve repo (shared Termux-home checkout is visible inside proot) ──
if [ -n "${AI_HELPER_REPO_DIR:-}" ] && [ -f "${AI_HELPER_REPO_DIR}/package.json" ]; then
  REPO_DIR="$AI_HELPER_REPO_DIR"
elif [ -f "/data/data/com.termux/files/home/ai-helper/package.json" ]; then
  REPO_DIR="/data/data/com.termux/files/home/ai-helper"
elif [ -f "$HOME/ai-helper/package.json" ]; then
  REPO_DIR="$HOME/ai-helper"
else
  echo "❌ Repo not found. Clone in host Termux first (see TERMUX-PROOT.md):"
  echo "   git clone https://github.com/Drag521/ai-helper.git ~/ai-helper"
  exit 1
fi

# Glibc node/pnpm from Debian FIRST; Termux host bin LAST (termux-* commands).
export PATH="/usr/local/bin:/usr/bin:/bin:/data/data/com.termux/files/usr/bin:$PATH"
export AI_HELPER_IN_PROOT=1
export HUB_URL="http://127.0.0.1:13000"
export AI_HELPER_LAN_SCAN_SECONDS="${AI_HELPER_LAN_SCAN_SECONDS:-21600}"

# Shared credential env (host Termux home is bind-mounted into proot).
# Holds OPTIONAL secrets: AI_HELPER_OPENROUTER_KEY, AI_HELPER_AGENT_NAME,
# AI_HELPER_AGENT_CONFIG. chmod 600. Never commit it.
for env_file in "/data/data/com.termux/files/home/.ai-helper-env" "$HOME/.ai-helper-env"; do
  if [ -f "$env_file" ]; then
    set -a; . "$env_file"; set +a
  fi
done

# Shared-home fix: inside proot homedir()=/root, but repo/state live in
# $REPO_DIR (shared Termux home). Point every homedir()-based store there.
export AI_HELPER_HOME="$REPO_DIR"
export AI_HELPER_AGENT_CONFIG="${AI_HELPER_AGENT_CONFIG:-$REPO_DIR/.ai-helper-agent.json}"

RUNTIME_DIR="${REPO_DIR}/.runtime"
HUB_PORT="${AI_HELPER_HUB_PORT:-13000}"
AGENT_NAME="${AI_HELPER_AGENT_NAME:-my-phone}"
mkdir -p "$RUNTIME_DIR/logs" "$RUNTIME_DIR/pids" "$RUNTIME_DIR/state"
mkdir -p "$REPO_DIR/logs/archive" "$REPO_DIR/tmp"

# ── One-time migration: state written under /root/ai-helper by older
# builds (homedir() inside proot) moves into the shared repo home.
# Newer file wins; the replaced file is kept as <name>.bak-<ts>.
migrate_state() {
  local src="$1" dest="$2"
  [ -f "$src" ] || return 0
  if [ ! -f "$dest" ] || [ "$src" -nt "$dest" ]; then
    [ -f "$dest" ] && cp "$dest" "$dest.bak-$(date +%s)"
    cp "$src" "$dest" && echo "📦 migrated $src -> $dest"
  fi
}
for f in hub.json config.json watchtower.json; do
  migrate_state "$HOME/ai-helper/$f" "$REPO_DIR/$f"
done
migrate_state "$HOME/.ai-helper-agent.json" "$AI_HELPER_AGENT_CONFIG"

# Shim so `~/ai-helper/...` in shells/agent allowlist works inside proot.
if [ "$REPO_DIR" != "$HOME/ai-helper" ] && [ ! -e "$HOME/ai-helper" ]; then
  ln -s "$REPO_DIR" "$HOME/ai-helper" 2>/dev/null || true
fi

write_pid() { local n="$1" p="$2"; echo "$p" > "$RUNTIME_DIR/pids/${n}.pid"; echo "🔢 $n PID: $p"; }
read_pid() {
  local f="$RUNTIME_DIR/pids/$1.pid"
  if [ -f "$f" ]; then cat "$f"; else echo "0"; fi
}
is_alive() {
  local p="$1"
  [ -n "$p" ] && [ "$p" != "0" ] && [ -d "/proc/$p" ] && [ -f "/proc/$p/cmdline" ]
}
hub_healthy() {
  [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$HUB_PORT/api/health" 2>/dev/null || echo 000)" != "000" ] \
    && curl -s "http://127.0.0.1:$HUB_PORT/api/health" 2>/dev/null | grep -q '"success":true'
}

cd "$REPO_DIR" || exit 1

# ── Build if missing or stale (fresh clone / post-git-pull) ──────────
need_build=0
[ ! -d node_modules ] && need_build=1
[ ! -f .next/BUILD_ID ] && need_build=1
if [ -f .next/BUILD_ID ] && { [ package.json -nt .next/BUILD_ID ] || [ pnpm-lock.yaml -nt .next/BUILD_ID ]; }; then
  need_build=1
fi
if [ "$need_build" = "1" ]; then
  echo "📦 install+build (first run / after pull — a few minutes, keep plugged in)..."
  command -v pnpm >/dev/null 2>&1 || { corepack enable >/dev/null 2>&1 || npm install -g pnpm >/dev/null 2>&1 || true; }
  pnpm install --frozen-lockfile || { echo "❌ pnpm install failed"; exit 1; }
  pnpm build || { echo "❌ pnpm build failed — see output above"; exit 1; }
fi

# ── 1. Next.js hub ────────────────────────────────────────────────────
if is_alive "$(read_pid hub)" && hub_healthy; then
  echo "✅ Hub already running (PID $(read_pid hub))"
  HUB_PID="$(read_pid hub)"
else
  echo "🚀 Starting Next hub on :$HUB_PORT ..."
  nohup pnpm start > "$RUNTIME_DIR/logs/hub.log" 2>&1 &
  HUB_PID=$!
  write_pid "hub" "$HUB_PID"
  tries=0
  while [ "$tries" -lt 30 ]; do
    hub_healthy && break
    tries=$((tries + 1)); sleep 2
  done
  if ! hub_healthy; then
    echo "❌ Hub not healthy after 60s — check $RUNTIME_DIR/logs/hub.log"; exit 1
  fi
  echo "✅ Hub healthy on 127.0.0.1:$HUB_PORT"
fi

# ── 2. Agent ──────────────────────────────────────────────────────────
if is_alive "$(read_pid agent)"; then
  echo "✅ Agent already running (PID $(read_pid agent))"; AGENT_PID="$(read_pid agent)"
else
  echo "🤖 Starting agent ($AGENT_NAME)..."
  nohup node agent/ai-helper-agent.mjs --hub "$HUB_URL" --name "$AGENT_NAME" > "$RUNTIME_DIR/logs/agent.log" 2>&1 &
  AGENT_PID=$!; write_pid "agent" "$AGENT_PID"
fi

# ── 3. Bluesky poster (optional, only if credentials present) ─────────
POSTER_PID=0
ENV_FILE="/data/data/com.termux/files/home/.bluesky.env"
if [ -f "$ENV_FILE" ]; then set -a; . "$ENV_FILE"; set +a; fi
if [ -n "${BSKY_HANDLE:-}" ] && [ -n "${BSKY_APP_PASSWORD:-}" ]; then
  if is_alive "$(read_pid poster)"; then
    POSTER_PID="$(read_pid poster)"; echo "✅ Poster already running (PID $POSTER_PID)"
  else
    nohup bash -c 'while true; do node agent/bluesky-digest.mjs; sleep 21600; done' > "$RUNTIME_DIR/logs/poster.log" 2>&1 &
    POSTER_PID=$!; write_pid "poster" "$POSTER_PID"; echo "▶️  Poster loop PID=$POSTER_PID"
  fi
fi

# ── 4. Watchdog ───────────────────────────────────────────────────────
WATCHDOG_PID="$(read_pid watchdog)"
if is_alive "$WATCHDOG_PID"; then
  echo "✅ Watchdog already running (PID $WATCHDOG_PID)"
else
  echo "👁️  Starting watchdog..."
  nohup bash "$REPO_DIR/scripts/ai-helper-watchdog.sh" > "$RUNTIME_DIR/logs/watchdog-out.log" 2>&1 &
  WATCHDOG_PID=$!; write_pid "watchdog" "$WATCHDOG_PID"
fi

cat > "$RUNTIME_DIR/pids/master.pid" <<MASTER
hub: $HUB_PID
agent: $AGENT_PID
poster: $POSTER_PID
watchdog: $WATCHDOG_PID
MASTER

echo ""
echo "========================================="
echo "  AI Helper stack is running (proot-Debian)"
echo "  Hub:      http://127.0.0.1:$HUB_PORT (PID=$HUB_PID)"
echo "  Agent:    PID=$AGENT_PID (name=$AGENT_NAME)"
echo "  Poster:   PID=$POSTER_PID"
echo "  Watchdog: PID=$WATCHDOG_PID"
echo "  Logs:     $RUNTIME_DIR/logs/"
echo "  Stop:     bash $REPO_DIR/scripts/ai-helper-stop.sh   (host or proot)"
echo "========================================="
