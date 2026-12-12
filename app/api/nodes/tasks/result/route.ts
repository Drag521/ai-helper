export const runtime = 'nodejs'
// Hub — task result reporting. Only the node the task was assigned to
// can report its outcome.
import { NextRequest, NextResponse } from 'next/server'
import { reportTaskResult } from '@/lib/hub-store'
import { authenticateNode } from '@/lib/hub-auth'

interface ResultBody {
  id?: unknown
  status?: unknown
  exit_code?: unknown
  stdout?: unknown
  stderr?: unknown
  duration_ms?: unknown
}

export async function POST(req: NextRequest) {
  const node = await authenticateNode(req)
  if (!node) return NextResponse.json({ error: 'Invalid node token' }, { status: 401 })

  let body: ResultBody
  try {
    body = (await req.json()) as ResultBody
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  if (typeof body.id !== 'string' || !body.id) {
    return NextResponse.json({ error: 'id is required' }, { status: 400 })
  }
  if (body.status !== 'success' && body.status !== 'fail') {
    return NextResponse.json({ error: "status must be 'success' or 'fail'" }, { status: 400 })
  }

  const task = await reportTaskResult(node.id, {
    id: body.id,
    status: body.status,
    exit_code: typeof body.exit_code === 'number' ? body.exit_code : -1,
    stdout: typeof body.stdout === 'string' ? body.stdout : '',
    stderr: typeof body.stderr === 'string' ? body.stderr : '',
    duration_ms: typeof body.duration_ms === 'number' ? body.duration_ms : 0,
  })
  if (!task) {
    return NextResponse.json(
      { error: 'Task not found, not running, or not assigned to this node' },
      { status: 409 },
    )
  }
  return NextResponse.json({ ok: true, task })
}
