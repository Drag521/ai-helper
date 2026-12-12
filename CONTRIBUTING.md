# Contributing to AI Helper

Personal project, local-first. Keep changes small and working.

## Setup

Requires Node.js ≥ 24 and pnpm 10 (`corepack enable`).

```bash
pnpm install
cp .env.example .env.local   # optional
bash public/scripts/setup.sh # one-time ~/ai-helper/ runtime dirs
pnpm dev                     # http://localhost:13000
```

## Before pushing

```bash
pnpm typecheck && pnpm lint && pnpm build
pnpm test   # Playwright E2E
```

Type errors fail `pnpm build` — there is intentionally no escape hatch.

## Conventions

- Single quotes (ESLint-enforced). Pages/components use inline styles +
  CSS variables from `app/globals.css` — match the terminal aesthetic.
- `lib/projects.ts` defines the automation projects/plans; `lib/runner.ts`
  executes them; `lib/store.ts` (zustand + localStorage) holds client state.
- Server state is JSON files under `~/ai-helper/` — there is no database.
- Safety: Mode B blocks destructive commands in `/api/run-step`. Don't
  widen the allowlist without a clear reason.
- Never commit `.env*` files (except `.env.example`), logs, or generated
  archives — they're gitignored.
