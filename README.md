# AI Helper

**Personal on-device automation, terminal-style.** A local-first Next.js app
for running shell automation projects on your own machine — boot checks,
daily maintenance, a watchdog, and ADB/Shizuku device tasks on
ChromeOS/Linux. No database, no account, no cloud required.

## Quick start

Requires **Node.js ≥ 24** and **pnpm 10** (`corepack enable` ships with Node).

```bash
pnpm install
cp .env.example .env.local   # optional — everything works without keys
pnpm dev                      # http://localhost:13000
```

One-time runtime setup (creates `~/ai-helper/` with scripts, logs, config):

```bash
bash public/scripts/setup.sh
```

Chromebook one-liner (installs Node 24 + pnpm, clones, builds, sets up cron):

```bash
curl -fsSL https://raw.githubusercontent.com/Drag521/ai-helper/main/INSTALL.sh | bash
```

See [SETUP_GUIDE.md](SETUP_GUIDE.md) for the full Chromebook walkthrough.

## The app

| Page | What it is |
|---|---|
| `/` | Project dashboard — Boot Setup, Daily Maintenance, Watchdog Lite, Shizuku/ADB Runner |
| `/project/[id]` | Runs a project's plan: typewriter plan reveal → prechecks → allowlisted steps with retries |
| `/terminal` | Live terminal — runs real commands on this machine via `/api/terminal` |
| `/nodes` | Chameleon hub — registered devices, their capabilities, task queue + results |
| `/watchtower` | Website watches — up/down + content-change alerts to your webhook |
| `/logs` | Run history + chronic-failure alerts (stored in your browser) |
| `/config` | Destructive mode (A/B), timeouts, adaptive timeouts, diagnostics + self-repair |

| API | Purpose |
|---|---|
| `POST /api/run-step` | Runs one allowlisted shell step (safety-checked) |
| `POST /api/terminal` | Runs arbitrary commands you type (personal use) |
| `GET/POST /api/config` | Reads/writes `~/ai-helper/config.json` |
| `GET/POST/DELETE /api/logs` | Server-side run log at `~/ai-helper/logs/` |
| `GET /api/scripts`, `/api/diagnostics`, `/api/health` | Script listing, `~/ai-helper/` health + repair, health check |
| `POST /api/agent` | Optional Groq chat endpoint (needs `GROQ_API_KEY`) |
| `GET/POST /api/watchtower`, `/api/watchtower/:id`, `/:id/check` | Watchtower CRUD + manual check (admin; hub performs the HTTP checks) |
| `POST /api/watchtower/request` | Public beta watch requests (rate-limited, ≥300s intervals) — form on the Watchtower page |

### Safety modes

- **Mode B (safe, default)** — destructive commands (`rm -rf /`, `apt-get remove`, …) are blocked by `/api/run-step`.
- **Mode A (live)** — destructive commands are allowed. Flip it on the Config page only when you mean it.

Steps are also restricted to an allowlist of command prefixes in
`app/api/run-step/route.ts`.

## Chameleon mode — hub + roaming nodes

The same app can act as a **hub**: other devices run a tiny zero-dependency
agent that registers, advertises what it can do (OS, shell, available
commands), and executes tasks you queue from the **Nodes** page — on
whatever machine is capable. Full design: [ARCHITECTURE.md](ARCHITECTURE.md).

```bash
# On the hub machine (this app):
pnpm build && pnpm start        # http://localhost:13000

# On any device with Node.js >= 18 (Chromebook, Pi, server, Windows/WSL):
node agent/ai-helper-agent.mjs --capabilities   # see what it would advertise
node agent/ai-helper-agent.mjs --hub http://HUB:13000 --name my-device
```

**Watchtower:** add a watch on the Watchtower page (or `POST /api/watchtower`)
— the hub checks it on your interval and posts to your webhook only when it
goes down, recovers, or content changes. Works the same on the micro-hub.

**Only have a phone?** The dependency-free micro-hub (`hub/server.mjs`, same
API + data format) runs the hub in Termux on Android — see [TERMUX.md](TERMUX.md).
The packaged buyer edition (hub + agent + docs + examples) is assembled by
`kit/build-kit.sh` into `dist/ai-helper-phone-kit.tar.gz` — see [kit/LISTING.md](kit/LISTING.md).

## Commands

```bash
pnpm dev          # dev server on :13000
pnpm build        # production build (type errors fail the build)
pnpm start        # production server on :13000
pnpm lint         # ESLint
pnpm typecheck    # tsc --noEmit
pnpm test         # Playwright E2E (starts its own server)
```

## Docker

```bash
docker build -t ai-helper .
docker run -p 13000:13000 ai-helper
```

## Project structure

```
app/            pages + API routes (inline styles, terminal theme in globals.css)
components/     NavSidebar, StepResultLine, ToolPlanViewer
lib/
  projects.ts   the 4 automation projects + their tool plans
  runner.ts     client-side plan executor (retries/abort)
  store.ts      zustand store persisted to localStorage
  shell.ts      resolves an existing shell for server exec (/bin/bash, /system/bin/sh, /bin/sh)
public/scripts/ automation scripts installed to ~/ai-helper/scripts/ by setup.sh
systemd/        optional user service for auto-start at boot
tests/          Playwright smoke tests
```

Server-side state lives in `~/ai-helper/` (config, logs, scripts) — the app
creates it on first use. Nothing is stored in a database.
