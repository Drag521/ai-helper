# Goals & Priorities

> This file is read by the assistant on every session. Keep it short
> and current. One goal per line, most important first. When a goal is
> done, strike it through but keep it for reference.

## Active goals

1. **VPS as always-on hub** — waiting on AlaVPS email; deploy micro-hub
   via `public/scripts/vps-deploy.sh` (VPS.md). Tailscale preferred over
   public HTTPS.
2. **Bluesky ad-posting loop** — needs clarification from user: which
   product/guide, credentials, cadence, and what "the product" is.
   (Kit v0.1.0 + Gumroad Pocket Server Kit already shipped; this loop
   posts about it.)
3. **Local AI assistant** — model + persona + memory + skills. This
   directory is the start; see `assistant/README.md` for the train
   loop. Target: assistant that can answer "what should I do today"
   with real context from the project.
4. **Self-monitoring watchdog** — restart dead processes at boot;
   `scripts/ai-helper-watchdog.sh` (buggy, recovered from history)
   needs the 4 listed bugs fixed before use.
5. **Caller-ID contact DB** — on-device 50-entry DB, 0600 perms,
   normalize + search. Needs the agent caller-ID functions wired up
   and tested.
6. **Watchtower alerts** — next feature on the hub; the beta request
   endpoint is live, alerts delivery is the gap.

## Done (keep for reference)

- ~~Chameleon hub+node MVP + Termux micro-hub~~ (2026-12-11, `hub/server.mjs`)
- ~~Gumroad Pocket Server Kit v0.1.0 + API publisher~~ (shipped)
- ~~Watchtower beta request flow~~ (public endpoint + forms, rate-limited)
- ~~Smart Bluesky poster (dedupe + varied digests)~~
- ~~Caller_lookup intent: blocklist + contacts + area classification~~
- ~~Intent tasks lite: battery_status, storage_report, announce~~
- ~~LAN watchdog lite: lan_scan + wifi_status~~
- ~~Kit v0.2: dashboard, intents, poster, beta watches~~

## Open questions for the user

- What is the exact Bluesky posting content? (ad copy vs. digest vs.
  launch announcement)
- VPS region + distro preference when the email arrives? (default:
  closest region, Debian 12)
- Model choice: phone-first (≤3B quantized) or VPS-first (≤7B)?
  This drives where the local AI lives.
