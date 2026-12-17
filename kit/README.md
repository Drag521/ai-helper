# Pocket Server Kit — Android Phone Automation Hub

Turn a spare (or everyday) Android phone into a tiny always-on automation
server. No root, no paid services, no cloud account required.

## What's inside

- `hub/server.mjs` + `hub/pages/` — the hub: registers devices ("nodes"), tracks what each
  can do, queues tasks, collects results, and serves a terminal-style
  dashboard (Terminal / Nodes / Watchtower / Config / Logs) in any mobile
  browser. Dependency-free Node only.
- `agent/ai-helper-agent.mjs` — the roaming node agent: runs on a device,
  advertises its OS/shell/commands, executes queued tasks locally under a
  safety allowlist, reports results. Also one dependency-free Node file.
- `agent/bluesky-digest.mjs` — optional poster that publishes live hub
  status digests to Bluesky (smart: varies wording, skips unchanged posts).
- `docs/TERMUX.md` — complete Termux-on-Android setup: install, first run,
  keep-alive settings, auto-start on boot, Tailscale private access,
  troubleshooting.
- `docs/ARCHITECTURE.md` — how the whole chameleon design works (plain
  English first, technical spec after).
- `examples/tasks.md` — copy-paste task cookbook (system info, storage,
  battery, spoken notifications, intent tasks, directed tasks…).

## Requirements

- Any modern Android phone (tested on Android 16 / arm64)
- The free **Termux** app (from F-Droid — not the outdated Play Store build)
- ~10 minutes, and a charger (this is a server now 😄)
- Internet only for the initial download; the hub + agent then work offline

Node.js comes from Termux (`pkg install nodejs git curl`) — no other
installs, no npm dependencies, nothing to compile.

## 5-minute start

```bash
# Terminal 1 — the hub
node hub/server.mjs

# Terminal 2 — this phone as its own first node
node agent/ai-helper-agent.mjs --hub http://127.0.0.1:13002 --name this-phone
```

Then open the dashboard in any phone browser (`http://127.0.0.1:13002/`),
or queue work from anywhere:

```bash
curl -s -X POST localhost:13002/api/tasks -H 'Content-Type: application/json' \
  -d '{"command":"echo hello from the hub","requires":["sh"]}'
curl -s localhost:13002/api/tasks    # status flips queued -> success
```

Full walkthrough (keep-alive, battery settings, boot auto-start, Tailscale):
see `docs/TERMUX.md`.

## Safety model (short version)

- Each node gets its own token at registration (stored hashed on the hub).
- Nodes enforce an allowlist locally; destructive commands are blocked by
  default (safe "Mode B") and the hub cannot override a node's mode.
- Set `AI_HELPER_HUB_TOKEN` on the hub before making it reachable from any
  other device/network. Details in `docs/ARCHITECTURE.md`.

## License & support

MIT licensed (see `LICENSE`) — use it, modify it, ship it. Support is
best-effort via the seller; updates are published to buyers as new versions.

Not included: the phone, Termux itself (free from F-Droid), or any cloud
service. This kit makes no income guarantees — it's the toolbox, you're
the builder. 💚
