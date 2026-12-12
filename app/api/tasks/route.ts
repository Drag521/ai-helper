export const runtime = 'nodejs'
// Hub — task queue admin API: create tasks, list tasks. Admin auth.
// See ARCHITECTURE.md for the contract.
import { NextRequest, NextResponse } from 'next/server'
import { createTask, getNodeById, listTasks } from '@/lib/hub-store'
import { isAdminRequest } from '@/lib/hub-auth'

function unauthorized() {
  return NextResponse.json({ error: 'Admin token required' }, { status: 401 })
}

export async function GET(req: NextRequest) {
  if (!isAdminRequest(req)) return unauthorized()
  const tasks = await listTasks(200)
  return NextResponse.json({ tasks })
}

interface CreateBody {
  command?: unknown
  timeout_seconds?: unknown
  requires?: unknown
  node_id?: unknown
  step_id?: unknown
  project_id?: unknown
}

export async function POST(req: NextRequest) {
  if (!isAdminRequest(req)) return unauthorized()

  let body: CreateBody
  try {
    body = (await req.json()) as CreateBody
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  if (typeof body.command !== 'string' || !body.command.trim()) {
    return NextResponse.json({ error: 'command is required' }, { status: 400 })
  }
  if (body.command.length > 4000) {
    return NextResponse.json({ error: 'command too long (max 4000 chars)' }, { status: 400 })
  }

  const requires = Array.isArray(body.requires)
    ? body.requires.filter((c): c is string => typeof c === 'string' && /^[A-Za-z0-9._-]+$/.test(c))
    : []

  const nodeId = typeof body.node_id === 'string' && body.node_id ? body.node_id : null
  if (nodeId && !(await getNodeById(nodeId))) {
    return NextResponse.json({ error: `Node not found: ${nodeId}` }, { status: 404 })
  }

  const timeout = typeof body.timeout_seconds === 'number'
    ? Math.min(600, Math.max(1, Math.floor(body.timeout_seconds)))
    : 30

  const task = await createTask({
    command: body.command.trim(),
    timeout_seconds: timeout,
    requires,
    node_id: nodeId,
    step_id: typeof body.step_id === 'string' ? body.step_id : undefined,
    project_id: typeof body.project_id === 'string' ? body.project_id : undefined,
  })
  return NextResponse.json({ task }, { status: 201 })
}
