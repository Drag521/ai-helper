export const runtime = 'nodejs'
// Watchtower — run one check now (manual/scheduled checks use the same path).
import { NextRequest, NextResponse } from 'next/server'
import { isAdminRequest } from '@/lib/hub-auth'
import { ensureWatchScheduler, runWatchCheck } from '@/lib/watch-checker'

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isAdminRequest(req)) {
    return NextResponse.json({ error: 'Admin token required' }, { status: 401 })
  }
  ensureWatchScheduler()
  const { id } = await params
  const watch = await runWatchCheck(id)
  if (!watch) return NextResponse.json({ error: 'Watch not found' }, { status: 404 })
  return NextResponse.json({ watch })
}
