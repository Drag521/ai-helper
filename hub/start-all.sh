#!/bin/bash
# AI Helper — start everything inside proot-Debian.
# Launched by the Termux:Boot wrapper, which keeps this proot session
# alive with a stay-alive loop (when the tracer exits, children die).
set -u
# Proot's own node/pnpm FIRST (glibc binaries), host Termux bin LAST
# (for termux-* commands: battery/wifi/tts/contact-list).
export PATH="/usr/local/bin:/usr/bin:/bin:/data/data/com.termux/files/usr/bin"
export HUB_URL="http://127.0.0.1:13000"
export AI_HELPER_LAN_SCAN_SECONDS="${AI_HELPER_LAN_SCAN_SECONDS:-21600}"
cd /data/data/com.termux/files/home/ai-helper || exit 1

# Build if missing or stale — fresh clones and post-git-pull need this.
if [ ! -d node_modules ] || [ ! -f .next/BUILD_ID ]; then
  echo "install+build: node_modules or .next/BUILD_ID missing"
  pnpm install --frozen-lockfile
  pnpm build
fi

nohup pnpm start > ~/next.log 2>&1 &
sleep 5
nohup node agent/ai-helper-agent.mjs --hub "$HUB_URL" --name my-phone > ~/agent.log 2>&1 &

ENV_FILE="/data/data/com.termux/files/home/.bluesky.env"
if [ -f "$ENV_FILE" ]; then set -a; . "$ENV_FILE"; set +a; fi
if [ -n "${BSKY_HANDLE:-}" ] && [ -n "${BSKY_APP_PASSWORD:-}" ]; then
  nohup bash -c 'while true; do node agent/bluesky-digest.mjs; sleep 21600; done' > ~/poster.log 2>&1 &
fi
echo "stack starting: next=:13000 agent=on poster=${BSKY_HANDLE:+on}"
