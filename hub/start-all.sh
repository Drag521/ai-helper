#!/bin/bash
# AI Helper — start everything inside proot-Debian.
# Back-compat alias: the real starter is scripts/ai-helper-start-inner.sh.
# Kept so older Termux:Boot snippets that call hub/start-all.sh still work.
# New setups: call scripts/ai-helper-start.sh in HOST Termux instead
# (it enters proot for you) — see TERMUX-PROOT.md.
set -u
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
exec bash "$SCRIPT_DIR/../scripts/ai-helper-start-inner.sh"
