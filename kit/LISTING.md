# Gumroad listing — copy/paste pack (seller-only, not shipped to buyers)

## Product essentials
- Price: **$12 launch** (anchor at $19 later once reviews exist)
- Name: `Pocket Server Kit — Turn an Android Phone into a 24/7 Automation Hub`
- Tags: `termux, android, self-hosted, home-lab, automation, raspberry-pi-alternative, no-root`

## Short description (Gumroad summary field)

Turn that spare Android phone in a drawer into a tiny always-on automation
server. No root, no cloud bill, no subscription — a hub + roaming agent
that run real tasks on your devices, in about 10 minutes of setup.

## Long description (paste into "Description")

**Your old phone is a computer. Give it a job.**

Most of us have a retired Android phone sitting in a drawer. This kit turns
it into a pocket server: a little "chameleon hub" that coordinates tasks
across your devices — checking systems, watching batteries, running
scripts, speaking up when work is done — all for $0/month.

**What's inside:**

- **Micro-hub** (`hub/server.mjs`) — registers your devices, tracks what each
  one can do, queues tasks, and collects results. One file, zero dependencies.
- **Roaming agent** (`agent/ai-helper-agent.mjs`) — runs on any device with
  Node.js, advertises its capabilities (OS, shell, available commands), and
  executes tasks locally under a safety allowlist.
- **Complete Termux runbook** — install, first run, keep-alive/battery
  settings, auto-start on boot, private Tailscale access, troubleshooting.
- **Architecture guide** — the whole design in plain English + technical spec.
- **Task cookbook** — copy-paste examples (system info, storage, battery
  reports, spoken notifications, capability-gated and device-targeted tasks).

**Built for real life:**

- No root. No paid services. No account required for the kit itself.
- Works offline at home; reach it from anywhere privately with Tailscale (free).
- Safety-first: per-device tokens (hashed at rest), local command allowlists,
  destructive commands blocked by default on every node.
- Same data format as the full web-app hub — start here, grow later.

**You need:** any modern Android phone, the free Termux app (F-Droid),
and a charger. That's it.

**Honest expectations:** this is a toolbox + guided setup, not a money
machine or a managed service. What you build with it is up to you. 💚

## Cover image spec (make in Canva, free tier is fine)

- Size: 1200 × 630 px
- Background: near-black `#0A0A0A`
- Big mono/green text: `[<>] POCKET SERVER`
- Subtext: `Turn an old Android phone into a 24/7 automation hub — no root, $0/month`
- Optional small line: `hub + roaming agent + full Termux runbook`

## FAQ (fill Gumroad's FAQ fields)

**Does it need root?**
No. Everything runs in Termux with normal app permissions.

**Does it need internet/cloud?**
Only to download Termux/Node once. The hub and agent then work fully
offline on your home network. Tailscale (free) is optional for access
from anywhere.

**Will it drain my battery / does the phone stay on?**
It's designed for plugged-in duty with wake-lock + battery-exempt settings
(covered in the runbook). Runtime load is tiny — it's a task queue, not a
crypto miner (please don't mine on a phone; we put that in the docs too).

**Does the full web UI come with it?**
This kit is the standalone hub + agent + docs. The same API is shared with
the author's full web app; the kit's hub stands alone via its HTTP API and
the included cookbook.

**Refunds/support?**
Digital download delivered instantly. MIT licensed — yours to use and
modify. Support is best-effort by email/message via Gumroad.

## Launch checklist (seller)

1. Gumroad account created; payout method set up (bank/PayPal per Gumroad's
   country rules) — only the seller can do this step.
2. Product → Digital → upload `dist/ai-helper-phone-kit.tar.gz`
   (download it from the GitHub Release named for this version).
3. Paste name/price/short+long description/tags/FAQ from above.
4. Cover image from the spec above; preview the product page on mobile.
5. Publish. Then demo it where phone hackers live: a 30-second screen
   recording of a task flipping queued → success on the phone itself
   beats any ad copy. Post it, pin the Gumroad link, answer questions.
6. Rebuild the tarball (`bash kit/build-kit.sh`) for every new version and
   upload it as a new file version on Gumroad; bump `kit/VERSION`.
