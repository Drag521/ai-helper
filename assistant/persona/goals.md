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
- Is the caller-ID evolving-DB work (remote `recordCall`/`contactsDB`/
  `handleContactSearch`, 651-line churn) something you want re-landed
  on top of the current agent? It was a parallel WIP that never
  passed CI. Say yes and I'll port it cleanly.

## Outside-the-box ideas (brainstormed 2026-12-16)

Capabilities the user asked the assistant to grow. Ranked by
leverage:

1. **Pattern recognition across your work.** The assistant reads
   `memory/log.md` + git history and starts *suggesting* automations:
   "you've run `pnpm build` 14 times this week; want a watchtower
   watch that runs it after each commit?" No new infra — just the
   auditor intent pointed at your own history.

2. **Auto-naming unknown callers.** Extend `caller_lookup`: when a
   number is UNKNOWN, the assistant asks the model "what's a plausible
   label for this number given area code + time of day?" and writes a
   *proposed* name to the blocklist/contacts file (never auto-merged;
   you approve). Turns a dead "UNKNOWN" into a working lead.

3. **Confidence scoring on task results.** Every `assistant_ask` /
   `assistant_plan` answer carries a 0–1 confidence the model assigns
   to itself; low-confidence answers get auto-flagged for human review
   instead of silently trusted.

4. **Self-audit on a schedule.** A watchtower watch that runs
   `assistant_auditor` weekly and writes findings to
   `memory/log.md` — the assistant keeps its own house in order.

5. **Proactive morning brief.** At 07:00 daily, the assistant composes
   a 5-line brief: hub/node status, watchtower alerts, pending todos
   from `goals.md`, and one suggested next action. Announced via
   `termux-tts-speak` (Sherpa) if the phone is unlocked.

6. **Skill distillation.** After any task that took >3 steps and
   worked, the assistant drafts a `SKILL.md` for it and asks "save
   this as a skill?" — the `skill_manage` tool already exists.

7. **Two-node consensus.** For high-stakes plans (e.g. "should I
   delete this service?"), the assistant runs the same question
   through *two* models (small phone model + bigger VPS model) and
   only acts if they agree; disagreement is escalated to you.

8. **Memory compaction.** When `memory/log.md` exceeds ~50 KB, the
   assistant summarizes the oldest quarter and writes a
   `memory/summary-YYYY-QN.md`, then deletes the raw entries. Keeps
   the training corpus tight and the context window usable.
