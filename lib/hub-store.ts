// Chameleon hub — nodes + task queue persistence.
// Single JSON file at ~/ai-helper/hub.json (same pattern as config/store.ts).
// All mutations are serialized through an in-process lock and written
// atomically (tmp + rename). See ARCHITECTURE.md for the full spec.
import { readFile, writeFile, mkdir, rename } from 'fs/promises'
import path from 'path'
import { aiHelperHome } from './ai-helper-home'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'crypto'

export interface NodeCapabilities {
  platform: string
  arch: string
  osRelease: string
  hostname: string
  nodeVersion: string
  shell: string | null
  commands: string[]
}

export interface NodeRecord {
  id: string
  name: string
  tokenHash: string
  createdAt: string
  lastSeenAt: string | null
  capabilities: NodeCapabilities | null
}

export type TaskStatus = 'queued' | 'running' | 'success' | 'fail'

export interface TaskResult {
  exit_code: number
  stdout: string
  stderr: string
  duration_ms: number
}

export interface TaskRecord {
  id: string
  command: string
  /** Intent name when this task is intent-based (agent resolves locally). */
  intent?: string
  params?: Record<string, string>
  timeout_seconds: number
  step_id?: string
  project_id?: string
  requires: string[]
  node_id: string | null
  status: TaskStatus
  createdAt: string
  assignedNodeId?: string | null
  assignedAt?: string | null
  finishedAt?: string | null
  result?: TaskResult
}

interface HubData {
  nodes: NodeRecord[]
  tasks: TaskRecord[]
}

const ONLINE_WINDOW_MS = 60_000
const MAX_OUTPUT_CHARS = 20_000

function hubPath() {
  return path.join(aiHelperHome(), 'hub.json')
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

async function readHub(): Promise<HubData> {
  try {
    const raw = await readFile(hubPath(), 'utf-8')
    const parsed = JSON.parse(raw) as Partial<HubData>
    return {
      nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
    }
  } catch {
    return { nodes: [], tasks: [] }
  }
}

async function writeHub(data: HubData): Promise<void> {
  const file = hubPath()
  const dir = path.dirname(file)
  await mkdir(dir, { recursive: true })
  const tmp = `${file}.tmp`
  await writeFile(tmp, JSON.stringify(data, null, 2), { encoding: 'utf-8', mode: 0o600 })
  await rename(tmp, file)
}

// Serialize all mutations so concurrent requests can't lose each other's writes.
let chain: Promise<unknown> = Promise.resolve()
function mutate<T>(fn: (data: HubData) => T): Promise<T> {
  const run = chain.then(async () => {
    const data = await readHub()
    const result = fn(data)
    await writeHub(data)
    return result
  })
  chain = run.then(() => undefined, () => undefined)
  return run
}

export function isNodeOnline(node: NodeRecord, now = Date.now()): boolean {
  if (!node.lastSeenAt) return false
  return now - Date.parse(node.lastSeenAt) < ONLINE_WINDOW_MS
}

export function toPublicNode(node: NodeRecord) {
  return {
    id: node.id,
    name: node.name,
    createdAt: node.createdAt,
    lastSeenAt: node.lastSeenAt,
    capabilities: node.capabilities,
    online: isNodeOnline(node),
  }
}

export async function createNode(name: string): Promise<{ node: NodeRecord; token: string }> {
  const token = randomBytes(32).toString('base64url')
  const node: NodeRecord = {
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

export async function findNodeByToken(token: string): Promise<NodeRecord | null> {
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

export async function touchNode(
  nodeId: string,
  capabilities?: NodeCapabilities | null,
): Promise<NodeRecord | null> {
  return mutate((data) => {
    const node = data.nodes.find((n) => n.id === nodeId)
    if (!node) return null
    node.lastSeenAt = new Date().toISOString()
    if (capabilities) node.capabilities = capabilities
    return node
  })
}

export async function listNodes(): Promise<NodeRecord[]> {
  return (await readHub()).nodes
}

export async function getNodeById(nodeId: string): Promise<NodeRecord | null> {
  const data = await readHub()
  return data.nodes.find((n) => n.id === nodeId) ?? null
}

export interface CreateTaskInput {
  command: string
  intent?: string
  params?: Record<string, string>
  timeout_seconds?: number
  step_id?: string
  project_id?: string
  requires?: string[]
  node_id?: string | null
}

export async function createTask(input: CreateTaskInput): Promise<TaskRecord> {
  const task: TaskRecord = {
    id: `task_${randomUUID()}`,
    command: input.intent ? `intent:${input.intent}` : input.command,
    ...(input.intent ? { intent: input.intent } : {}),
    ...(input.params && Object.keys(input.params).length > 0 ? { params: input.params } : {}),
    timeout_seconds: input.timeout_seconds ?? 30,
    ...(input.step_id ? { step_id: input.step_id } : {}),
    ...(input.project_id ? { project_id: input.project_id } : {}),
    requires: input.requires ?? [],
    node_id: input.node_id ?? null,
    status: 'queued',
    createdAt: new Date().toISOString(),
    assignedNodeId: null,
    assignedAt: null,
    finishedAt: null,
  }
  await mutate((data) => { data.tasks.push(task) })
  return task
}

export async function listTasks(limit = 100): Promise<TaskRecord[]> {
  const data = await readHub()
  return [...data.tasks].reverse().slice(0, limit)
}

function taskMatchesNode(task: TaskRecord, node: NodeRecord): boolean {
  if (task.node_id && task.node_id !== node.id) return false
  const caps = node.capabilities?.commands ?? []
  return task.requires.every((cmd) => caps.includes(cmd))
}

export async function claimNextTask(node: NodeRecord): Promise<TaskRecord | null> {
  return mutate((data) => {
    const task = data.tasks.find((t) => t.status === 'queued' && taskMatchesNode(t, node))
    if (!task) return null
    task.status = 'running'
    task.assignedNodeId = node.id
    task.assignedAt = new Date().toISOString()
    return { ...task }
  })
}

export async function reportTaskResult(
  nodeId: string,
  result: { id: string; status: 'success' | 'fail' } & TaskResult,
): Promise<TaskRecord | null> {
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
