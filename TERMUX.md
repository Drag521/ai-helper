# Run the chameleon hub on Android (Termux)

**Why a separate mini-hub?** The full Next.js app can't build/run its native
compiler (SWC) on Android — upstream ships no Android/arm64 binary. But the
hub *core* is just a few HTTP endpoints + a JSON file, so
[`hub/server.mjs`](hub/server.mjs) implements the exact same API and
`~/ai-helper/hub.json` format in one dependency-free Node file. Nodes and
tasks are interchangeable between the micro-hub and the Next hub.

This gets you a real, always-on hub with nothing but the phone in your hand.
Tested live on Android 16 / arm64.

## 1. Install Termux properly

Get Termux from **F-Droid** (or the GitHub releases) — the Play Store build is
years stale. Then in Termux:

```bash
pkg update && pkg install nodejs git curl
```

## 2. Run the micro-hub

```bash
git clone https://github.com/Drag521/ai-helper.git
cd ai-helper
node hub/server.mjs                    # listens on 0.0.0.0:13000
# or: PORT=8080 node hub/server.mjs
```

Data lives in `~/ai-helper/hub.json` (Termux `$HOME/ai-helper/hub.json`) —
same format as the Next hub, so you can swap hubs later without losing nodes.

## 3. Run the agent on this same phone (proof loop)

Open a second Termux session (swipe from left edge → New session):

```bash
cd ai-helper
node agent/ai-helper-agent.mjs --capabilities     # see what this phone advertises
node agent/ai-helper-agent.mjs --hub http://127.0.0.1:13000 --name this-phone
```

Leave it running. In the first session, queue a task and watch it complete:

```bash
curl -s -X POST localhost:13000/api/tasks -H 'Content-Type: application/json' \
  -d '{"command":"echo hello from the hub","requires":["sh"]}'
curl -s localhost:13000/api/tasks        # status flips queued -> success
curl -s localhost:13000/api/nodes        # your phone, online, capabilities listed
```

## 4. Keep it alive like a server

Android loves killing background apps — three settings fix that:

```bash
termux-wake-lock                        # in Termux, keeps CPU awake while running
```

1. Termux app → **Battery optimization: Unrestricted** (Android Settings → Apps → Termux → Battery).
2. Keep the phone plugged in (or on a charger schedule).
3. Optional auto-start on boot: install the **Termux:Boot** add-on, then
   `mkdir -p ~/.termux/boot` and put a script there:

```bash
#!/data/data/com.termux/files/usr/bin/bash
termux-wake-lock
bash /data/data/com.termux/files/home/ai-helper/scripts/ai-helper-start.sh
```

`scripts/ai-helper-start.sh` (host Termux) enters proot-Debian and runs
`scripts/ai-helper-start-inner.sh`, which launches the full Next hub on
:13000, the agent, the Bluesky poster loop (if `~/.bluesky.env` is set),
and the watchdog inside proot. `hub/start-all.sh` is kept as a
back-compat alias that delegates to the inner starter. The micro-hub
(`hub/server.mjs`, port 13002) remains a lightweight fallback you can run
directly in Termux host.

> **Full Next stack via proot?** Follow the step-by-step copy-paste
> guide: [`TERMUX-PROOT.md`](TERMUX-PROOT.md) (proot install, Node 24 +
> pnpm inside Debian, first build, credentials, boot auto-start, ops).

## 5. Reach it from other devices later (Tailscale)

Install the **Tailscale** Android app (free Personal plan, unlimited user
devices), sign in (GitHub login works). The micro-hub already binds
`0.0.0.0`, so other devices on your tailnet can reach it at
`http://<phone-name>:13000` or its `100.x` address — then point future
nodes' agents at that URL.

> ⚠️ **Set an admin token before the hub is reachable by anything else:**
>
> ```bash
> AI_HELPER_HUB_TOKEN='a-long-random-secret' node hub/server.mjs
> ```
>
> Without it, anyone who can reach the port can queue tasks (which nodes
> would execute). Nodes still authenticate with their own tokens either way.
> Admin calls then need the header `-H "x-hub-token: a-long-random-secret"`.

## 6. Or: put the hub on a VPS instead (always-on)

If you want a hub that never dies with the phone's battery/data, run it on a
free VPS (e.g. the AlaVPS free tier) and make this phone just a *node*. The
micro-hub runs under systemd there with **no build step**. Full guide:
[`VPS.md`](VPS.md). In one line, on the phone:

```bash
node agent/ai-helper-agent.mjs --hub http://<vps-tailscale-ip>:13000 --name this-phone --register
```

## Troubleshooting

- **Port already in use** — another hub is running; find it with
  `pgrep -f server.mjs` or just pick `PORT=13001`.
- **Hub dies when Termux closes** — wake-lock (above) + battery unrestricted;
  also keep Termux in Recents, don't swipe it away.
- **Agent says 401** — its saved token doesn't match (hub data was reset).
  Delete `~/.ai-helper-agent.json` and re-run with `--register`.
- **Tasks stay queued** — no online node advertises the `requires` commands.
  Check `curl localhost:13000/api/nodes` for the commands list, or queue
  without `requires`.
