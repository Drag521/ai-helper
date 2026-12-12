export const runtime = 'nodejs'
// Hub — task polling. A node GETs this to claim its next matching task.
// Returns { task: null } when there is nothing for this node right now.
import { NextRequest, NextResponse } from 'next/server'
import { claimNextTask, listNodes } from '@/lib/hub-store'
import { authenticateNode } from '@/lib/hub-auth'

export async function GET(req: NextRequest) {
  const node = await authenticateNode(req)
  if (!node) return NextResponse.json({ error: 'Invalid node token' }, { status: 401 })

  // Claim against the freshest stored record (capabilities may have just
  // been refreshed by a heartbeat).
  const fresh = (await listNodes()).find((n) => n.id === node.id) ?? node

  const task = await claimNextTask(fresh)
  return NextResponse.json({ task })
}
