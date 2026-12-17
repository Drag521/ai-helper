# AI Helper on a VPS — the always-on hub

> **TL;DR:** put the **hub** (the "brain") on a free VPS so it runs 24/7,
> and run the **agent** (a "node") on your phone pointed at the VPS. You get
> an always-on dashboard + task queue + **watchtower** that no longer depends
> on your phone's battery, data plan, or staying awake. This is the Chameleon
> design's *"free-tier server / $0 VPS you own"* hub location (see
> [`ARCHITECTURE.md`](ARCHITECTURE.md)).

## Why a VPS

Right now the hub lives on the phone (Termux/proot). That's great, but it
dies when the phone does: battery, screen-off, data limits, reboots. A VPS is
just a tiny always-on Linux box. The micro-hub ([`hub/server.mjs`](hub/server.mjs))
is the perfect fit: **zero `npm install`, zero build, zero node_modules** —
it's one stdlib-only Node file that serves the same API + dashboard pages +
watchtower as the full Next hub, but runs on a 512 MB machine.

Split of roles:

| Piece | Where | What it does |
|---|---|---|
| **Hub (brain)** | VPS | Dashboard, task queue, watchtower, node registry. Runs forever. |
| **Node (hands)** | Phone | `agent/ai-helper-agent.mjs` polls the hub and runs tasks locally. |

The node always *initiates* (polls), so no open inbound ports on the phone,
and it works behind any NAT.

## The provider: AlaVPS (free tier)

[AlaVPS](https://alavps.com) is a free KVM VPS provider — no credit card.

- **Free tier specs:** 2 vCPU (dedicated KVM), **8 GB** DDR5 ECC, **128 GB**
  NVMe (RAID-protected), 1 dedicated IPv4 + IPv6, full **root** SSH.
- **Signup:** email only at [manage.alavps.com](https://manage.alavps.com) —
  verify, pick a **region** and a **Linux distro**, done in ~2–5 min.
- **Choose `Debian 12`** (or Ubuntu 22.04; Debian 13/trixie also works — the
  deploy script installs Node 22 via NodeSource). The deploy script targets
  Debian/Ubuntu.
- **Interserver.net** (your current server): any Debian/Ubuntu plan works.
  SSH in as root, clone, run `public/scripts/vps-deploy.sh`.
- **Fair use:** free tier is "zero cost forever" under a fair-use policy
  (no crypto mining / spam / DDoS). A single hub well under 1 Gbps is fine,
  but **free VPSes can be reclaimed** — keep `hub.json` small and back it up
  (it's one file; see *Backups* below).

## Deploy (once the server is up)

Everything below assumes you're SSHed into the VPS as root. One command does
the heavy lifting:

```bash
# 1. log in with the IP + root password from the email
ssh root@<vps-ip>

# 2. clone + deploy (installs Node, writes /etc/ai-helper/hub.env with a fresh
#    admin token, installs + starts the systemd service, locks ufw to SSH-only)
git clone https://github.com/Drag521/ai-helper.git /opt/ai-helper
sudo bash /opt/ai-helper/public/scripts/vps-deploy.sh
```

The script prints the **admin token** and the **next steps** at the end.
Keep that token — admin/dashboard calls need it.

<details>
<summary>What the deploy script does (so you can verify it)</summary>

- Installs **Node.js 20 LTS** (NodeSource) if missing.
- Creates `/var/lib/ai-helper/` (data: `hub.json`, `watchtower.json`).
- Writes `/etc/ai-helper/hub.env` (chmod 600): `PORT=13000`, the data file
  paths, and a freshly generated **`AI_HELPER_HUB_TOKEN`** (32-byte hex).
  Re-runs **reuse** the existing token instead of regenerating.
- Renders [`systemd/ai-helper-hub.service`](systemd/ai-helper-hub.service) to
  `/etc/systemd/system/` with your repo path, then `enable` + `start` it.
- `ufw`: allows **SSH only** by default (the hub is reached via Tailscale or
  an SSH tunnel, **not** the open internet).
- Verifies `GET /health` and that the admin token works on `GET /api/nodes`.
</details>

### Options for the deploy script

| Flag | Effect |
|---|---|
| `TAILSCALE=1` | Also install + start **Tailscale** on the VPS (recommended). |
| `PUBLIC=1` | Also `ufw allow` the hub port to the world (only with HTTPS in front; see below). |
| `PORT=8080` | Change the listen port (default `13000`). |
| `AI_HELPER_DIR=/srv/ai-helper` | Deploy from a different checkout location. |

Example with Tailscale:

```bash
sudo TAILSCALE=1 bash /opt/ai-helper/public/scripts/vps-deploy.sh
```

## Secure access: Tailscale (recommended)

The hub runs tasks your nodes execute — treat it like a private service, not
a public website. **Tailscale** (free personal plan) puts the VPS and your
phone on a private tailnet; no port is ever exposed to the internet.

```bash
# on the VPS (after TAILSCALE=1 install, or manually)
curl -fsSL https://tailscale.com/install.sh | sh && tailscale up
#   -> a login URL opens; sign in with your free Tailscale account
tailscale ip -4          # e.g. 100.42.7.19  <- your VPS's tailnet IP
```

On the phone, install the **Tailscale** app, sign in with the same account —
the phone and VPS now reach each other at `100.x` addresses even on Wi-Fi /
mobile data.

> Prefer no extra service? Skip Tailscale and reach the dashboard through an
> **SSH tunnel** instead: `ssh -L 13000:127.0.0.1:13000 root@<vps-ip>` then
> open `http://127.0.0.1:13000/` from the phone.

## Point the phone at the VPS hub

On the phone (Termux), the agent just gets a new `--hub` URL. Re-registering
the node against the VPS is one line:

```bash
cd ~/ai-helper
rm -f ~/.ai-helper-agent.json          # forget the old (phone-local) hub
node agent/ai-helper-agent.mjs --hub http://<tailscale-ip>:13000 --name this-phone --register
# keep it running (Termux:Boot / start-all.sh will do this for you)
```

`<tailscale-ip>` is the `100.x` address from `tailscale ip -4` on the VPS.
If the VPS has a public IP and you chose the PUBLIC/HTTPS path, use that host
instead (see below). The node token is returned by `--register`; save it —
it authenticates the phone against the VPS hub.

## Dashboard from the phone

- **Tailscale:** open `http://<tailscale-ip>:13000/` in the phone's browser.
  The admin token (from `/etc/ai-helper/hub.env` on the VPS) is what the
  dashboard's admin actions use.
- **SSH tunnel:** `ssh -L 13000:127.0.0.1:13000 root@<vps-ip>`, then
  `http://127.0.0.1:13000/`.

## Public HTTPS (optional, no Tailscale)

If you want the dashboard reachable at a normal URL without Tailscale, put a
reverse proxy in front and **do not** open port 13000 publicly:

```bash
# Caddy (auto Let's Encrypt) example — requires a domain pointing at the VPS
sudo apt-get install -y caddy
sudo tee /etc/caddy/Caddyfile >/dev/null <<'EOF'
hub.example.com {
  reverse_proxy 127.0.0.1:13000
}
EOF
```

Still set `AI_HELPER_HUB_TOKEN` (the script already does), keep `ufw` to
SSH+80/443 only, and prefer Tailscale for anything that runs tasks.

## Ops

```bash
systemctl status ai-helper-hub.service          # is it up?
journalctl -u ai-helper-hub.service -f          # live logs
sudo systemctl restart ai-helper-hub.service    # after a git pull
sudo bash /opt/ai-helper/public/scripts/vps-deploy.sh   # safe to re-run (idempotent)
```

## Backups

All hub state is two tiny files on the VPS:

```
/var/lib/ai-helper/hub.json         # nodes + tasks
/var/lib/ai-helper/watchtower.json  # watchtower watches
```

Because free VPSes can be reclaimed, back these up regularly (they're the
only thing worth saving — the code is just a `git clone` away):

```bash
tar czf /root/ai-helper-backup.tar.gz /var/lib/ai-helper
scp root@<vps-ip>:/root/ai-helper-backup.tar.gz .   # keep a copy on your PC
```

## The VPS as a 24/7 node (bonus)

Since the VPS is always awake, it can **also** run an agent as a node — useful
for loops that shouldn't die when the phone does (watchtower checks, the
Bluesky poster). On the VPS:

```bash
cd /opt/ai-helper
nohup node agent/ai-helper-agent.mjs --hub http://127.0.0.1:13000 --name vps >/dev/null 2>&1 &
```

Now both the phone *and* the VPS are nodes under the same hub, each with
whatever capabilities that machine advertises (`node agent/... --capabilities`).
