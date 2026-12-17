// Diagnostics + self-repair endpoint
// Checks the ai-helper home structure (lib/ai-helper-home.ts — inside
// proot that's the shared Termux repo, NOT /root/ai-helper) and reports
// what's missing. On the phone the repo IS the home, so scripts/ holds
// ai-helper-*.sh; the four setup.sh-managed scripts additionally live
// in public/scripts/ in the repo.
import { NextResponse } from 'next/server'
import { stat, mkdir, readFile, writeFile } from 'fs/promises'
import { existsSync } from 'fs'
import path from 'path'
import { aiHelperHome } from '@/lib/ai-helper-home'

const REQUIRED_DIRS = ['', 'scripts', 'logs', 'tmp', 'logs/archive']

const REQUIRED_SCRIPTS = [
  'boot_dispatcher.sh',
  'maintenance_daily.sh',
  'watchdog_lite.sh',
  'shizuku_runner.sh',
]

interface CheckResult {
  path: string
  type: 'dir' | 'file'
  exists: boolean
  repaired?: boolean
}

async function exists(p: string): Promise<boolean> {
  try { await stat(p); return true } catch { return false }
}

export async function GET() {
  const base = aiHelperHome()
  const results: CheckResult[] = []

  for (const dir of REQUIRED_DIRS) {
    const fullPath = dir ? path.join(base, dir) : base
    results.push({ path: fullPath, type: 'dir', exists: await exists(fullPath) })
  }

  for (const script of REQUIRED_SCRIPTS) {
    const inScripts = path.join(base, 'scripts', script)
    const inPublic = path.join(base, 'public', 'scripts', script)
    const found = (await exists(inScripts)) ? inScripts : inPublic
    results.push({ path: found, type: 'file', exists: await exists(found) })
  }

  // Boot-stack scripts (scripts/ in the repo root)
  for (const script of ['ai-helper-start.sh', 'ai-helper-stop.sh', 'ai-helper-watchdog.sh']) {
    const fullPath = path.join(base, 'scripts', script)
    results.push({ path: fullPath, type: 'file', exists: await exists(fullPath) })
  }

  const healthy = results.every(r => r.exists)
  return NextResponse.json({ healthy, checks: results, home: base })
}

export async function POST() {
  // Self-repair: create missing dirs; copy (never stub) the managed
  // scripts from public/scripts/ when present, like public/scripts/setup.sh.
  const base = aiHelperHome()
  const repaired: string[] = []
  const failed: string[] = []

  for (const dir of REQUIRED_DIRS) {
    const fullPath = dir ? path.join(base, dir) : base
    try {
      await mkdir(fullPath, { recursive: true })
      repaired.push(fullPath)
    } catch {
      failed.push(fullPath)
    }
  }

  for (const script of REQUIRED_SCRIPTS) {
    const dest = path.join(base, 'scripts', script)
    if (await exists(dest)) continue
    const src = path.join(base, 'public', 'scripts', script)
    try {
      if (!existsSync(src)) { failed.push(dest); continue }
      const content = await readFile(src, 'utf-8')
      await writeFile(dest, content, { mode: 0o755 })
      repaired.push(dest)
    } catch {
      failed.push(dest)
    }
  }

  return NextResponse.json({
    ok: failed.length === 0,
    repaired,
    failed,
    message: failed.length === 0
      ? 'All missing items repaired successfully'
      : `${repaired.length} repaired, ${failed.length} failed`,
  })
}
