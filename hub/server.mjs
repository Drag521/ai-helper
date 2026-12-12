#!/usr/bin/env node
// AI Helper — standalone micro-hub (zero dependencies, Node >= 18).
//
// The full hub is the Next.js app (app/api/nodes/**, app/api/tasks).
// This file implements the SAME hub API contract and the SAME
// ~/ai-helper/hub.json storage format in a single stdlib-only Node
// HTTP server, so the hub can run anywhere Node runs — including
// Android/Termux, where Next.js itself cannot build (no native SWC).
//
//   node hub/server.mjs                      # port 13000
//   PORT=8080 AI_HELPER_HUB_TOKEN=secret node hub/server.mjs
//   AI_HELPER_HUB_FILE=/path/hub.json node hub/server.mjs
//
// The agent (agent/ai-helper-agent.mjs) talks to either hub
// interchangeably; nodes/tasks created on one are visible to the other
// because they share the data file format. See TERMUX.md + ARCHITECTURE.md.
import http from 'http'
import { readFile, writeFile, mkdir, rename } from 'fs/promises'
import { homedir } from 'os'
import path from 'path'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'crypto'
import { fileURLToPath } from 'url'
import { realpathSync } from 'fs'

const PORT = Number(process.env.PORT || 13000)
const HUB_FILE = process.env.AI_HELPER_HUB_FILE || path.join(homedir(), 'ai-helper', 'hub.json')
const ONLINE_WINDOW_MS = 60_000
const MAX_OUTPUT_CHARS = 20_000
const MAX_BODY_BYTES = 1024 * 1024

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex')
}

// ── Storage (mirrors lib/hub-store.ts exactly) ────────────────────
async function readHub() {
  try {
    const parsed = JSON.parse(await readFile(HUB_FILE, 'utf-8'))
    return {
      nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
    }
  } catch {
    return { nodes: [], tasks: [] }
  }
}

async function writeHub(data) {
  await mkdir(path.dirname(HUB_FILE), { recursive: true })
  const tmp = `${HUB_FILE}.tmp`
  await writeFile(tmp, JSON.stringify(data, null, 2), { encoding: 'utf-8', mode: 0o600 })
  await rename(tmp, HUB_FILE)
}

let chain = Promise.resolve()
function mutate(fn) {
  const run = chain.then(async () => {
    const data = await readHub()
    const result = fn(data)
    await writeHub(data)
    return result
  })
  chain = run.then(() => undefined, () => undefined)
  return run
}

function isNodeOnline(node) {
  return !!node.lastSeenAt && Date.now() - Date.parse(node.lastSeenAt) < ONLINE_WINDOW_MS
}

function toPublicNode(node) {
  return {
    id: node.id,
    name: node.name,
    createdAt: node.createdAt,
    lastSeenAt: node.lastSeenAt,
    capabilities: node.capabilities,
    online: isNodeOnline(node),
  }
}

async function createNode(name) {
  const token = randomBytes(32).toString('base64url')
  const node = {
    id: `node_${randomUUID()}`,
    name: name || `node-${randomUUID().slice(0, 8)}`,
    tokenHash: hashToken(token),
    createdAt: new Date().toISOString(),
    lastSeenAt: null,
    capabilities: null,
  }
  await mutate((data) => { data.nodes.push(node) })
  return { node, token }
}

async function findNodeByToken(token) {
  if (!token) return null
  const hash = hashToken(token)
  const data = await readHub()
  for (const node of data.nodes) {
    const a = Buffer.from(hash, 'utf-8')
    const b = Buffer.from(node.tokenHash, 'utf-8')
    if (a.length === b.length && timingSafeEqual(a, b)) return node
  }
  return null
}

async function touchNode(nodeId, capabilities) {
  return mutate((data) => {
    const node = data.nodes.find((n) => n.id === nodeId)
    if (!node) return null
    node.lastSeenAt = new Date().toISOString()
    if (capabilities) node.capabilities = capabilities
    return node
  })
}

function taskMatchesNode(task, node) {
  if (task.node_id && task.node_id !== node.id) return false
  const caps = node.capabilities?.commands ?? []
  return task.requires.every((cmd) => caps.includes(cmd))
}

async function claimNextTask(node) {
  return mutate((data) => {
    const task = data.tasks.find((t) => t.status === 'queued' && taskMatchesNode(t, node))
    if (!task) return null
    task.status = 'running'
    task.assignedNodeId = node.id
    task.assignedAt = new Date().toISOString()
    return { ...task }
  })
}

async function reportTaskResult(nodeId, result) {
  return mutate((data) => {
    const task = data.tasks.find((t) => t.id === result.id)
    if (!task || task.status !== 'running' || task.assignedNodeId !== nodeId) return null
    task.status = result.status
    task.finishedAt = new Date().toISOString()
    task.result = {
      exit_code: result.exit_code,
      stdout: (result.stdout ?? '').slice(0, MAX_OUTPUT_CHARS),
      stderr: (result.stderr ?? '').slice(0, MAX_OUTPUT_CHARS),
      duration_ms: result.duration_ms,
    }
    return { ...task }
  })
}

// ── Auth (mirrors lib/hub-auth.ts) ────────────────────────────────
function getBearerToken(req) {
  const auth = req.headers.authorization ?? ''
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim()
  return (req.headers['x-hub-token'] ?? '').trim()
}

function isAdminRequest(req) {
  const expected = process.env.AI_HELPER_HUB_TOKEN
  if (!expected) return true // local/trusted mode
  return getBearerToken(req) === expected
}

// ── HTTP plumbing ─────────────────────────────────────────────────
function httpError(status, message) {
  const err = new Error(message)
  err.status = status
  return err
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(body)
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw httpError(413, 'body too large')
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf-8').trim()
  if (!raw) return {}
  try {
    return JSON.parse(raw)
  } catch {
    throw httpError(400, 'Invalid JSON')
  }
}

async function requireNode(req) {
  const node = await findNodeByToken(getBearerToken(req))
  if (!node) throw httpError(401, 'Invalid node token')
  return node
}

function requireAdmin(req) {
  if (!isAdminRequest(req)) throw httpError(401, 'Admin token required')
}

// ── Routes ────────────────────────────────────────────────────────
async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost')
  const route = `${req.method} ${url.pathname}`

  if (route === 'GET /') {
    return sendJson(res, 200, {
      name: 'ai-helper micro-hub',
      message: 'Chameleon hub running. Docs: ARCHITECTURE.md / TERMUX.md',
      endpoints: ['POST /api/nodes', 'GET /api/nodes', 'POST /api/nodes/heartbeat', 'GET /api/nodes/tasks', 'POST /api/nodes/tasks/result', 'GET /api/tasks', 'POST /api/tasks'],
    })
  }
  if (route === 'GET /health') return sendJson(res, 200, { success: true, message: 'ok', hub: 'micro' })

  if (route === 'POST /api/nodes') {
    const body = await readBody(req)
    const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 80) : ''
    const { node, token } = await createNode(name)
    return sendJson(res, 201, {
      node: toPublicNode(node),
      token,
      message: 'Save this token now. It will not be shown again.',
    })
  }

  if (route === 'GET /api/nodes') {
    requireAdmin(req)
    const data = await readHub()
    return sendJson(res, 200, { nodes: data.nodes.map(toPublicNode) })
  }

  if (route === 'POST /api/nodes/heartbeat') {
    const node = await requireNode(req)
    const body = await readBody(req)
    const caps = body?.capabilities && typeof body.capabilities === 'object' ? body.capabilities : null
    const updated = await touchNode(node.id, caps)
    return sendJson(res, 200, { ok: true, node: updated ? toPublicNode(updated) : null })
  }

  if (route === 'GET /api/nodes/tasks') {
    const node = await requireNode(req)
    const data = await readHub()
    const fresh = data.nodes.find((n) => n.id === node.id) ?? node
    const task = await claimNextTask(fresh)
    return sendJson(res, 200, { task })
  }

  if (route === 'POST /api/nodes/tasks/result') {
    const node = await requireNode(req)
    const body = await readBody(req)
    if (typeof body?.id !== 'string' || !body.id) throw httpError(400, 'id is required')
    if (body.status !== 'success' && body.status !== 'fail') throw httpError(400, "status must be 'success' or 'fail'")
    const task = await reportTaskResult(node.id, {
      id: body.id,
      status: body.status,
      exit_code: typeof body.exit_code === 'number' ? body.exit_code : -1,
      stdout: typeof body.stdout === 'string' ? body.stdout : '',
      stderr: typeof body.stderr === 'string' ? body.stderr : '',
      duration_ms: typeof body.duration_ms === 'number' ? body.duration_ms : 0,
    })
    if (!task) throw httpError(409, 'Task not found, not running, or not assigned to this node')
    return sendJson(res, 200, { ok: true, task })
  }

  if (route === 'GET /api/tasks') {
    requireAdmin(req)
    const data = await readHub()
    return sendJson(res, 200, { tasks: [...data.tasks].reverse().slice(0, 200) })
  }

  if (route === 'POST /api/tasks') {
    requireAdmin(req)
    const body = await readBody(req)
    if (typeof body?.command !== 'string' || !body.command.trim()) throw httpError(400, 'command is required')
    if (body.command.length > 4000) throw httpError(400, 'command too long (max 4000 chars)')
    const requires = Array.isArray(body.requires)
      ? body.requires.filter((c) => typeof c === 'string' && /^[A-Za-z0-9._-]+$/.test(c))
      : []
    const nodeId = typeof body.node_id === 'string' && body.node_id ? body.node_id : null
    if (nodeId) {
      const data = await readHub()
      if (!data.nodes.some((n) => n.id === nodeId)) throw httpError(404, `Node not found: ${nodeId}`)
    }
    const timeout = typeof body.timeout_seconds === 'number'
      ? Math.min(600, Math.max(1, Math.floor(body.timeout_seconds)))
      : 30
    const task = {
      id: `task_${randomUUID()}`,
      command: body.command.trim(),
      timeout_seconds: timeout,
      ...(typeof body.step_id === 'string' ? { step_id: body.step_id } : {}),
      ...(typeof body.project_id === 'string' ? { project_id: body.project_id } : {}),
      requires,
      node_id: nodeId,
      status: 'queued',
      createdAt: new Date().toISOString(),
      assignedNodeId: null,
      assignedAt: null,
      finishedAt: null,
    }
    await mutate((data) => { data.tasks.push(task) })
    return sendJson(res, 201, { task })
  }

  throw httpError(404, 'not found')
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    const status = err.status ?? 500
    if (status >= 500) console.error('[micro-hub]', err)
    if (!res.headersSent) sendJson(res, status, { error: err.message ?? 'Internal error' })
    else res.end()
  })
})

let isMain = false
try {
  // Compare realpaths: on Android /data/user/0/... aliases /data/data/...,
  // so a raw import.meta.url vs argv[1] string match can miss.
  isMain = !!process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
} catch { isMain = false }
if (isMain) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[micro-hub] AI Helper hub listening on 0.0.0.0:${PORT}`)
    console.log(`[micro-hub] data file: ${HUB_FILE}`)
    console.log(`[micro-hub] admin token: ${process.env.AI_HELPER_HUB_TOKEN ? 'SET (required)' : 'unset (trusted-local mode)'}`)
  })
  const shutdown = () => server.close(() => process.exit(0))
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

export { server }
