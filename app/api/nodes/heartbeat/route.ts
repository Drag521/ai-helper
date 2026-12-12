export const runtime = 'nodejs'
// Hub — node heartbeat. Authenticated with the node's bearer token.
import { NextRequest, NextResponse } from 'next/server'
import { touchNode, toPublicNode, type NodeCapabilities } from '@/lib/hub-store'
import { authenticateNode } from '@/lib/hub-auth'

export async function POST(req: NextRequest) {
  const node = await authenticateNode(req)
  if (!node) return NextResponse.json({ error: 'Invalid node token' }, { status: 401 })

  let capabilities: NodeCapabilities | null = null
  try {
    const body = (await req.json()) as { capabilities?: NodeCapabilities }
    if (body?.capabilities && typeof body.capabilities === 'object') {
      capabilities = body.capabilities
    }
  } catch {
    // heartbeat without body is fine
  }

  const updated = await touchNode(node.id, capabilities)
  return NextResponse.json({ ok: true, node: updated ? toPublicNode(updated) : null })
}
