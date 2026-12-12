#!/bin/bash
# ═══════════════════════════════════════════════════════════════════
#  AI HELPER — Chromebook / Linux installer
#
#  From a repo checkout:
#    bash INSTALL.sh
#  One-liner (clones the repo for you):
#    curl -fsSL https://raw.githubusercontent.com/Drag521/ai-helper/main/INSTALL.sh | bash
#
#  What it does:
#    1. Installs Node.js 24 + pnpm 10.33.4 (via nvm/corepack)
#    2. Gets the app into ~/ai-helper-app (copy, pull, or git clone)
#    3. pnpm install --frozen-lockfile && pnpm build
#    4. Runs public/scripts/setup.sh (~/ai-helper runtime dir, cron jobs)
#    5. Prints how to start it + optional systemd auto-start
#
#  Overrides: AI_HELPER_DIR, AI_HELPER_REPO
# ═══════════════════════════════════════════════════════════════════

set -euo pipefail

APP_DIR="${AI_HELPER_DIR:-${HOME}/ai-helper-app}"
REPO_URL="${AI_HELPER_REPO:-https://github.com/Drag521/ai-helper.git}"
LOG="${HOME}/ai-helper-install.log"

GREEN='\033[0;32m'; AMBER='\033[0;33m'; RED='\033[0;31m'; CYAN='\033[0;36m'; NC='\033[0m'
ok()   { echo -e "${GREEN}  ✓ $*${NC}" | tee -a "${LOG}"; }
warn() { echo -e "${AMBER}  ⚠ $*${NC}" | tee -a "${LOG}"; }
err()  { echo -e "${RED}  ✗ $*${NC}" | tee -a "${LOG}"; }
step() { echo -e "\n${CYAN}► $*${NC}" | tee -a "${LOG}"; }

echo "╔══════════════════════════════════════════════════╗" | tee -a "${LOG}"
echo "║        AI HELPER — INSTALLER                     ║" | tee -a "${LOG}"
echo "╚══════════════════════════════════════════════════╝" | tee -a "${LOG}"
echo "[$(date '+%Y-%m-%d %H:%M:%S')] app dir: ${APP_DIR}" | tee -a "${LOG}"

# ── STEP 1 — Node 24 via nvm ────────────────────────────────────
step "STEP 1/5 — Node.js 24 (nvm)"

# Find or install nvm
if [ -s "${HOME}/.nvm/nvm.sh" ]; then
  export NVM_DIR="${HOME}/.nvm"
elif [ -s "${HOME}/.config/nvm/nvm.sh" ]; then
  export NVM_DIR="${HOME}/.config/nvm"
elif [ -n "${NVM_DIR:-}" ] && [ -s "${NVM_DIR}/nvm.sh" ]; then
  :
else
  curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.7/install.sh | bash 2>&1 | tail -5 | tee -a "${LOG}"
  if [ -s "${HOME}/.nvm/nvm.sh" ]; then export NVM_DIR="${HOME}/.nvm"
  elif [ -s "${HOME}/.config/nvm/nvm.sh" ]; then export NVM_DIR="${HOME}/.config/nvm"
  fi
fi

# shellcheck source=/dev/null
source "${NVM_DIR}/nvm.sh"
nvm install 24 2>&1 | tail -3 | tee -a "${LOG}"
nvm use 24 >/dev/null 2>&1 || true
nvm alias default 24 >/dev/null 2>&1 || true
ok "Node.js: $(node --version)"

# Persist nvm in .bashrc if missing
if ! grep -q 'NVM_DIR' "${HOME}/.bashrc" 2>/dev/null; then
  cat >> "${HOME}/.bashrc" <<BASHRC

# nvm
export NVM_DIR="${NVM_DIR}"
[ -s "\${NVM_DIR}/nvm.sh" ] && \. "\${NVM_DIR}/nvm.sh"
BASHRC
  ok ".bashrc updated with nvm"
fi

# ── STEP 2 — pnpm 10.33.4 ───────────────────────────────────────
step "STEP 2/5 — pnpm"

if command -v corepack >/dev/null 2>&1; then
  corepack enable
  corepack prepare pnpm@10.33.4 --activate
else
  npm install -g pnpm@10.33.4 2>&1 | tail -2 | tee -a "${LOG}"
fi
ok "pnpm: $(pnpm --version)"

# ── STEP 3 — Get the app into APP_DIR ───────────────────────────
step "STEP 3/5 — App: ${APP_DIR}"

SCRIPT_PATH="${BASH_SOURCE[0]:-}"
SCRIPT_DIR=""
if [ -n "${SCRIPT_PATH}" ] && [ -f "${SCRIPT_PATH}" ]; then
  SCRIPT_DIR="$(cd "$(dirname "${SCRIPT_PATH}")" && pwd)"
fi

if [ -n "${SCRIPT_DIR}" ] && [ -f "${SCRIPT_DIR}/package.json" ] && [ -d "${SCRIPT_DIR}/app" ]; then
  # Running from a repo checkout — copy it over.
  if [ "${SCRIPT_DIR}" = "${APP_DIR}" ]; then
    ok "Already running from ${APP_DIR}"
  else
    mkdir -p "${APP_DIR}"
    (cd "${SCRIPT_DIR}" && tar --exclude=.git --exclude=node_modules --exclude=.next --exclude=playwright-report -cf - .) \
      | (cd "${APP_DIR}" && tar -xf -)
    ok "Copied checkout -> ${APP_DIR}"
  fi
elif [ -d "${APP_DIR}/.git" ]; then
  git -C "${APP_DIR}" pull --ff-only 2>&1 | tee -a "${LOG}"
  ok "Updated existing checkout"
elif [ -d "${APP_DIR}" ] && [ -f "${APP_DIR}/package.json" ]; then
  ok "App already present at ${APP_DIR} (leaving as-is)"
else
  command -v git >/dev/null 2>&1 || { err "git not found — install it first (sudo apt-get install -y git)"; exit 1; }
  git clone "${REPO_URL}" "${APP_DIR}" 2>&1 | tee -a "${LOG}"
  ok "Cloned ${REPO_URL}"
fi

# ── STEP 4 — Install + build ────────────────────────────────────
step "STEP 4/5 — pnpm install + build"

cd "${APP_DIR}"
pnpm install --frozen-lockfile 2>&1 | tail -5 | tee -a "${LOG}"
pnpm build 2>&1 | tail -15 | tee -a "${LOG}"
ok "Build complete"

# ── STEP 5 — Runtime dirs, scripts, cron ────────────────────────
step "STEP 5/5 — Runtime setup (~/ai-helper)"

bash "${APP_DIR}/public/scripts/setup.sh" 2>&1 | tee -a "${LOG}" || \
  warn "setup.sh reported problems — see ${LOG} (app still installed)"

if command -v adb >/dev/null 2>&1; then
  ok "ADB found: $(adb version 2>/dev/null | head -1)"
else
  warn "ADB not found (only needed for the Shizuku/ADB project): sudo apt-get install -y adb"
fi

echo ""
echo "╔══════════════════════════════════════════════════╗"
echo "║                  SETUP COMPLETE                  ║"
echo "╚══════════════════════════════════════════════════╝"
echo ""
echo "  Start the app (open a NEW terminal first so nvm loads):"
echo "    cd ${APP_DIR} && pnpm start"
echo "  Then open: http://localhost:13000"
echo ""
echo "  Optional auto-start at boot:"
echo "    mkdir -p ~/.config/systemd/user"
echo "    cp ${APP_DIR}/systemd/ai-helper.service ~/.config/systemd/user/"
echo "    systemctl --user daemon-reload && systemctl --user enable --now ai-helper.service"
echo ""
