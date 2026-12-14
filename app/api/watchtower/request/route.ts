export const runtime = 'nodejs'
// Watchtower beta — public watch-request endpoint (no admin token).
// Rate-limited per IP and capped in total; beta watches run at >= 300s
// intervals. See ARCHITECTURE.md ("Watchtower beta").
import { NextRequest, NextResponse } from 'next/server'
import {
  BETA_MAX_WATCHES,
  checkBetaRateLimit,
  createWatch,
  listWatches,
  normalizeBetaRequest,
} from '@/lib/watch-store'
import { ensureWatchScheduler, runWatchCheck } from '@/lib/watch-checker'

function clientKey(req: NextRequest): string {
  const forwarded = req.headers.get('x-forwarded-for') ?? ''
  return forwarded.split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'unknown'
}

export async function POST(req: NextRequest) {
  if (!checkBetaRateLimit(clientKey(req))) {
    return NextResponse.json({ error: 'Beta rate limit reached — try again in an hour' }, { status: 429 })
  }

  let body: Record<string, unknown>
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const { value, error } = normalizeBetaRequest(body)
  if (error) return NextResponse.json({ error }, { status: 400 })

  const existing = await listWatches()
  const betaCount = existing.filter((w) => w.contact !== undefined).length
  if (betaCount >= BETA_MAX_WATCHES) {
    return NextResponse.json({ error: 'Beta is full right now — check back soon' }, { status: 429 })
  }

  const watch = await createWatch({
    name: value.name as string,
    url: value.url as string,
    kind: value.kind ?? 'status',
    intervalSeconds: value.intervalSeconds ?? 300,
    enabled: true,
    alertUrl: value.alertUrl ?? '',
    contact: value.contact,
  })

  ensureWatchScheduler()
  void runWatchCheck(watch.id).catch((err) => console.error('[watchtower] beta initial check failed', err))
  return NextResponse.json({ watch }, { status: 201 })
}
