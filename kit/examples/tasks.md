# Task cookbook

All examples assume the hub is at `http://127.0.0.1:13002` (change to your
hub's Tailscale/LAN address when nodes are on other devices). Commands must
pass the node's local allowlist — everything below does.

## Intent tasks (goal-based — the agent translates locally)

Instead of a raw command, send an `intent`. The node resolves it to its own
local command, and honestly reports `unsupported` if it can't do it:

```bash
# Battery status (Android: termux-battery-info; needs Termux:API app)
curl -s -X POST localhost:13002/api/tasks -H 'Content-Type: application/json' \
  -d '{"intent":"battery_status"}'

# Storage report (df -h everywhere)
curl -s -X POST localhost:13002/api/tasks -H 'Content-Type: application/json' \
  -d '{"intent":"storage_report"}'

# Make the phone speak (needs Termux:API + termux-tts-speak)
curl -s -X POST localhost:13002/api/tasks -H 'Content-Type: application/json' \
  -d '{"intent":"announce","params":{"text":"Task complete"}}'
```

## LAN watchdog (your own network — no root needed)

The agent can scan its own subnet and remember which devices were there:

```bash
# Wi-Fi connection info (needs Termux:API app + termux-api package)
curl -s -X POST localhost:13002/api/tasks -H 'Content-Type: application/json' \
  -d '{"intent":"wifi_status"}'

# Scan the local subnet: first run saves a baseline, later runs flag NEW devices
curl -s -X POST localhost:13002/api/tasks -H 'Content-Type: application/json' \
  -d '{"intent":"lan_scan","timeout_seconds":120}'
```

Only ever scan networks you own or operate. The baseline lives in
`~/.ai-helper-lan-baseline.json` on the node — delete it to re-baseline.

## Caller ID lookup (ethical, on-device)

Look up a number against **your own** contacts and blocklist — nothing
leaves the phone. Needs the Termux:API app (`termux-contact-list`).

```bash
# 1. (optional) create your blocklist — one number/prefix per line
nano ~/.ai-helper-caller-blocklist.txt
# e.g. 1800555   (blocks every 800-555 number)

# 2. look up a number
curl -s -X POST localhost:13002/api/tasks -H 'Content-Type: application/json' \
  -d '{"intent":"caller_lookup","params":{"number":"+18005551212"}}'
```

Verdicts: `BLOCKED (your blocklist, …)`, `KNOWN CONTACT <name>`, or
`UNKNOWN — no match in contacts or blocklist`. Live incoming-call
announcement needs a small listener app (roadmap) — this lookup is the
brain it will query.

## Queue a task (any node that can run `sh`)

```bash
curl -s -X POST localhost:13002/api/tasks -H 'Content-Type: application/json' \
  -d '{"command":"echo hello from the hub","requires":["sh"]}'
```

## System info tasks

```bash
# Date + uptime
curl -s -X POST localhost:13002/api/tasks -H 'Content-Type: application/json' \
  -d '{"command":"date"}'

curl -s -X POST localhost:13002/api/tasks -H 'Content-Type: application/json' \
  -d '{"command":"uname -a"}'

# Storage
curl -s -X POST localhost:13002/api/tasks -H 'Content-Type: application/json' \
  -d '{"command":"df -h"}'

# Memory (Android/Linux)
curl -s -X POST localhost:13002/api/tasks -H 'Content-Type: application/json' \
  -d '{"command":"cat /proc/meminfo | head -5"}'
```

## Android phone tricks (needs the free Termux:API add-on app)

Install **Termux:API** from F-Droid alongside Termux, grant permissions, then:

```bash
# Battery report as a task result
curl -s -X POST localhost:13002/api/tasks -H 'Content-Type: application/json' \
  -d '{"command":"termux-battery-info","requires":["termux-battery-info"]}'

# Make the phone speak when a task completes (requirement: termux-tts-speak advertises)
curl -s -X POST localhost:13002/api/tasks -H 'Content-Type: application/json' \
  -d '{"command":"termux-tts-speak Task complete","requires":["termux-tts-speak"]}'
```

## Capability gating

`"requires":["adb"]` means: only give this to a node that advertised `adb`.
If no such node is online, the task stays `queued` — it never runs on the
wrong machine.

```bash
curl -s -X POST localhost:13002/api/tasks -H 'Content-Type: application/json' \
  -d '{"command":"adb devices","requires":["adb"]}'
```

## Target one specific node

First list nodes and copy an `id`:

```bash
curl -s localhost:13002/api/nodes
```

Then direct the task:

```bash
curl -s -X POST localhost:13002/api/tasks -H 'Content-Type: application/json' \
  -d '{"command":"date","node_id":"node_REPLACE_WITH_ID"}'
```

## Check results

```bash
curl -s localhost:13002/api/tasks        # newest first; look for status + result.stdout
```

## With an admin token set

If the hub was started with `AI_HELPER_HUB_TOKEN`, add the header to every
admin call (`POST /api/tasks`, `GET /api/nodes`, `GET /api/tasks`):

```bash
curl -s localhost:13002/api/tasks -H 'x-hub-token: YOUR_TOKEN'
```

Nodes never need the admin token — they use their own per-node token.
