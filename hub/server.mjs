#!/usr/bin/env node
import http from 'http'
import { readFile, writeFile, mkdir, rename, appendFile } from 'fs/promises'
import { existsSync } from 'fs'
import { homedir } from 'os'
import path from 'path'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'crypto'
import { fileURLToPath } from 'url'
import { realpathSync } from 'fs'

const PORT = Number(process.env.PORT || 13002)
// Inside proot-Debian homedir() is /root, but the repo/state live in the
// shared Termux home — resolve the same way as lib/ai-helper-home.ts.
const AI_HELPER_HOME_DIR = process.env.AI_HELPER_HOME?.trim()
  || (existsSync('/data/data/com.termux/files/home/ai-helper') ? '/data/data/com.termux/files/home/ai-helper' : null)
  || path.join(homedir(), 'ai-helper')
const HUB_FILE = process.env.AI_HELPER_HUB_FILE || path.join(AI_HELPER_HOME_DIR, 'hub.json')
const WATCH_FILE = process.env.AI_HELPER_WATCH_FILE || path.join(AI_HELPER_HOME_DIR, 'watchtower.json')
const ONLINE_WINDOW_MS = 60_000
const MAX_OUTPUT_CHARS = 20_000
const MAX_BODY_BYTES = 1_000_000
const WATCH_MAX_EVENTS = 20
const WATCH_CHECK_TIMEOUT_MS = 15_000
const WATCH_ALERT_TIMEOUT_MS = 10_000
const WATCH_MAX_BODY_BYTES = 1_000_000
const WATCH_TICK_MS = 15_000

const PAGES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'pages')
// Assistant brain lives in <repo>/assistant (persona + memory), resolved
// relative to this file so it works on the VPS (/opt/ai-helper), the phone,
// and a desktop checkout alike. Override with AI_HELPER_ASSISTANT_DIR.
const ASSISTANT_DIR = process.env.AI_HELPER_ASSISTANT_DIR?.trim() || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assistant')
const ASSISTANT_PERSONA_DIR = path.join(ASSISTANT_DIR, 'persona')
const ASSISTANT_MEMORY_DIR = path.join(ASSISTANT_DIR, 'memory')
const CHAT_HISTORY_FILE = path.join(ASSISTANT_MEMORY_DIR, 'chat-history.jsonl')

async function readPage(name) {
  try {
    return await readFile(path.join(PAGES_DIR, name + '.html'), 'utf-8')
  } catch {
    return '<html><body><h1>Page not found</h1></body></html>'
  }
}

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex')
}

async function readHub() {
  try {
    const parsed = JSON.parse(await readFile(HUB_FILE, 'utf-8'))
    return { nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [], tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [] }
  } catch { return { nodes: [], tasks: [] } }
}

async function writeHub(data) {
  await mkdir(path.dirname(HUB_FILE), { recursive: true })
  const tmp = `${HUB_FILE}.tmp`
  await writeFile(tmp, JSON.stringify(data, null, 2), { encoding: 'utf-8', mode: 0o600 })
  await rename(tmp, HUB_FILE)
}

let chain = Promise.resolve()
function mutate(fn) {
  console.log('[MUTATE] start');
  const run = chain.then(async () => {
    const data = await readHub()
    const result = fn(data)
    await writeHub(data); console.log('[MUTATE] wrote hub.json');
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
    id: node.id, name: node.name, createdAt: node.createdAt,
    lastSeenAt: node.lastSeenAt, capabilities: node.capabilities,
    online: isNodeOnline(node)
  }
}

async function createNode(name) {
  const token = randomBytes(32).toString('base64url')
  const node = {
    id: `node_${randomUUID()}`, name: name || `node_${randomUUID().slice(0, 8)}`,
    tokenHash: hashToken(token), createdAt: new Date().toISOString(),
    lastSeenAt: null, capabilities: null
  }
  await mutate((data) => { data.nodes.push(node) })
  return { node, token }
}

async function findNodeByToken(token) {
  if (!token) return null
  const hash = hashToken(token)
  const data = await readHub()
  for (const node of data.nodes) {
    const a = Buffer.from(hash, 'utf-8'), b = Buffer.from(node.tokenHash, 'utf-8')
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
  return (task.requires ?? []).every((cmd) => caps.includes(cmd))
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

async function readWatches() {
  try {
    const parsed = JSON.parse(await readFile(WATCH_FILE, 'utf-8'))
    return { watches: Array.isArray(parsed.watches) ? parsed.watches : [] }
  } catch { return { watches: [] } }
}

async function writeWatches(data) {
  await mkdir(path.dirname(WATCH_FILE), { recursive: true })
  const tmp = `${WATCH_FILE}.tmp`
  await writeFile(tmp, JSON.stringify(data, null, 2), { encoding: 'utf-8', mode: 0o600 })
  await rename(tmp, WATCH_FILE)
}

let watchChain = Promise.resolve()
function mutateWatches(fn) {
  const run = watchChain.then(async () => {
    const data = await readWatches()
    const result = fn(data)
    await writeWatches(data)
    return result
  })
  watchChain = run.then(() => undefined, () => undefined)
  return run
}

function validHttpUrl(raw) {
  if (typeof raw !== 'string') return null
  try { const u = new URL(raw.trim()); if (u.protocol !== 'http:' && u.protocol !== 'https:') return null; return u.toString() } catch { return null }
}

function normalizeWatchInput(body, partial = false) {
  const input = body && typeof body === 'object' ? body : {}
  const value = {}
  if (!partial || input.name !== undefined) {
    if (typeof input.name !== 'string' || !input.name.trim()) return { value, error: 'name is required' }
    if (input.name.trim().length > 120) return { value, error: 'name too long' }
    value.name = input.name.trim()
  }
  if (!partial || input.url !== undefined) {
    const u = validHttpUrl(input.url)
    if (!u) return { value, error: 'invalid url' }
    value.url = u
  }
  if (!partial || input.kind !== undefined) {
    const k = input.kind ?? 'status'
    if (k !== 'status' && k !== 'change') return { value, error: "kind must be 'status' or 'change'" }
    value.kind = k
  }
  if (!partial || input.interval_seconds !== undefined || input.intervalSeconds !== undefined) {
    const r = input.interval_seconds ?? input.intervalSeconds ?? 300
    if (typeof r !== 'number' || !Number.isFinite(r)) return { value, error: 'interval must be number' }
    value.intervalSeconds = Math.min(86400, Math.max(60, Math.round(r)))
  }
  if (!partial || input.alert_url !== undefined || input.alertUrl !== undefined) {
    const r = input.alert_url ?? input.alertUrl ?? ''
    value.alertUrl = r === '' ? '' : validHttpUrl(r) || ''
  }
  if (!partial || input.enabled !== undefined) value.enabled = typeof input.enabled === 'boolean' ? input.enabled : true
  return { value }
}

function normalizeBetaRequest(body) {
  const input = body && typeof body === 'object' ? body : {}
  const url = validHttpUrl(input.url)
  if (!url) return { value: {}, error: 'url must be a valid http(s) URL' }
  if (url.length > 2048) return { value: {}, error: 'url is too long (max 2048 chars)' }
  const kind = input.kind ?? 'status'
  if (kind !== 'status' && kind !== 'change') return { value: {}, error: "kind must be 'status' or 'change'" }
  const rawInterval = input.interval_seconds ?? input.intervalSeconds ?? 300
  if (typeof rawInterval !== 'number' || !Number.isFinite(rawInterval)) return { value: {}, error: 'interval_seconds must be a number' }
  let name = ''
  if (typeof input.name === 'string' && input.name.trim()) {
    if (input.name.trim().length > 120) return { value: {}, error: 'name is too long (max 120 chars)' }
    name = input.name.trim()
  } else {
    name = new URL(url).hostname
  }
  const contactRaw = typeof input.contact === 'string' ? input.contact.trim() : ''
  if (contactRaw.length > 120) return { value: {}, error: 'contact is too long (max 120 chars)' }
  const contactUrl = contactRaw ? validHttpUrl(contactRaw) : null
  return {
    value: {
      name: '[beta] ' + name,
      url,
      kind,
      intervalSeconds: Math.min(86400, Math.max(300, Math.round(rawInterval))),
      enabled: true,
      alertUrl: contactUrl ?? '',
      ...(contactRaw ? { contact: contactRaw } : {}),
    },
  }
}

const betaHits = new Map()
function checkBetaRateLimit(key, now = Date.now()) {
  const windowStart = now - 3600000
  const hits = (betaHits.get(key) ?? []).filter((t) => t > windowStart)
  if (hits.length >= 5) { betaHits.set(key, hits); return false }
  hits.push(now)
  betaHits.set(key, hits)
  return true
}

async function listWatchRecords() { const d = await readWatches(); return [...d.watches].reverse() }
async function getWatchById(id) { const d = await readWatches(); return d.watches.find((w) => w.id === id) ?? null }
async function createWatchRecord(input) {
  const now = new Date().toISOString()
  const w = {
    id: `watch_${randomUUID()}`, name: input.name, url: input.url, kind: input.kind,
    intervalSeconds: input.intervalSeconds, enabled: input.enabled, alertUrl: input.alertUrl,
    ...(input.contact ? { contact: input.contact } : {}),
    createdAt: now, updatedAt: now, nextCheckAt: now, lastCheckedAt: null,
    lastStatusCode: null, lastHash: null, lastState: 'unknown', lastChangeAt: null,
    lastError: null, lastDurationMs: null, consecutiveFailures: 0, events: []
  }
  await mutateWatches((d) => { d.watches.push(w) })
  return w
}
async function updateWatchRecord(id, patch) {
  return mutateWatches((d) => {
    const w = d.watches.find((x) => x.id === id)
    if (!w) return null
    const now = new Date(), wasEnabled = w.enabled
    if (patch.name !== undefined) w.name = patch.name
    if (patch.url !== undefined) w.url = patch.url
    if (patch.kind !== undefined) w.kind = patch.kind
    if (patch.alertUrl !== undefined) w.alertUrl = patch.alertUrl
    if (patch.intervalSeconds !== undefined) w.intervalSeconds = patch.intervalSeconds
    if (patch.enabled !== undefined) w.enabled = patch.enabled
    w.updatedAt = now.toISOString()
    if (w.enabled && (!wasEnabled || patch.intervalSeconds !== undefined)) w.nextCheckAt = now.toISOString()
    return { ...w }
  })
}
async function deleteWatchRecord(id) {
  return mutateWatches((d) => { const b = d.watches.length; d.watches = d.watches.filter((w) => w.id !== id); return d.watches.length !== b })
}
async function recordWatchOutcome(id, outcome) {
  return mutateWatches((d) => {
    const w = d.watches.find((x) => x.id === id)
    if (!w) return null
    w.lastCheckedAt = outcome.checkedAt
    w.lastStatusCode = outcome.statusCode
    if (outcome.hash !== null) w.lastHash = outcome.hash
    w.lastState = outcome.state
    w.lastError = outcome.error
    w.lastDurationMs = outcome.durationMs
    w.consecutiveFailures = outcome.healthy ? 0 : w.consecutiveFailures + 1
    w.updatedAt = outcome.checkedAt
    w.nextCheckAt = new Date(Date.parse(outcome.checkedAt) + w.intervalSeconds * 1000).toISOString()
    if (outcome.eventType === 'changed') w.lastChangeAt = outcome.checkedAt
    if (outcome.eventType) w.events.unshift({ at: outcome.checkedAt, type: outcome.eventType, message: outcome.message, statusCode: outcome.statusCode })
    if (outcome.alertError) w.events.unshift({ at: outcome.checkedAt, type: 'alert_failed', message: 'Alert failed: ' + outcome.alertError, statusCode: outcome.statusCode })
    w.events = w.events.slice(0, WATCH_MAX_EVENTS)
    return { ...w }
  })
}
async function dueWatches(now = new Date()) { const d = await readWatches(); return d.watches.filter((w) => w.enabled && Date.parse(w.nextCheckAt) <= now.getTime()) }

function truncateWatchText(text, max = 500) { return text.length > max ? text.slice(0, max) + '…' : text }
function normalizeForHash(html) {
  return html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'").replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim().toLowerCase()
}
async function fetchWatchRecord(watch) {
  const started = Date.now(), checkedAt = new Date(started).toISOString()
  try {
    const res = await fetch(watch.url, { headers: { 'user-agent': 'AI-Helper-Watchtower/0.1' }, redirect: 'follow', signal: AbortSignal.timeout(WATCH_CHECK_TIMEOUT_MS) })
    const buffer = Buffer.from(await res.arrayBuffer()).subarray(0, WATCH_MAX_BODY_BYTES)
    const hash = watch.kind === 'change' ? createHash('sha256').update(normalizeForHash(buffer.toString('utf-8'))).digest('hex') : null
    return { statusCode: res.status, hash, healthy: res.status >= 200 && res.status < 400, error: null, durationMs: Date.now() - started, checkedAt }
  } catch (err) {
    return { statusCode: null, hash: null, healthy: false, error: truncateWatchText(err instanceof Error ? err.message : String(err)), durationMs: Date.now() - started, checkedAt }
  }
}
async function sendWatchAlert(watch, event, message, outcome) {
  if (!watch.alertUrl) return null
  const payload = { source: 'ai-helper-watchtower', event, message, content: '[Watchtower] ' + message,
    watch: { id: watch.id, name: watch.name, url: watch.url, kind: watch.kind },
    statusCode: outcome.statusCode, checkedAt: outcome.checkedAt, durationMs: outcome.durationMs }
  try {
    const res = await fetch(watch.alertUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(WATCH_ALERT_TIMEOUT_MS) })
    if (!res.ok) return truncateWatchText('Webhook HTTP ' + res.status, 200)
    return null
  } catch (err) { return truncateWatchText(err instanceof Error ? err.message : String(err), 200) }
}
const watchInFlight = new Set()
async function runWatchCheck(id) {
  const watch = await getWatchById(id)
  if (!watch) return null
  if (watchInFlight.has(id)) return watch
  watchInFlight.add(id)
  try {
    const outcome = await fetchWatchRecord(watch)
    const baseline = watch.lastCheckedAt === null
    let eventType = null, message = ''
    if (outcome.error) {
      if (watch.lastState === 'down') { eventType = 'check_failed'; message = watch.name + ' still unreachable: ' + outcome.error }
      else { eventType = 'down'; message = watch.name + ' is down: ' + outcome.error }
    } else if (!outcome.healthy) {
      if (watch.lastState !== 'down') { eventType = 'down'; message = watch.name + ' is down (HTTP ' + outcome.statusCode + ')' }
    } else if (watch.lastState === 'down') {
      eventType = 'recovered'; message = watch.name + ' recovered (HTTP ' + outcome.statusCode + ')'
    } else if (baseline) {
      eventType = 'baselined'; message = 'Baseline recorded for ' + watch.name + ' (HTTP ' + outcome.statusCode + ')'
    } else if (watch.kind === 'change' && watch.lastHash && outcome.hash && outcome.hash !== watch.lastHash) {
      eventType = 'changed'; message = watch.name + ' content changed (HTTP ' + outcome.statusCode + ')'
    }
    let alertError = null
    if (eventType !== null && eventType !== 'baselined' && eventType !== 'check_failed') {
      alertError = await sendWatchAlert(watch, eventType, message, outcome)
    }
    return await recordWatchOutcome(id, {
      checkedAt: outcome.checkedAt, statusCode: outcome.statusCode, hash: outcome.hash,
      healthy: outcome.healthy, error: outcome.error, durationMs: outcome.durationMs,
      state: outcome.healthy ? 'up' : 'down', eventType, message, alertError
    })
  } finally { watchInFlight.delete(id) }
}
const LAN_SCAN_INTERVAL_MS = Math.max(60, Number(process.env.AI_HELPER_LAN_SCAN_SECONDS || 21600)) * 1000
async function maybeScheduleLanScan() {
  if (process.env.AI_HELPER_LAN_SCAN_DISABLED === '1') return
  const nodeId = process.env.AI_HELPER_LAN_NODE_ID || null
  const data = await readHub()
  const last = [...data.tasks].reverse().find((t) => t.intent === 'lan_scan' && (!nodeId || t.node_id === nodeId || t.assignedNodeId === nodeId))
  if (last && Date.now() - Date.parse(last.createdAt) < LAN_SCAN_INTERVAL_MS) return
  const t = {
    id: `task_${randomUUID()}`, command: 'intent:lan_scan', intent: 'lan_scan', timeout_seconds: 180,
    requires: [], node_id: nodeId, status: 'queued', createdAt: new Date().toISOString(),
    assignedNodeId: null, assignedAt: null, finishedAt: null,
  }
  await mutate((d) => { d.tasks.push(t) })
}
let watchTimer = null, watchSchedulerRunning = false
async function runDueWatchChecks() {
  if (watchSchedulerRunning) return
  watchSchedulerRunning = true
  try { const d = await readWatches(); const now = Date.now(); for (const w of d.watches) { if (w.enabled && Date.parse(w.nextCheckAt) <= now) { try { await runWatchCheck(w.id) } catch (e) { console.error('[watchtower] check failed', w.id, e) } } } try { await maybeScheduleLanScan() } catch (e) { console.error('[watchtower] lan scan scheduling failed', e) } } finally { watchSchedulerRunning = false }
}
function startWatchScheduler() {
  if (watchTimer) return
  watchTimer = setInterval(() => { runDueWatchChecks().catch((e) => console.error('[watchtower] tick failed', e)) }, WATCH_TICK_MS)
  watchTimer.unref?.()
  setTimeout(() => { runDueWatchChecks().catch((e) => console.error('[watchtower] initial tick failed', e)) }, 500).unref?.()
}

// Assistant chat — one consistent model (OpenRouter free by default),
// persona + memory injected every turn, history persisted as JSONL.
function assistantConfig() {
  const endpoint = (process.env.AI_HELPER_MODEL_ENDPOINT || 'https://openrouter.ai/api/v1').replace(/\/+$/, '')
  const modelName = process.env.AI_HELPER_MODEL_NAME || 'meta/muse-ember-1.1:free'
  const apiKey = process.env.AI_HELPER_OPENROUTER_KEY || ''
  const isLocal = endpoint.includes('localhost') || endpoint.includes('127.0.0.1')
  return { endpoint, modelName, apiKey, isLocal }
}
async function readTextFile(filePath) { try { return await readFile(filePath, 'utf-8') } catch { return '' } }
async function loadAssistantPersona() {
  const [core, goals] = await Promise.all([
    readTextFile(path.join(ASSISTANT_PERSONA_DIR, 'core.md')),
    readTextFile(path.join(ASSISTANT_PERSONA_DIR, 'goals.md')),
  ])
  return [core, goals].filter(Boolean).join('\n\n')
}
async function loadAssistantMemory() {
  const log = await readTextFile(path.join(ASSISTANT_MEMORY_DIR, 'log.md'))
  return log.length > 20000 ? log.slice(-20000) : log
}
async function appendChatEntry(entry) {
  try {
    await mkdir(ASSISTANT_MEMORY_DIR, { recursive: true })
    await appendFile(CHAT_HISTORY_FILE, JSON.stringify(entry) + '\n')
    await appendFile(path.join(ASSISTANT_MEMORY_DIR, 'log.md'), '\n## [chat] ' + entry.timestamp + '\n- User: ' + entry.user.slice(0, 300) + '\n- Assistant: ' + entry.assistant.slice(0, 300) + '\n')
  } catch (err) { console.error('[assistant/chat] persistence warning:', err) }
}
async function readChatHistory() {
  const raw = await readTextFile(CHAT_HISTORY_FILE)
  if (!raw.trim()) return []
  return raw.trim().split('\n').map((line) => { try { return JSON.parse(line) } catch { return null } }).filter(Boolean)
}

function getBearerToken(req) {
  const auth = req.headers.authorization ?? ''
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim()
  return (req.headers['x-hub-token'] ?? '').trim()
}
function requireAdmin(req) {
  const expected = process.env.AI_HELPER_HUB_TOKEN
  if (!expected) return true
  return getBearerToken(req) === expected
}
function httpError(status, message) { const e = new Error(message); e.status = status; return e }
function sendJson(res, status, obj) { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)) }
async function readBody(req) {
  const chunks = []; let size = 0
  for await (const chunk of req) { size += chunk.length; if (size > MAX_BODY_BYTES) throw httpError(413, 'body too large'); chunks.push(chunk) }
  const raw = Buffer.concat(chunks).toString('utf-8').trim()
  if (!raw) return {}
  try { return JSON.parse(raw) } catch { throw httpError(400, 'Invalid JSON') }
}
async function requireNode(req) {
  const node = await findNodeByToken(getBearerToken(req))
  if (!node) throw httpError(401, 'Invalid node token')
  return node
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost')
  const route = `${req.method} ${url.pathname}`

  if (route === 'GET /') {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    return res.end(await readPage('dashboard'))
  }
  if (route === 'GET /terminal') {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    return res.end(await readPage('terminal'))
  }
  if (route === 'GET /nodes') {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    return res.end(await readPage('nodes'))
  }
  if (route === 'GET /watchtower') {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    return res.end(await readPage('watchtower'))
  }
  if (route === 'GET /config') {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    return res.end(await readPage('config'))
  }
  if (route === 'GET /logs') {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    return res.end(await readPage('logs'))
  }
  if (route === 'GET /assistant') {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    return res.end(await readPage('assistant'))
  }
  if (route === 'GET /health') return sendJson(res, 200, { success: true, message: 'ok', hub: 'micro' })

  if (route === 'POST /api/nodes') {
    const body = await readBody(req)
    const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 80) : ''
    const { node, token } = await createNode(name)
    return sendJson(res, 201, { node: toPublicNode(node), token, message: 'Save this token now. It will not be shown again.' })
  }
  if (route === 'GET /api/nodes') {
    requireAdmin(req)
    return sendJson(res, 200, { nodes: (await readHub()).nodes.map(toPublicNode) })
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
    const d = await readHub()
    const fresh = d.nodes.find((n) => n.id === node.id) ?? node
    const t = await claimNextTask(fresh)
    return sendJson(res, 200, { task: t })
  }
  if (route === 'POST /api/nodes/tasks/result') {
    const node = await requireNode(req)
    const body = await readBody(req)
    if (typeof body?.id !== 'string' || !body.id) throw httpError(400, 'id required')
    if (body.status !== 'success' && body.status !== 'fail') throw httpError(400, "status must be 'success' or 'fail'")
    const t = await reportTaskResult(node.id, {
      id: body.id, status: body.status,
      exit_code: typeof body.exit_code === 'number' ? body.exit_code : -1,
      stdout: typeof body.stdout === 'string' ? body.stdout : '',
      stderr: typeof body.stderr === 'string' ? body.stderr : '',
      duration_ms: typeof body.duration_ms === 'number' ? body.duration_ms : 0
    })
    if (!t) throw httpError(409, 'Task not found, running, or not assigned')
    return sendJson(res, 200, { ok: true, task: t })
  }
  if (route === 'GET /api/tasks') {
    requireAdmin(req)
    const d = await readHub()
    return sendJson(res, 200, { tasks: [...d.tasks].reverse().slice(0, 200) })
  }
  if (route === 'POST /api/tasks') {
    requireAdmin(req)
    const body = await readBody(req)
    const intent = typeof body?.intent === 'string' && /^[a-z][a-z_]*$/.test(body.intent) && body.intent.length <= 40 ? body.intent : undefined
    if (body?.intent !== undefined && !intent) throw httpError(400, 'intent must match ^[a-z][a-z_]*$ (max 40 chars)')
    let intentParams
    if (body?.params !== undefined) {
      if (typeof body.params !== 'object' || body.params === null || Array.isArray(body.params)) throw httpError(400, 'params must be an object of strings')
      const entries = Object.entries(body.params)
      if (entries.length > 8) throw httpError(400, 'params allows at most 8 entries')
      intentParams = {}
      for (const [key, value] of entries) {
        if (!/^[a-z_]+$/.test(key) || typeof value !== 'string' || value.length > 500) throw httpError(400, 'params keys must match ^[a-z_]+$ and values be strings <= 500 chars')
        intentParams[key] = value
      }
    }
    if (!intent && (typeof body?.command !== 'string' || !body.command.trim())) throw httpError(400, 'command or intent required')
    if (typeof body?.command === 'string' && body.command.length > 4000) throw httpError(400, 'command too long')
    const requires = Array.isArray(body.requires) ? body.requires.filter((c) => typeof c === 'string' && /^[A-Za-z0-9._-]+$/.test(c)) : []
    const nodeId = typeof body.node_id === 'string' && body.node_id ? body.node_id : null
    if (nodeId) { const d = await readHub(); if (!d.nodes.some((n) => n.id === nodeId)) throw httpError(404, 'Node not found: ' + nodeId) }
    const timeout = typeof body.timeout_seconds === 'number' ? Math.min(600, Math.max(1, Math.floor(body.timeout_seconds))) : 30
    const t = {
      id: `task_${randomUUID()}`, command: intent ? `intent:${intent}` : body.command.trim(),
      ...(intent ? { intent } : {}),
      ...(intentParams && Object.keys(intentParams).length > 0 ? { params: intentParams } : {}),
      timeout_seconds: timeout,
      ...(typeof body.step_id === 'string' ? { step_id: body.step_id } : {}),
      ...(typeof body.project_id === 'string' ? { project_id: body.project_id } : {}),
      requires, node_id: nodeId, status: 'queued', createdAt: new Date().toISOString(),
      assignedNodeId: null, assignedAt: null, finishedAt: null
    }
    await mutate((d) => { d.tasks.push(t) })
    return sendJson(res, 201, { task: t })
  }
  if (route === 'GET /api/assistant/chat/history') {
    if (!requireAdmin(req)) throw httpError(401, 'Admin token required')
    const cfg = assistantConfig()
    const all = await readChatHistory()
    const byConv = new Map()
    for (const m of all) { const arr = byConv.get(m.conversationId) ?? []; arr.push(m); byConv.set(m.conversationId, arr) }
    const sorted = [...byConv.entries()].sort((a, b) => new Date(b[1][b[1].length - 1].timestamp) - new Date(a[1][a[1].length - 1].timestamp))
    const [latestId, latestMsgs] = sorted[0] ?? [null, []]
    latestMsgs.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp))
    return sendJson(res, 200, { messages: latestMsgs, conversationId: latestId, model: cfg.modelName, endpoint: cfg.isLocal ? 'local' : 'openrouter' })
  }
  if (route === 'POST /api/assistant/chat') {
    if (!requireAdmin(req)) throw httpError(401, 'Admin token required')
    const body = await readBody(req)
    const message = typeof body?.message === 'string' ? body.message.trim() : ''
    if (!message) throw httpError(400, 'message is required')
    if (message.length > 8000) throw httpError(400, 'message too long (max 8000 chars)')
    const conversationId = typeof body?.conversationId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(body.conversationId) ? body.conversationId : randomUUID()
    const [persona, memory] = await Promise.all([loadAssistantPersona(), loadAssistantMemory()])
    const cfg = assistantConfig()
    const systemPrompt = 'You are a personal AI assistant running on the user\'s own hardware.\n\n' + persona + '\n\n## Memory (recent context)\n' + (memory ? '---BEGIN MEMORY---\n' + memory + '\n---END MEMORY---' : '(No memory yet — this is a fresh start.)') + '\n\n## Instructions\n- Answer directly and concisely. One line when one line will do. Bullet lists over walls of prose.\n- If a command or file edit is needed, say exactly what — the user runs it via the hub.\n- Be honest about limitations. Say "don't know" when you don't know. Never confabulate.\n- Tone: direct, friendly, a little wry. No corporate filler.'
    const messages = [{ role: 'system', content: systemPrompt }, { role: 'user', content: message }]
    let responseText
    try {
      const headers = { 'Content-Type': 'application/json' }
      if (!cfg.isLocal) { headers['HTTP-Referer'] = 'http://localhost:13000'; headers['X-Title'] = 'AI Helper Assistant' }
      if (cfg.apiKey) headers['Authorization'] = 'Bearer ' + cfg.apiKey
      const modelRes = await fetch(cfg.endpoint + '/chat/completions', {
        method: 'POST', headers,
        body: JSON.stringify({ model: cfg.modelName, messages, temperature: 0.7, max_tokens: 1024 }),
        signal: AbortSignal.timeout(60000),
      })
      if (!modelRes.ok) throw httpError(502, 'Model endpoint returned ' + modelRes.status + ': ' + (await modelRes.text()).slice(0, 300))
      const data = await modelRes.json()
      responseText = data.choices?.[0]?.message?.content || 'No response from model.'
    } catch (err) {
      if (err && err.status) throw err
      throw httpError(502, err instanceof Error ? err.message : 'Model request failed')
    }
    const entry = { id: 'chat_' + randomUUID(), conversationId, timestamp: new Date().toISOString(), user: message, assistant: responseText, model: cfg.modelName, endpoint: cfg.isLocal ? 'local' : 'openrouter' }
    await appendChatEntry(entry)
    return sendJson(res, 200, { ...entry, status: 'success' })
  }
  if (route === 'GET /api/watchtower') {
    requireAdmin(req)
    startWatchScheduler()
    return sendJson(res, 200, { watches: await listWatchRecords() })
  }
  if (route === 'POST /api/watchtower/request') {
    const forwarded = (req.headers['x-forwarded-for'] ?? '').split(',')[0].trim()
    const clientKey = forwarded || req.headers['x-real-ip'] || 'unknown'
    if (!checkBetaRateLimit(clientKey)) throw httpError(429, 'Beta rate limit reached — try again in an hour')
    const body = await readBody(req)
    const { value, error } = normalizeBetaRequest(body)
    if (error) throw httpError(400, error)
    const existingBeta = (await listWatchRecords()).filter((w) => w.contact !== undefined).length
    if (existingBeta >= 100) throw httpError(429, 'Beta is full right now — check back soon')
    const w = await createWatchRecord({ name: value.name, url: value.url, kind: value.kind ?? 'status', intervalSeconds: value.intervalSeconds ?? 300, enabled: true, alertUrl: value.alertUrl ?? '', contact: value.contact })
    startWatchScheduler()
    runWatchCheck(w.id).catch((e) => console.error('[watchtower] beta initial check failed', e))
    return sendJson(res, 201, { watch: w })
  }
  if (route === 'POST /api/watchtower') {
    requireAdmin(req)
    const body = await readBody(req)
    const { value, error } = normalizeWatchInput(body)
    if (error) throw httpError(400, error)
    const w = await createWatchRecord({ name: value.name, url: value.url, kind: value.kind ?? 'status', intervalSeconds: value.intervalSeconds ?? 300, enabled: value.enabled ?? true, alertUrl: value.alertUrl ?? '' })
    startWatchScheduler()
    runWatchCheck(w.id).catch((e) => console.error('[watchtower] initial check failed', e))
    return sendJson(res, 201, { watch: w })
  }
  const wm = url.pathname.match(/^\/api\/watchtower\/([^/]+)(\/(check))?$/)
  if (wm) {
    requireAdmin(req)
    const wid = decodeURIComponent(wm[1])
    const isCheck = wm[2] === '/check'
    if (req.method === 'GET' && !isCheck) {
      startWatchScheduler()
      const w = await getWatchById(wid)
      if (!w) throw httpError(404, 'Watch not found')
      return sendJson(res, 200, { watch: w })
    }
    if (req.method === 'PATCH' && !isCheck) {
      const body = await readBody(req)
      const { value, error } = normalizeWatchInput(body, true)
      if (error) throw httpError(400, error)
      if (Object.keys(value).length === 0) throw httpError(400, 'No fields')
      const w = await updateWatchRecord(wid, value)
      if (!w) throw httpError(404, 'Watch not found')
      startWatchScheduler()
      return sendJson(res, 200, { watch: w })
    }
    if (req.method === 'DELETE' && !isCheck) {
      const removed = await deleteWatchRecord(wid)
      if (!removed) throw httpError(404, 'Watch not found')
      return sendJson(res, 200, { ok: true })
    }
    if (req.method === 'POST' && isCheck) {
      startWatchScheduler()
      const w = await runWatchCheck(wid)
      if (!w) throw httpError(404, 'Watch not found')
      return sendJson(res, 200, { watch: w })
    }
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
  isMain = !!process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
} catch { isMain = false }
if (isMain) {
  startWatchScheduler()
  server.listen(PORT, '0.0.0.0', () => {
    console.log('[micro-hub] AI Helper hub listening on 0.0.0.0:' + PORT)
    console.log('[micro-hub] data file: ' + HUB_FILE)
    console.log('[micro-hub] admin token: ' + (process.env.AI_HELPER_HUB_TOKEN ? 'SET' : 'unset (trusted-local)'))
  })
  const shutdown = () => server.close(() => process.exit(0))
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
export { server }
