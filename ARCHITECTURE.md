# AI Helper — Architecture (Chameleon Design)

> **For humans:** read Part 1. **For AI assistants / developers:** Part 2 is
> the full spec. Status: Phases 1–2 + Watchtower implemented (see roadmap).

---

# Part 1 — The idea, in plain English

## Today: one body, one home

AI Helper currently lives and works on a single machine. The web app, the
shell-command runner, its config files, and its run history are all on that
one device (your Chromebook, via `pnpm install && pnpm start`, or Docker).
Simple and private — but it can't work anywhere else, and nothing else can
borrow its hands.

## The chameleon: a brain in the cloud, hands anywhere

Split the app into two halves that talk over the internet:

- **The hub (brain)** — the web UI you already know, plus a small task
  queue. It lives wherever you put it: a spare laptop, a Raspberry Pi, a
  free-tier server, a $0 VPS you already own. It never runs shell commands
  itself.
- **Nodes (hands)** — tiny worker programs on each of your devices
  (Chromebook, Pi, server, Windows/WSL box…). A node wakes up, looks around
  ("what OS am I? is `adb` installed? is there a `systemctl`? what shell do
  I have?"), tells the hub what it's capable of, then keeps asking:
  *"anything for me to do?"* When a task arrives that matches its abilities,
  it runs it locally and reports back the result.

So a task like "check the disk and run the watchdog" can be created once in
the cloud UI and executed by whichever of your machines is awake and able.
No open ports, no public IP needed on the node — the node always initiates
the connection (polling), so it works behind home NAT.

## Words we use

| Word | Meaning |
|---|---|
| Hub | The Next.js app + API + task queue (this repo, running anywhere) |
| Node | One device running `agent/ai-helper-agent.mjs` |
| Capability | Something a node reports about itself: OS, CPU arch, shell, and which commands exist (`adb`, `systemctl`, `docker`, …) |
| Task | One shell command with a timeout, optional required capabilities, and an optional target node |
| Intent | (Later phase) a *goal* like "check disk" that each node translates into its own local command, instead of one fixed Linux string |

## The free rules (non-negotiable)

1. **No paid services required.** The hub runs on hardware you already own
   or a free tier; transport is plain HTTPS polling; the agent is a single
   Node-stdlib script — zero `npm install`, zero dependencies, ever.
2. **No new runtime dependencies in this repo** for hub/node features.
3. **Works offline/locally first.** Hub on `localhost:13000` with a node on
   the same machine is the default dev setup (and how CI tests it).
4. **Your data stays in files you can read** (`~/ai-helper/*.json`) until a
   real database is justified by actually outgrowing them.

## Security — the honest part

A reachable hub + shell-executing nodes is powerful. The design therefore
treats these as load-bearing, not optional:

- **Every node has its own secret token** (shown once at registration,
  stored only as a SHA-256 hash on the hub, in a `0600` config file on the
  node). Losing one node ≠ losing the network of them.
- **Hub admin actions** (create tasks, list nodes) can require an admin
  token (`AI_HELPER_HUB_TOKEN` env). Unset = trusted-local mode for dev.
- **Nodes enforce the safety rules locally**: command allowlist +
  destructive-command blocking in Mode B. A node owner can require Mode B
  no matter what the hub asks for — the hub cannot escalate a node.
- **Run the hub on a private network** (LAN, Tailscale, or behind your own
  HTTPS reverse proxy) unless you enjoy the consequences. This is a
  personal automation tool, not a hardened multi-tenant service.

---

# Part 2 — Technical spec

## Diagram

```mermaid
flowchart LR
  UI[Browser UI / app/nodes] -->|admin token optional| HUB[Hub: Next.js app + API]
  HUB --> STORE[(~/ai-helper/hub.json<br/>nodes + tasks)]
  CHROME[Node: Chromebook] -->|poll + heartbeat| HUB
  PI[Node: Raspberry Pi] -->|poll + heartbeat| HUB
  WIN[Node: Windows/WSL] -->|poll + heartbeat| HUB
  CHROME --> LOCAL[local shell commands]
  PI --> LOCAL
  WIN --> LOCAL
```

## Components

| Component | File(s) | Notes |
|---|---|---|
| Hub store | `lib/hub-store.ts` | JSON persistence at `~/ai-helper/hub.json`, in-process write lock, token hashing |
| Hub APIs | `app/api/nodes/**`, `app/api/tasks/route.ts` | See contract below |
| Micro-hub (standalone) | `hub/server.mjs` | Same contract + `hub.json` format, stdlib-only — runs anywhere Node does, incl. Android/Termux where Next can't. See [TERMUX.md](TERMUX.md) |
| Roaming agent | `agent/ai-helper-agent.mjs` | Zero-dep ESM, Node ≥ 18. `node agent/ai-helper-agent.mjs --help` |
| Nodes UI | `app/nodes/page.tsx` | Lists nodes/capabilities, creates tasks, shows results |
| Watchtower store/checker | `lib/watch-store.ts`, `lib/watch-checker.ts` | Watches in `~/ai-helper/watchtower.json`; hub-side HTTP checks + scheduler (mirrored in `hub/server.mjs`) |
| Watchtower UI | `app/watchtower/page.tsx` | Create/pause/delete watches, check now, see status + events |
| Local (single-machine) mode | everything else | Unchanged: `/api/run-step`, `/api/terminal`, projects, store |

## Data model (`~/ai-helper/hub.json`)

```ts
interface NodeRecord {
  id: string            // 'node_…' (crypto.randomUUID)
  name: string
  tokenHash: string     // sha256 hex of the bearer token; token shown ONCE
  createdAt: string     // ISO
  lastSeenAt: string | null
  capabilities: NodeCapabilities | null
}

interface NodeCapabilities {
  platform: string      // process.platform: 'linux' | 'darwin' | 'win32' | …
  arch: string          // 'arm64' | 'x64' …
  osRelease: string
  hostname: string
  nodeVersion: string
  shell: string | null  // resolved shell path/name
  commands: string[]    // subset of DETECTED_COMMANDS found on PATH
}

interface TaskRecord {
  id: string
  command: string
  timeout_seconds: number
  step_id?: string
  project_id?: string
  requires: string[]    // required commands, e.g. ['adb']
  node_id: string | null  // null = any capable node; set = directed
  status: 'queued' | 'running' | 'success' | 'fail'
  createdAt: string
  assignedNodeId?: string | null
  assignedAt?: string | null
  finishedAt?: string | null
  result?: { exit_code: number; stdout: string; stderr: string; duration_ms: number }
}
```

Stdout/stderr are truncated to 20,000 chars at rest. Node online/offline is
**derived** (`lastSeenAt` within 60 s = online) — never stored.

### Watchtower (`~/ai-helper/watchtower.json`)

A watch is `{id, name, url, kind: 'status'|'change', intervalSeconds,
enabled, alertUrl, nextCheckAt, lastCheckedAt, lastStatusCode, lastHash,
lastState: 'unknown'|'up'|'down', lastChangeAt, lastError, lastDurationMs,
consecutiveFailures, events[]}` (events capped at 20, newest first).

## API contract

Auth: nodes send `Authorization: Bearer <nodeToken>`.
Admin endpoints accept `Authorization: Bearer <admin>` or `x-hub-token: <admin>`
matching env `AI_HELPER_HUB_TOKEN`; if the env var is unset, admin endpoints
allow requests (local/trusted mode) — set it before exposing the hub.

| Endpoint | Auth | Purpose |
|---|---|---|
| `POST /api/nodes` | none (register) | Body `{name?}` → `{node:{id,name}, token}` (token shown once) |
| `GET /api/nodes` | admin | List nodes with derived `online` flag, capabilities |
| `POST /api/nodes/heartbeat` | node | Body `{capabilities?}` refreshes lastSeen (+ caps) |
| `GET /api/nodes/tasks` | node | Poll: atomically claims next matching queued task → `{task}` or `{task:null}` |
| `POST /api/nodes/tasks/result` | node | Body `{id, status, exit_code, stdout, stderr, duration_ms}`; only the assigned node |
| `GET /api/tasks` | admin | List tasks (newest first, capped) |
| `POST /api/tasks` | admin | Body `{command, timeout_seconds?, requires?, node_id?, step_id?, project_id?}` → created task |
| `GET/POST /api/watchtower` | admin | List / create watches (`{name, url, kind?, interval_seconds?, alert_url?, enabled?}`) |
| `GET/PATCH/DELETE /api/watchtower/:id` | admin | Read / update / delete one watch |
| `POST /api/watchtower/:id/check` | admin | Run one check now → updated watch |
| `POST /api/watchtower/request` | **public beta** | Request a beta watch `{url, kind?, interval_seconds?, contact?}` — rate-limited (5/IP/hour), capped at 100 beta watches, interval clamped ≥300s, name prefixed `[beta] `, webhook contact used as `alertUrl`, other contacts stored on the record |

Task assignment rule (poll): oldest `queued` task where
`node_id === null || node_id === me`, **and** every entry of `requires`
is present in the node's advertised `commands` (tasks with no `requires`
match any node, including unknown-capability ones). Directed tasks
(`node_id` set) still respect `requires` unless empty.

Watchtower semantics: the **hub itself** fetches each enabled watch on its
interval (15 s scheduler tick; long-lived Node server or micro-hub —
serverless timers do not persist). A check is healthy on HTTP 200–399.
For `kind:'change'` the hub hashes normalized text (scripts/styles/tags
stripped, whitespace collapsed, lowercased; first 1 MB). Alerts fire only
on **transitions** — `down`, `recovered`, `changed` — never per-tick spam;
the first check records a `baselined` event silently. Alert delivery is a
JSON POST to the watch's `alert_url` (`{source, event, message, content,
watch:{id,name,url,kind}, statusCode, checkedAt, durationMs}` — the
`content` field makes plain Discord webhooks work as-is). Admin-only:
the hub fetches admin-supplied URLs, so never hand admin access to
untrusted users.

## Agent spec (`agent/ai-helper-agent.mjs`)

- **Flags:** `--hub <url>` `--name <n>` `--register` `--capabilities`
  (print JSON, exit) `--check` (one heartbeat, print result, exit —
  deliberately does **not** poll, since polling claims a task)
  `--help`. Config file `~/.ai-helper-agent.json` (mode `0600`) stores
  `{hubUrl, nodeId, nodeToken, name}`; `--register` (or a missing token)
  registers, saves, and starts the loop.
- **Ports/env overrides:** `AI_HELPER_HUB_URL`, `AI_HELPER_NODE_TOKEN`,
  `AI_HELPER_NODE_NAME`, `AI_HELPER_AGENT_CONFIG`.
- **Capability detection:** platform/arch/OS/hostname/Node version +
  probe `DETECTED_COMMANDS` (`bash`, `sh`, `adb`, `systemctl`,
  `journalctl`, `apt-get`, `apt`, `brew`, `docker`, `git`, `node`,
  `pnpm`, `npm`, `curl`, `wget`, `python3`) by executing
  `<cmd> --version` (Windows:
  `where`). Shell resolution mirrors `lib/shell.ts` (+ `cmd`/`powershell`
  on win32).
- **Loop:** heartbeat every 15 s; poll every 2 s when idle; tasks run
  **sequentially** (one at a time — predictable on small hardware);
  exponential backoff 5 s → 30 s on network errors; clean SIGINT/SIGTERM.
- **Local safety (cannot be overridden by hub):** same allowlist philosophy
  as `/api/run-step`; destructive prefixes blocked unless the *node's own*
  env `AI_HELPER_MODE=A` (default `B`). Blocked task reports
  `{status:'fail', exit_code:403}` with the reason on stderr.

## Roadmap

- [x] **Phase 0** — Single-machine app works anywhere Node 24 runs
  (portable shell, Docker, CI green). ← current `main` before this change
- [x] **Phase 1** — Hub identity: node registration, hashed tokens,
  heartbeats, capability advertisement. *(this change)*
- [x] **Phase 2** — Task queue: admin creates tasks, capable nodes claim +
  execute + report; Nodes UI.
- [x] **Phase 2.5** — Watchtower: hub-side scheduled status/content checks
  with transition-only webhook alerts; Next + micro-hub; Watchtower UI.
- [x] **Phase 3 lite** — Intent tasks: `{intent, params}` on tasks; the agent
  resolves locally (`battery_status`, `storage_report`, `announce{text}`,
  `wifi_status`, `lan_scan`) and reports `unsupported` (exit 501) when the
  underlying command is missing. `lan_scan` ping-sweeps the node's own /24,
  diffs against a local baseline (`~/.ai-helper-lan-baseline.json`), and
  flags new devices — own-network use only, no root required.
- [ ] **Phase 3** — Intents: replace raw command strings with capability-
  tagged operations (`check_disk`, `adb_devices`, …) mapped per-platform in
  the agent (`lib/projects.ts` plans become intent lists). Node picks the
  fastest capable executor; unsupported intents report `unsupported`.
- [ ] **Phase 4** — Cloud hardening (only when actually deploying):
  HTTPS reverse proxy/Tailscale, forced admin token, SQLite storage
  (Node ≥ 22.5 `node:sqlite`) replacing `hub.json`, task expiry/retry,
  web-push/noise-free notifications. Still zero paid services required.

## Decision log

- **Polling over WebSockets:** works through NAT/proxies, survives server
  restarts, zero dependencies, trivially debuggable with `curl`. Revisit
  only if sub-second dispatch ever matters (it doesn't for cron-scale jobs).
- **JSON file over a database (yet):** personal scale is tens of nodes and
  hundreds of tasks; a readable file beats an opaque DB for this user.
  The store interface (`lib/hub-store.ts` functions) is the seam where
  SQLite drops in later without touching routes or the agent.
- **Agent as one `.mjs` file:** copy it anywhere Node exists — `scp` to a
  Pi, no build step, no registry, no lock-in. If it ever needs more, it can
  grow a `package.json` then.
- **Tokens hashed at rest (SHA-256):** hub compromise doesn't leak usable
  node credentials; tokens are high-entropy random, so fast hashing is fine.

## AI assistant quick-start

```bash
# See what this machine (as a node) would advertise:
node agent/ai-helper-agent.mjs --capabilities
# Register + join the hub on localhost:13000, then leave it running:
node agent/ai-helper-agent.mjs --hub http://localhost:13000 --name "$(hostname)"
# One-shot health check against the hub:
node agent/ai-helper-agent.mjs --check
```
