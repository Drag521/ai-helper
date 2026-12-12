# Copilot Instructions for AI Helper

Personal on-device automation app: a Next.js 16 UI for running shell
automation projects on your own Chromebook/Linux machine (and ADB/Shizuku
targets). Local-first, single user, no database.

## Commands (Node >= 24, pnpm 10)

- Dev: `pnpm dev` (http://localhost:13000)
- Build: `pnpm build` — type errors fail the build (no `ignoreBuildErrors`)
- Start: `pnpm start`
- Lint: `pnpm lint`
- Typecheck: `pnpm typecheck`
- Tests: `pnpm test` (Playwright; starts the dev server itself)

## Architecture

- `app/` — pages (`/`, `/terminal`, `/logs`, `/config`, `/project/[id]`) and
  API routes (`app/api/*`). Pages use inline styles + CSS variables from
  `app/globals.css` (terminal theme). There is no component library.
- `lib/projects.ts` — the 4 automation projects and their tool plans
  (prechecks + steps with allowlisted shell commands).
- `lib/runner.ts` — client-side plan executor (calls `/api/run-step`,
  retries, abort). `lib/store.ts` — zustand store persisted to
  `localStorage` (run history, chronic failures, config).
- `lib/shell.ts` — resolves an existing shell (`/bin/bash`, `/system/bin/sh`,
  `/bin/sh`, or `$AI_HELPER_SHELL`) for server-side `exec`.
- Server state lives in `~/ai-helper/` (JSON config/logs + copied scripts),
  initialized by `public/scripts/setup.sh`. No Postgres/Drizzle — do not
  reintroduce a database without asking.
- `components/` — only `NavSidebar`, `StepResultLine`, `ToolPlanViewer`.
- `public/scripts/` — the actual automation scripts installed to
  `~/ai-helper/scripts/` by setup.

## Conventions

- Single quotes (enforced by ESLint). Keep the terminal aesthetic:
  inline styles, CSS variables, `[SYS]`-style ASCII labels.
- Safety modes: Mode B (safe, default) blocks destructive commands in
  `/api/run-step`; Mode A (live) allows them. Never weaken the allowlist
  casually.
- Runtime files (logs, `.env`) are gitignored — never commit them.
