#!/bin/bash
# Assemble the sellable kit tarball from this repo's live sources.
# Output: dist/ai-helper-phone-kit.tar.gz  (upload this file to Gumroad)
#
# Sources of truth stay in the repo root (hub/, agent/, TERMUX.md,
# ARCHITECTURE.md) — this script copies them at build time so the kit
# can never drift out of date like a committed copy would.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="$(tr -d '[:space:]' < "$ROOT/kit/VERSION")"
STAGE="$ROOT/dist/ai-helper-phone-kit"
OUT="$ROOT/dist/ai-helper-phone-kit.tar.gz"

rm -rf "$ROOT/dist"
mkdir -p "$STAGE/hub/pages" "$STAGE/agent" "$STAGE/docs" "$STAGE/examples"

cp "$ROOT/hub/server.mjs" "$STAGE/hub/server.mjs"
cp "$ROOT/hub/pages"/*.html "$STAGE/hub/pages/"
cp "$ROOT/agent/ai-helper-agent.mjs" "$STAGE/agent/ai-helper-agent.mjs"
cp "$ROOT/agent/bluesky-digest.mjs" "$STAGE/agent/bluesky-digest.mjs"
cp "$ROOT/TERMUX.md" "$STAGE/docs/TERMUX.md"
cp "$ROOT/ARCHITECTURE.md" "$STAGE/docs/ARCHITECTURE.md"
cp "$ROOT/kit/README.md" "$STAGE/README.md"
cp "$ROOT/kit/LICENSE" "$STAGE/LICENSE"
cp "$ROOT/kit/VERSION" "$STAGE/VERSION"
cp "$ROOT/kit/examples/tasks.md" "$STAGE/examples/tasks.md"

if ! tar -czf "$OUT" -C "$ROOT/dist" ai-helper-phone-kit 2>/dev/null; then
  # Fallback for environments where tar cannot exec gzip (e.g. some Android shells)
  python3 - "$ROOT/dist" "$OUT" <<'PYEOF'
import sys, tarfile, os
src, out = sys.argv[1], sys.argv[2]
with tarfile.open(out, 'w:gz') as tf:
    tf.add(os.path.join(src, 'ai-helper-phone-kit'), arcname='ai-helper-phone-kit')
PYEOF
fi

echo "Built: $OUT"
echo "Version: $VERSION"
ls -lh "$OUT"
if command -v sha256sum >/dev/null 2>&1; then sha256sum "$OUT"; fi
tar -tzf "$OUT"
