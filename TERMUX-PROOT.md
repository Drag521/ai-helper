# Termux + proot-Debian setup — full Next.js hub on your phone

**Copy-paste guide.** Run blocks top to bottom, in order. Steps marked
*host* run in Termux itself; steps marked *Debian* run inside
`proot-distro login debian`.

## Why proot?

The full Next.js hub can't run in host Termux — Next's SWC compiler
ships no Android/arm64 binary. Inside **proot-Debian** (a real glibc
Linux) it builds and runs normally. The agent, watchdog, and Bluesky
poster also run inside Debian; the node still calls host `termux-*`
commands (battery, wifi, contacts, TTS) because the Termux `bin` dir is
kept at the end of `PATH`.

```
Host Termux ──bash scripts/ai-helper-start.sh──▶ proot-distro login debian
                                                    └─ scripts/ai-helper-start-inner.sh
                                                       ├─ Next hub      :13000
                                                       ├─ agent         (polls hub)
                                                       ├─ Bluesky poster (optional)
                                                       └─ watchdog      (restarts dead parts)
```

Prereqs: phone plugged in for the first build (10–20 min), ~1.5 GB
free storage, Wi-Fi for downloads.

---

## Step 0 — Install Termux properly *(host)*

Get Termux from **F-Droid** (or Termux GitHub releases). Play Store
build is years stale and breaks.

Android: **Settings → Apps → Termux → Battery → Unrestricted**, and
set Battery saver off for Termux. Keep the phone plugged in.

## Step 1 — Host packages *(host)*

```bash
pkg update && pkg upgrade
pkg install -y nodejs git curl jq proot-distro termux-api
termux-wake-lock
```

> If `git clone` later dies with
> `cannot locate symbol "SSL_set_quic_tls_early_data_enabled"`, your
> packages are mixed-version. Fix: `pkg upgrade`, then
> `pkg install git curl openssl`, then retry.

## Step 2 — Install Debian in proot *(host, one-time, ~5–10 min)*

```bash
proot-distro install debian
```

## Step 3 — Node 24 + pnpm inside Debian *(Debian)*

Next 16 needs **Node ≥ 24** (`engines` in package.json). Debian's apt
Node is too old, so install NodeSource 24:

```bash
proot-distro login debian
apt-get update
apt-get install -y curl git ca-certificates jq procps
curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
apt-get install -y nodejs
node -v                     # must print v24.x
corepack enable || npm install -g pnpm
pnpm -v
exit
```

Back in host Termux you should see `~ $` again after `exit`.

## Step 4 — Clone the repo (host home = shared path) *(host)*

Clone in **host** Termux home. Inside Debian it appears at the same
absolute path: `/data/data/com.termux/files/home/ai-helper`.
Do **not** clone a second copy inside Debian's `/root`.

```bash
cd ~
git clone https://github.com/Drag521/ai-helper.git
cd ~/ai-helper
git log --oneline -1
```

## Step 5 — First build inside Debian *(Debian, one-time)*

```bash
proot-distro login debian
cd /data/data/com.termux/files/home/ai-helper
pnpm install --frozen-lockfile
pnpm build
exit
```

(`ai-helper-start-inner.sh` also auto-builds when `node_modules` /
`.next/BUILD_ID` is missing or stale — this step just front-loads it
so the first boot is fast. `pnpm build` failing with a SWC/binary
error means you ran it in host Termux, not Debian.)

## Step 6 — Credentials / env (optional) *(host)*

Create `~/.ai-helper-env` in **host** Termux home (bind-mounted into
Debian, chmod 600, never committed). Add only what you use:

```bash
cat > ~/.ai-helper-env <<'EOF'
AI_HELPER_OPENROUTER_KEY=
AI_HELPER_AGENT_NAME=my-phone
AI_HELPER_AGENT_CONFIG=/data/data/com.termux/files/home/ai-helper/.ai-helper-agent.json
EOF
chmod 600 ~/.ai-helper-env
```

- `AI_HELPER_OPENROUTER_KEY` — free OpenRouter key (enables the
  `assistant_*` intents; see `assistant/MODEL.md` §5b). Leave blank if
  you only run a local Ollama model later.
- Optional Bluesky poster: same pattern, in `~/.bluesky.env`:
  `BSKY_HANDLE=` and `BSKY_APP_PASSWORD=`. The starter loop-posts
  `agent/bluesky-digest.mjs` every 6 hours when both are set.

Restoring live state: copy your backup's `hub.json` / `watchtower.json`
into `~/ai-helper/` from shared storage, e.g.
`cp /sdcard/ai-helper-backup/hub.json ~/ai-helper/` (both are
gitignored runtime state — see `.gitignore`).

## Step 7 — First start *(host)*

```bash
cd ~/ai-helper
bash scripts/ai-helper-start.sh
sleep 5
curl -s localhost:13000/api/health
curl -s localhost:13000/api/nodes
```

Expected: health returns `"success":true`; nodes lists this phone
online. Dashboard: open `http://127.0.0.1:13000` in the phone browser.

> `ai-helper-start.sh` backgrounds the proot session (log:
> `.runtime/logs/proot-boot.log`) and returns immediately. The stay-
> alive loop inside keeps the proot tracer parent alive — if it dies,
> everything inside is reaped. That's why the wrapper exists.

## Step 8 — Auto-start on boot *(host, optional but recommended)*

1. Install **Termux:Boot** from F-Droid, then open Termux once.
2. Create the boot script:

```bash
mkdir -p ~/.termux/boot
cat > ~/.termux/boot/ai-helper.sh <<'EOF'
#!/data/data/com.termux/files/usr/bin/bash
termux-wake-lock
bash /data/data/com.termux/files/home/ai-helper/scripts/ai-helper-start.sh
EOF
chmod +x ~/.termux/boot/ai-helper.sh
```

3. Reboot the phone. After ~1 minute:
   `curl -s localhost:13000/api/health` should answer.
   (`hub/start-all.sh` still works as a back-compat alias for older
   boot snippets — it just delegates to the inner starter.)

## Step 9 — Everyday ops *(host)*

```bash
# Stop everything (hub, agent, poster, watchdog, proot wrapper)
bash ~/ai-helper/scripts/ai-helper-stop.sh

# Restart
bash ~/ai-helper/scripts/ai-helper-stop.sh
bash ~/ai-helper/scripts/ai-helper-start.sh

# Update code, then restart (inner starter rebuilds if stale)
cd ~/ai-helper && git pull
bash scripts/ai-helper-stop.sh
bash scripts/ai-helper-start.sh

# Logs
tail -f ~/ai-helper/.runtime/logs/hub.log
tail -f ~/ai-helper/.runtime/logs/agent.log
cat  ~/ai-helper/.runtime/state/status.json
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| `EADDRINUSE :13000` | Old hub still running: `bash scripts/ai-helper-stop.sh`, then start again. |
| Agent `ECONNREFUSED 127.0.0.1:13000` | Hub not up yet (first build takes minutes) — wait, then `curl localhost:13000/api/health`. |
| Agent `401` | Stale node token. Delete the config named by `AI_HELPER_AGENT_CONFIG` (default `/data/data/com.termux/files/home/ai-helper/.ai-helper-agent.json`), restart — it re-registers. |
| SWC / native binary error on build | You ran `pnpm` in host Termux. Builds only work inside `proot-distro login debian`. |
| `SSL_set_quic_tls_early_data_enabled` | Mixed Termux packages: `pkg upgrade && pkg install git curl openssl`, retry. |
| Hub dies when Termux closes | `termux-wake-lock` + Battery Unrestricted + keep Termux in Recents; don't swipe it away. |
| Tasks stay `queued` | `curl localhost:13000/api/nodes` — no online node advertises the required commands. |

## Fallback: micro-hub in host Termux (no proot)

If the full Next build ever blocks you, the dependency-free micro-hub
runs anywhere Node does, same `hub.json` format, on the default port
13002 so it won't collide with Next:

```bash
cd ~/ai-helper
node hub/server.mjs                      # 0.0.0.0:13002
# agent against it (separate session):
node agent/ai-helper-agent.mjs --hub http://127.0.0.1:13002 --name this-phone
```

See [`TERMUX.md`](TERMUX.md) for the micro-hub-first walkthrough and
the VPS path (`VPS.md`).
