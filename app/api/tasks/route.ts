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
  intent?: unknown
  params?: unknown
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

  const intent = typeof body.intent === 'string' && /^[a-z][a-z_]*$/.test(body.intent) && body.intent.length <= 40
    ? body.intent
    : undefined
  if (body.intent !== undefined && !intent) {
    return NextResponse.json({ error: 'intent must match ^[a-z][a-z_]*$ (max 40 chars)' }, { status: 400 })
  }

  let params: Record<string, string> | undefined
  if (body.params !== undefined) {
    if (typeof body.params !== 'object' || body.params === null || Array.isArray(body.params)) {
      return NextResponse.json({ error: 'params must be an object of strings' }, { status: 400 })
    }
    const entries = Object.entries(body.params as Record<string, unknown>)
    if (entries.length > 8) {
      return NextResponse.json({ error: 'params allows at most 8 entries' }, { status: 400 })
    }
    params = {}
    for (const [key, value] of entries) {
      if (!/^[a-z_]+$/.test(key) || typeof value !== 'string' || value.length > 500) {
        return NextResponse.json({ error: 'params keys must match ^[a-z_]+$ and values be strings <= 500 chars' }, { status: 400 })
      }
      params[key] = value
    }
  }

  if (!intent && (typeof body.command !== 'string' || !body.command.trim())) {
    return NextResponse.json({ error: 'command or intent is required' }, { status: 400 })
  }
  if (typeof body.command === 'string' && body.command.length > 4000) {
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
    command: typeof body.command === 'string' ? body.command.trim() : '',
    intent,
    params,
    timeout_seconds: timeout,
    requires,
    node_id: nodeId,
    step_id: typeof body.step_id === 'string' ? body.step_id : undefined,
    project_id: typeof body.project_id === 'string' ? body.project_id : undefined,
  })
  return NextResponse.json({ task }, { status: 201 })
}
