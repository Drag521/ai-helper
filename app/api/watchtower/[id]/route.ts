export const runtime = 'nodejs'
// Watchtower — single watch: read, update, delete. Admin auth.
import { NextRequest, NextResponse } from 'next/server'
import { deleteWatch, getWatch, normalizeWatchInput, updateWatch } from '@/lib/watch-store'
import { isAdminRequest } from '@/lib/hub-auth'
import { ensureWatchScheduler } from '@/lib/watch-checker'

function unauthorized() {
  return NextResponse.json({ error: 'Admin token required' }, { status: 401 })
}

type Ctx = { params: Promise<{ id: string }> }

export async function GET(req: NextRequest, { params }: Ctx) {
  if (!isAdminRequest(req)) return unauthorized()
  ensureWatchScheduler()
  const { id } = await params
  const watch = await getWatch(id)
  if (!watch) return NextResponse.json({ error: 'Watch not found' }, { status: 404 })
  return NextResponse.json({ watch })
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  if (!isAdminRequest(req)) return unauthorized()

  let body: Record<string, unknown>
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const { value, error } = normalizeWatchInput(body, true)
  if (error) return NextResponse.json({ error }, { status: 400 })
  if (Object.keys(value).length === 0) {
    return NextResponse.json({ error: 'No updatable fields provided' }, { status: 400 })
  }

  const { id } = await params
  const watch = await updateWatch(id, value)
  if (!watch) return NextResponse.json({ error: 'Watch not found' }, { status: 404 })
  ensureWatchScheduler()
  return NextResponse.json({ watch })
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  if (!isAdminRequest(req)) return unauthorized()
  const { id } = await params
  const removed = await deleteWatch(id)
  if (!removed) return NextResponse.json({ error: 'Watch not found' }, { status: 404 })
  return NextResponse.json({ ok: true })
}
