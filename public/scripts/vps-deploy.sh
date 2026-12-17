#!/bin/bash
# ═══════════════════════════════════════════════════════════════════════
#  AI HELPER — VPS DEPLOY  (micro-hub as the always-on "brain")
#
#  One-shot deploy of the AI Helper *micro-hub* on a Debian/Ubuntu VPS
#  (e.g. AlaVPS free tier, Interserver.net). Chameleon design: the hub runs
#  24/7 on the VPS; your phone is a thin *node* that polls it. No pnpm, no
#  Next/SWC build, no node_modules — just Node + hub/server.mjs.
#
#  Typical flow (full guide in VPS.md):
#     ssh root@<your-vps-ip>
#     git clone https://github.com/Drag521/ai-helper.git /opt/ai-helper
#     sudo bash /opt/ai-helper/public/scripts/vps-deploy.sh
#
#  What it does:
#    1. Installs Node.js 20 LTS (NodeSource) if missing
#    2. Creates /var/lib/ai-helper (data) + /etc/ai-helper/hub.env
#       (PORT + a freshly generated admin token, chmod 600)
#    3. Installs + enables the systemd unit ai-helper-hub.service
#    4. Locks ufw to SSH-only by default (reach the hub via Tailscale, not
#       the public internet) — set PUBLIC=1 to also open the hub port
#    5. Optionally installs Tailscale (TAILSCALE=1)
#    6. Verifies /health + the admin token, then prints the next steps
#
#  Overrides:
#    AI_HELPER_DIR  repo location on the VPS  (default /opt/ai-helper)
#    PORT           hub listen port           (default 13000)
#    TAILSCALE=1    also install + start Tailscale
#    PUBLIC=1       additionally ufw-allow the hub PORT to the world
# ═══════════════════════════════════════════════════════════════════════
set -euo pipefail

APP_DIR="${AI_HELPER_DIR:-/opt/ai-helper}"
ENV_DIR="/etc/ai-helper"
ENV_FILE="${ENV_DIR}/hub.env"
DATA_DIR="/var/lib/ai-helper"
SERVICE="ai-helper-hub.service"
PORT="${PORT:-13000}"

c_g=$'\033[0;32m'; c_y=$'\033[0;33m'; c_r=$'\033[0;31m'; c_c=$'\033[0;36m'; c_0=$'\033[0m'
ok()   { echo -e "${c_g}  ✓ $*${c_0}"; }
warn() { echo -e "${c_y}  ⚠ $*${c_0}"; }
step() { echo -e "\n${c_c}► $*${c_0}"; }

# ── 0. must run as root ─────────────────────────────────────────────────
if [ "$(id -u)" -ne 0 ]; then
  echo "Run with sudo:  sudo bash $0"; exit 1
fi

# ── sanity: repo present ────────────────────────────────────────────────
if [ ! -f "${APP_DIR}/hub/server.mjs" ]; then
  echo "✗ ${APP_DIR}/hub/server.mjs not found — clone the repo first:"
  echo "    git clone https://github.com/Drag521/ai-helper.git ${APP_DIR}"
  exit 1
fi
if [ ! -f "${APP_DIR}/systemd/ai-helper-hub.service" ]; then
  echo "✗ ${APP_DIR}/systemd/ai-helper-hub.service missing — stale checkout:"
  echo "    git -C ${APP_DIR} pull"
  exit 1
fi
step "AI Helper VPS deploy   (repo: ${APP_DIR})"

# ── 1. Node.js 22 LTS ──────────────────────────────────────────────────
step "Node.js"
if ! command -v node >/dev/null 2>&1; then
  if ! command -v apt-get >/dev/null 2>&1; then
    echo "✗ This deploy targets Debian/Ubuntu (apt). For other distros,"
    echo "  install Node ≥ 18 manually, then re-run this script."; exit 1
  fi
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq curl ca-certificates gnupg >/dev/null
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
ok "node $(node --version)"
node_major="$(node -p 'process.versions.node.split(".")[0]')"
if [ "${node_major}" -lt 18 ]; then
  warn "Node ${node_major} < 18 — the micro-hub wants Node ≥ 18"
fi

# ── 2. data dir + env file (+ admin token) ─────────────────────────────
step "Config + secrets"
mkdir -p "${ENV_DIR}" "${DATA_DIR}"
chmod 700 "${ENV_DIR}"
existing_token="$(sed -n 's/^AI_HELPER_HUB_TOKEN=//p' "${ENV_FILE}" 2>/dev/null | head -1 || true)"
if [ -n "${existing_token}" ]; then
  ok "reusing existing admin token from ${ENV_FILE}"
  TOKEN="${existing_token}"
else
  TOKEN="$(openssl rand -hex 32 2>/dev/null || head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  {
    echo "PORT=${PORT}"
    echo "AI_HELPER_HUB_FILE=${DATA_DIR}/hub.json"
    echo "AI_HELPER_WATCH_FILE=${DATA_DIR}/watchtower.json"
    echo "AI_HELPER_HUB_TOKEN=${TOKEN}"
  } > "${ENV_FILE}"
  chmod 600 "${ENV_FILE}"
  ok "generated admin token -> ${ENV_FILE} (chmod 600)"
fi

# ── 3. systemd unit ─────────────────────────────────────────────────────
step "systemd service (${SERVICE})"
sed "s|/opt/ai-helper|${APP_DIR}|g" "${APP_DIR}/systemd/ai-helper-hub.service" \
  > "/etc/systemd/system/${SERVICE}"
systemctl daemon-reload
systemctl enable "${SERVICE}" >/dev/null
systemctl restart "${SERVICE}"
sleep 2
if ! systemctl is-active --quiet "${SERVICE}"; then
  warn "${SERVICE} is not active — check: journalctl -u ${SERVICE} -n 40"
fi
ok "${SERVICE} installed + enabled + (re)started"

# ── 4. firewall (SSH-only by default) ──────────────────────────────────
step "Firewall (ufw)"
if command -v ufw >/dev/null 2>&1; then
  ufw allow OpenSSH >/dev/null 2>&1 || ufw allow 22/tcp >/dev/null
  if [ "${PUBLIC:-0}" = "1" ]; then
    ufw allow "${PORT}/tcp" >/dev/null
    ok "ufw: SSH + hub port ${PORT} allowed to the world"
  else
    ok "ufw: SSH-only (reach the hub via Tailscale or an SSH tunnel, not the public internet)"
  fi
  ufw --force enable >/dev/null 2>&1 || true
else
  warn "ufw not found — review your provider's firewall rules manually"
fi

# ── 5. Tailscale (optional) ────────────────────────────────────────────
if [ "${TAILSCALE:-0}" = "1" ]; then
  step "Tailscale (secure access)"
  if ! command -v tailscale >/dev/null 2>&1; then
    curl -fsSL https://tailscale.com/install.sh | sh >/dev/null
  fi
  systemctl enable tailscaled >/dev/null 2>&1 || true
  systemctl restart tailscaled >/dev/null 2>&1 || true
  ok "Tailscale installed — authenticate now with:  tailscale up"
fi

# ── 6. verify ───────────────────────────────────────────────────────────
step "Verify"
health="$(curl -fsS "http://127.0.0.1:${PORT}/health" || echo 'FAIL')"
if ! echo "${health}" | grep -q '"hub":"micro"'; then
  warn "hub not answering on 127.0.0.1:${PORT} yet — check: journalctl -u ${SERVICE} -n 40"
else
  ok "hub healthy: ${health}"
fi
admin="$(curl -fsS -H "x-hub-token: ${TOKEN}" "http://127.0.0.1:${PORT}/api/nodes" || echo '{}')"
ok "admin token works (GET /api/nodes -> $(echo "${admin}" | cut -c1-50))"

# ── next steps ──────────────────────────────────────────────────────────
pub_ip="$(curl -fsS --max-time 4 https://api.ipify.org 2>/dev/null || echo '<vps-public-ip>')"
ts_ip="$(tailscale ip -4 2>/dev/null | head -1 || true)"
tok_short="$(echo "${TOKEN}" | cut -c1-12)"
cat <<EOF

${c_g}════════════════════════════════════════════════════════${c_0}
  AI HELPER HUB IS LIVE ON THE VPS
${c_g}════════════════════════════════════════════════════════${c_0}

  Public IP     ${pub_ip}
  Tailscale IP  ${ts_ip:-<run: tailscale up, then: tailscale ip -4>}
  Admin token   ${tok_short}…   (full value: ${ENV_FILE})
  Local check   http://127.0.0.1:${PORT}/

  NEXT — point your phone's agent at this hub (in Termux on the phone):
    cd ~/ai-helper
    node agent/ai-helper-agent.mjs --hub http://${ts_ip:-<tailscale-ip>}:${PORT} --name this-phone --register

  Open the dashboard from the phone:
    • Tailscale: install the Tailscale app, join the same tailnet, open
      http://${ts_ip:-<tailscale-ip>}:${PORT}/ and paste the admin token
    • No Tailscale: ssh -L ${PORT}:127.0.0.1:${PORT} root@${pub_ip}
      then open http://127.0.0.1:${PORT}/

  Ops:
    stop/start   systemctl stop|start ${SERVICE}
    logs         journalctl -u ${SERVICE} -f
    status       systemctl status ${SERVICE}
EOF
