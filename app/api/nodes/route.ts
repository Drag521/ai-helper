export const runtime = 'nodejs'
// Hub — node registration (POST, open once per device) + node list (GET, admin)
// See ARCHITECTURE.md for the full contract.
import { NextRequest, NextResponse } from 'next/server'
import { createNode, listNodes, toPublicNode } from '@/lib/hub-store'
import { isAdminRequest } from '@/lib/hub-auth'

export async function POST(req: NextRequest) {
  let name = ''
  try {
    const body = (await req.json()) as { name?: unknown }
    if (typeof body?.name === 'string') name = body.name.trim().slice(0, 80)
  } catch {
    // empty body is fine — defaults apply
  }
  const { node, token } = await createNode(name)
  return NextResponse.json(
    {
      node: toPublicNode(node),
      token, // shown ONCE — the agent saves it to its local config file
      message: 'Save this token now. It will not be shown again.',
    },
    { status: 201 },
  )
}

export async function GET(req: NextRequest) {
  if (!isAdminRequest(req)) {
    return NextResponse.json({ error: 'Admin token required' }, { status: 401 })
  }
  const nodes = await listNodes()
  return NextResponse.json({ nodes: nodes.map(toPublicNode) })
}
