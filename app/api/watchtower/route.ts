export const runtime = 'nodejs'
// Watchtower — list/create website watches. Admin auth.
// See ARCHITECTURE.md ("Watchtower") for the contract.
import { NextRequest, NextResponse } from 'next/server'
import { createWatch, listWatches, normalizeWatchInput } from '@/lib/watch-store'
import { isAdminRequest } from '@/lib/hub-auth'
import { ensureWatchScheduler, runWatchCheck } from '@/lib/watch-checker'

function unauthorized() {
  return NextResponse.json({ error: 'Admin token required' }, { status: 401 })
}

export async function GET(req: NextRequest) {
  if (!isAdminRequest(req)) return unauthorized()
  ensureWatchScheduler()
  const watches = await listWatches()
  return NextResponse.json({ watches })
}

export async function POST(req: NextRequest) {
  if (!isAdminRequest(req)) return unauthorized()

  let body: Record<string, unknown>
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const { value, error } = normalizeWatchInput(body)
  if (error) return NextResponse.json({ error }, { status: 400 })

  const watch = await createWatch({
    name: value.name as string,
    url: value.url as string,
    kind: value.kind ?? 'status',
    intervalSeconds: value.intervalSeconds ?? 300,
    enabled: value.enabled ?? true,
    alertUrl: value.alertUrl ?? '',
  })

  ensureWatchScheduler()
  void runWatchCheck(watch.id).catch((err) => console.error('[watchtower] initial check failed', err))
  return NextResponse.json({ watch }, { status: 201 })
}
