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
const WATCH_FILE = process.env.AI_HELPER_WATCH_FILE || path.join(homedir(), 'ai-helper', 'watchtower.json')
const ONLINE_WINDOW_MS = 60_000
const MAX_OUTPUT_CHARS = 20_000
const MAX_BODY_BYTES = 1024 * 1024

const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>AI Helper — Chameleon Hub</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0a0a0a; color: #e8ffe8; margin: 0; }
  .container { max-width: 600px; margin: 0 auto; padding: 16px; }
  h1 { color: #33ff33; font-size: 20px; margin-bottom: 16px; letter-spacing: 0.05em; }
  .card { background: #111; border: 1px solid rgba(51,255,51,0.18); border-radius: 8px; padding: 16px; margin-bottom: 16px; }
  .card h2 { color: #33ff33; font-size: 15px; margin-bottom: 12px; text-transform: uppercase; letter-spacing: 0.03em; }
  .btn { display: inline-block; background: #181818; border: 1px solid #33ff33; color: #33ff33; padding: 10px 16px; margin: 4px 4px 4px 0; text-decoration: none; border-radius: 4px; font-size: 13px; font-family: inherit; cursor: pointer; }
  .btn:hover { background: rgba(51,255,51,0.06); }
  .btn.secondary { border-color: #ffb000; color: #ffb000; }
  .btn.secondary:hover { background: rgba(255,176,0,0.06); }
  .btn.danger { border-color: #ff4444; color: #ff4444; }
  .input { width: 100%; background: #181818; border: 1px solid rgba(51,255,51,0.18); color: #33ff33; padding: 10px; border-radius: 4px; font-family: inherit; font-size: 13px; margin-bottom: 10px; }
  .label { color: #4a7a4a; font-size: 11px; margin-bottom: 6px; text-transform: uppercase; letter-spacing: 0.03em; }
  .status { font-size: 12px; color: #4a7a4a; margin-bottom: 10px; }
  .status .val { color: #33ff33; font-weight: 700; }
  .section { margin-top: 20px; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 4px; font-size: 11px; font-weight: 700; }
  .badge.up { background: rgba(51,255,51,0.12); color: #33ff33; border: 1px solid rgba(51,255,51,0.3); }
  .badge.down { background: rgba(255,68,68,0.12); color: #ff4444; border: 1px solid rgba(255,68,68,0.3); }
  .badge.unknown { background: rgba(255,176,0,0.12); color: #ffb000; border: 1px solid rgba(255,176,0,0.3); }
  ul { list-style: none; padding: 0; }
  li { padding: 8px 0; border-bottom: 1px solid rgba(51,255,51,0.08); font-size: 13px; }
  li:last-child { border-bottom: none; }
  .mono { font-family: 'Courier New', monospace; font-size: 11px; color: #4a7a4a; }
  footer { margin-top: 30px; padding-top: 16px; border-top: 1px solid rgba(51,255,51,0.18); color: #4a7a4a; font-size: 11px; }
</style>
</head>
<body>
<div class="container">
  <h1>[<>] AI HELPER — CHAMELEON HUB</h1>
  <div class="status">Personal on-device automation · <span class="val">ONLINE</span></div>

  <div class="card section">
    <h2>Quick Actions</h2>
    <a href="/terminal" class="btn">[#>] Terminal</a>
    <a href="/nodes" class="btn">Nodes</a>
    <a href="/watchtower" class="btn">Watchtower</a>
    <a href="/config" class="btn secondary">Config</a>
    <a href="/logs" class="btn secondary">Logs</a>
  </div>

  <div class="card section">
    <h2>Queue a Task</h2>
    <label class="label">Command</label>
    <input type="text" id="taskCmd" class="input" placeholder="e.g. df -h">
    <label class="label">Timeout (seconds)</label>
    <input type="number" id="taskTimeout" class="input" value="30">
    <label class="label">Requires (comma list)</label>
    <input type="text" id="taskRequires" class="input" placeholder="e.g. sh, adb">
    <button class="btn" onclick="queueTask()">Queue Task</button>
    <div id="taskResult" class="status" style="margin-top:10px;"></div>
  </div>

  <div class="card section">
    <h2>Watchtower</h2>
    <label class="label">URL to Watch</label>
    <input type="text" id="watchUrl" class="input" placeholder="https://example.com">
    <label class="label">Type</label>
    <select id="watchKind" class="input" style="padding:6px; background:#181818; color:#33ff33; border:1px solid rgba(51,255,51,0.18);">
      <option value="status">Status (up/down)</option>
      <option value="change">Status + content changes</option>
    </select>
    <label class="label">Interval (seconds)</label>
    <input type="number" id="watchInterval" class="input" value="60">
    <label class="label">Alert Webhook (optional)</label>
    <input type="text" id="watchAlert" class="input" placeholder="https://hooks.slack.com/...">
    <button class="btn" onclick="createWatch()">Start Watching</button>
    <div id="watchResult" class="status" style="margin-top:10px;"></div>
  </div>

  <div class="card section">
    <h2>API Endpoints</h2>
    <ul>
      <li><span class="mono">POST</span> /api/nodes — register a device</li>
      <li><span class="mono">GET</span> /api/nodes — list nodes</li>
      <li><span class="mono">GET/POST</span> /api/tasks — task queue</li>
      <li><span class="mono">GET/POST</span> /api/watchtower — website watches</li>
      <li><span class="mono">POST</span> /api/watchtower/:id/check — run check now</li>
    </ul>
  </div>

  <footer>
    AI Helper — Personal on-device automation · No root · No cloud · Your data, your files
  </footer>
</div>

<script>
async function queueTask() {
  const cmd = document.getElementById('taskCmd').value.trim()
  const timeout = document.getElementById('taskTimeout').value || 30
  const requires = document.getElementById('taskRequires').value.trim()
  if (!cmd) { document.getElementById('taskResult').textContent = 'Enter a command first'; return }
  const body = { command: cmd, timeout_seconds: parseInt(timeout), requires: requires ? requires.split(',').map(s=>s.trim()).filter(Boolean) : [] }
  const res = await fetch('/api/tasks', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) })
  const json = await res.json()
  document.getElementById('taskResult').textContent = json.task ? 'Queued: ' + json.task.id + ' (refresh page to see result)' : (json.error || 'Error')
}

async function createWatch() {
  const url = document.getElementById('watchUrl').value.trim()
  const kind = document.getElementById('watchKind').value
  const interval = document.getElementById('watchInterval').value || 60
  const alert = document.getElementById('watchAlert').value.trim()
  if (!url) { document.getElementById('watchResult').textContent = 'Enter a URL first'; return }
  const body = { name: url, url, kind, interval_seconds: parseInt(interval), alert_url: alert, enabled: true }
  const res = await fetch('/api/watchtower', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) })
  const json = await res.json()
  document.getElementById('watchResult').textContent = json.task ? 'Watch queued' : (json.watch ? 'Watch created: ' + json.watch.id : (json.error || 'Error'))
}
</script>
</body>
</html>`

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

// ── Watchtower (mirrors lib/watch-store.ts + lib/watch-checker.ts) ──
const WATCH_MAX_EVENTS = 20
const WATCH_CHECK_TIMEOUT_MS = 15_000
const WATCH_ALERT_TIMEOUT_MS = 10_000
const WATCH_MAX_BODY_BYTES = 1_000_000
const WATCH_TICK_MS = 15_000

async function readWatches() {
  try {
    const parsed = JSON.parse(await readFile(WATCH_FILE, 'utf-8'))
    return { watches: Array.isArray(parsed.watches) ? parsed.watches : [] }
  } catch {
    return { watches: [] }
  }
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
  try {
    const url = new URL(raw.trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.toString()
  } catch {
    return null
  }
}

function normalizeWatchInput(body, partial = false) {
  const input = body && typeof body === 'object' ? body : {}
  const value = {}
  if (!partial || input.name !== undefined) {
    if (typeof input.name !== 'string' || !input.name.trim()) return { value, error: 'name is required' }
    if (input.name.trim().length > 120) return { value, error: 'name is too long (max 120 chars)' }
    value.name = input.name.trim()
  }
  if (!partial || input.url !== undefined) {
    const url = validHttpUrl(input.url)
    if (!url) return { value, error: 'url must be a valid http(s) URL' }
    if (url.length > 2048) return { value, error: 'url is too long (max 2048 chars)' }
    value.url = url
  }
  if (!partial || input.kind !== undefined) {
    const kind = input.kind ?? 'status'
    if (kind !== 'status' && kind !== 'change') return { value, error: "kind must be 'status' or 'change'" }
    value.kind = kind
  }
  if (!partial || input.interval_seconds !== undefined || input.intervalSeconds !== undefined) {
    const raw = input.interval_seconds ?? input.intervalSeconds ?? 300
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return { value, error: 'interval_seconds must be a number' }
    value.intervalSeconds = Math.min(86400, Math.max(60, Math.round(raw)))
  }
  if (!partial || input.alert_url !== undefined || input.alertUrl !== undefined) {
    const raw = input.alert_url ?? input.alertUrl ?? ''
    if (raw === '') {
      value.alertUrl = ''
    } else {
      const url = validHttpUrl(raw)
      if (!url) return { value, error: 'alert_url must be a valid http(s) URL (or empty)' }
      if (url.length > 2048) return { value, error: 'alert_url is too long (max 2048 chars)' }
      value.alertUrl = url
    }
  }
  if (!partial || input.enabled !== undefined) {
    value.enabled = typeof input.enabled === 'boolean' ? input.enabled : true
  }
  return { value }
}

async function listWatchRecords() {
  const data = await readWatches()
  return [...data.watches].reverse()
}

async function getWatchById(id) {
  const data = await readWatches()
  return data.watches.find((w) => w.id === id) ?? null
}

async function createWatchRecord(input) {
  const now = new Date().toISOString()
  const watch = {
    id: `watch_${randomUUID()}`,
    name: input.name,
    url: input.url,
    kind: input.kind,
    intervalSeconds: input.intervalSeconds,
    enabled: input.enabled,
    alertUrl: input.alertUrl,
    createdAt: now,
    updatedAt: now,
    nextCheckAt: now,
    lastCheckedAt: null,
    lastStatusCode: null,
    lastHash: null,
    lastState: 'unknown',
    lastChangeAt: null,
    lastError: null,
    lastDurationMs: null,
    consecutiveFailures: 0,
    events: [],
  }
  await mutateWatches((data) => { data.watches.push(watch) })
  return watch
}

async function updateWatchRecord(id, patch) {
  return mutateWatches((data) => {
    const watch = data.watches.find((w) => w.id === id)
    if (!watch) return null
    const now = new Date()
    const wasEnabled = watch.enabled
    if (patch.name !== undefined) watch.name = patch.name
    if (patch.url !== undefined) watch.url = patch.url
    if (patch.kind !== undefined) watch.kind = patch.kind
    if (patch.alertUrl !== undefined) watch.alertUrl = patch.alertUrl
    if (patch.intervalSeconds !== undefined) watch.intervalSeconds = patch.intervalSeconds
    if (patch.enabled !== undefined) watch.enabled = patch.enabled
    watch.updatedAt = now.toISOString()
    if (watch.enabled && (!wasEnabled || patch.intervalSeconds !== undefined)) watch.nextCheckAt = now.toISOString()
    return { ...watch, events: [...watch.events] }
  })
}

async function deleteWatchRecord(id) {
  return mutateWatches((data) => {
    const before = data.watches.length
    data.watches = data.watches.filter((w) => w.id !== id)
    return data.watches.length !== before
  })
}

async function recordWatchOutcome(id, outcome) {
  return mutateWatches((data) => {
    const watch = data.watches.find((w) => w.id === id)
    if (!watch) return null
    watch.lastCheckedAt = outcome.checkedAt
    watch.lastStatusCode = outcome.statusCode
    if (outcome.hash !== null) watch.lastHash = outcome.hash
    watch.lastState = outcome.state
    watch.lastError = outcome.error
    watch.lastDurationMs = outcome.durationMs
    watch.consecutiveFailures = outcome.healthy ? 0 : watch.consecutiveFailures + 1
    watch.updatedAt = outcome.checkedAt
    watch.nextCheckAt = new Date(Date.parse(outcome.checkedAt) + watch.intervalSeconds * 1000).toISOString()
    if (outcome.eventType === 'changed') watch.lastChangeAt = outcome.checkedAt
    if (outcome.eventType) {
      watch.events.unshift({ at: outcome.checkedAt, type: outcome.eventType, message: outcome.message, statusCode: outcome.statusCode })
    }
    if (outcome.alertError) {
      watch.events.unshift({ at: outcome.checkedAt, type: 'alert_failed', message: `Alert delivery failed: ${outcome.alertError}`, statusCode: outcome.statusCode })
    }
    watch.events = watch.events.slice(0, WATCH_MAX_EVENTS)
    return { ...watch, events: [...watch.events] }
  })
}

function truncateWatchText(text, max = 500) {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function normalizeForHash(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

async function fetchWatchRecord(watch) {
  const started = Date.now()
  const checkedAt = new Date(started).toISOString()
  try {
    const res = await fetch(watch.url, {
      headers: { 'user-agent': 'AI-Helper-Watchtower/0.1' },
      redirect: 'follow',
      signal: AbortSignal.timeout(WATCH_CHECK_TIMEOUT_MS),
    })
    const buffer = Buffer.from(await res.arrayBuffer()).subarray(0, WATCH_MAX_BODY_BYTES)
    const hash = watch.kind === 'change' ? createHash('sha256').update(normalizeForHash(buffer.toString('utf-8'))).digest('hex') : null
    return { statusCode: res.status, hash, healthy: res.status >= 200 && res.status < 400, error: null, durationMs: Date.now() - started, checkedAt }
  } catch (err) {
    return { statusCode: null, hash: null, healthy: false, error: truncateWatchText(err instanceof Error ? err.message : String(err)), durationMs: Date.now() - started, checkedAt }
  }
}

async function sendWatchAlert(watch, event, message, outcome) {
  if (!watch.alertUrl) return null
  const payload = {
    source: 'ai-helper-watchtower',
    event,
    message,
    content: `[Watchtower] ${message}`,
    watch: { id: watch.id, name: watch.name, url: watch.url, kind: watch.kind },
    statusCode: outcome.statusCode,
    checkedAt: outcome.checkedAt,
    durationMs: outcome.durationMs,
  }
  try {
    const res = await fetch(watch.alertUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(WATCH_ALERT_TIMEOUT_MS),
    })
    if (!res.ok) return truncateWatchText(`Webhook returned HTTP ${res.status}`, 200)
    return null
  } catch (err) {
    return truncateWatchText(err instanceof Error ? err.message : String(err), 200)
  }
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
    let eventType = null
    let message = ''
    if (outcome.error) {
      if (watch.lastState === 'down') {
        eventType = 'check_failed'
        message = `${watch.name} still unreachable: ${outcome.error}`
      } else {
        eventType = 'down'
        message = `${watch.name} is down: ${outcome.error}`
      }
    } else if (!outcome.healthy) {
      if (watch.lastState !== 'down') {
        eventType = 'down'
        message = `${watch.name} is down (HTTP ${outcome.statusCode})`
      }
    } else if (watch.lastState === 'down') {
      eventType = 'recovered'
      message = `${watch.name} recovered (HTTP ${outcome.statusCode})`
    } else if (baseline) {
      eventType = 'baselined'
      message = `Baseline recorded for ${watch.name} (HTTP ${outcome.statusCode})`
    } else if (watch.kind === 'change' && watch.lastHash && outcome.hash && outcome.hash !== watch.lastHash) {
      eventType = 'changed'
      message = `${watch.name} content changed (HTTP ${outcome.statusCode})`
    }
    const shouldAlert = eventType !== null && eventType !== 'baselined' && eventType !== 'check_failed'
    const alertError = shouldAlert ? await sendWatchAlert(watch, eventType, message, outcome) : null
    return await recordWatchOutcome(id, {
      checkedAt: outcome.checkedAt,
      statusCode: outcome.statusCode,
      hash: outcome.hash,
      healthy: outcome.healthy,
      error: outcome.error,
      durationMs: outcome.durationMs,
      state: outcome.healthy ? 'up' : 'down',
      eventType,
      message,
      alertError,
    })
  } finally {
    watchInFlight.delete(id)
  }
}

let watchTimer = null
let watchSchedulerRunning = false
async function runDueWatchChecks() {
  if (watchSchedulerRunning) return
  watchSchedulerRunning = true
  try {
    const data = await readWatches()
    const now = Date.now()
    for (const watch of data.watches) {
      if (watch.enabled && Date.parse(watch.nextCheckAt) <= now) {
        try { await runWatchCheck(watch.id) } catch (err) { console.error('[watchtower] scheduled check failed', watch.id, err) }
      }
    }
  } finally {
    watchSchedulerRunning = false
  }
}

function startWatchScheduler() {
  if (watchTimer) return
  watchTimer = setInterval(() => {
    runDueWatchChecks().catch((err) => console.error('[watchtower] scheduler tick failed', err))
  }, WATCH_TICK_MS)
  watchTimer.unref?.()
  setTimeout(() => {
    runDueWatchChecks().catch((err) => console.error('[watchtower] initial tick failed', err))
  }, 500).unref?.()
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
  console.log('[DEBUG route]', route, '| method:', req.method, '| pathname:', url.pathname)

  if (route === 'GET /') {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    return res.end(DASHBOARD_HTML)
  }
  if (route === 'GET /terminal') {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    return res.end(TERMINAL_HTML)
  }
  if (route === 'GET /nodes') {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    return res.end(NODES_HTML)
  }
  if (route === 'GET /watchtower') {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    return res.end(WATCHTOWER_HTML)
  }
  if (route === 'GET /config') {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    return res.end(CONFIG_HTML)
  }
  if (route === 'GET /logs') {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    return res.end(LOGS_HTML)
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

  if (route === 'GET /api/watchtower') {
    requireAdmin(req)
    startWatchScheduler()
    return sendJson(res, 200, { watches: await listWatchRecords() })
  }

  if (route === 'POST /api/watchtower') {
    requireAdmin(req)
    const body = await readBody(req)
    const { value, error } = normalizeWatchInput(body)
    if (error) throw httpError(400, error)
    const watch = await createWatchRecord({
      name: value.name,
      url: value.url,
      kind: value.kind ?? 'status',
      intervalSeconds: value.intervalSeconds ?? 300,
      enabled: value.enabled ?? true,
      alertUrl: value.alertUrl ?? '',
    })
    startWatchScheduler()
    runWatchCheck(watch.id).catch((err) => console.error('[watchtower] initial check failed', err))
    return sendJson(res, 201, { watch })
  }

  const watchMatch = url.pathname.match(/^\/api\/watchtower\/([^/]+)(\/(check))?$/)
  if (watchMatch) {
    requireAdmin(req)
    const watchId = decodeURIComponent(watchMatch[1])
    const isCheckRoute = watchMatch[2] === '/check'
    if (req.method === 'GET' && !isCheckRoute) {
      startWatchScheduler()
      const watch = await getWatchById(watchId)
      if (!watch) throw httpError(404, 'Watch not found')
      return sendJson(res, 200, { watch })
    }
    if (req.method === 'PATCH' && !isCheckRoute) {
      const body = await readBody(req)
      const { value, error } = normalizeWatchInput(body, true)
      if (error) throw httpError(400, error)
      if (Object.keys(value).length === 0) throw httpError(400, 'No updatable fields provided')
      const watch = await updateWatchRecord(watchId, value)
      if (!watch) throw httpError(404, 'Watch not found')
      startWatchScheduler()
      return sendJson(res, 200, { watch })
    }
    if (req.method === 'DELETE' && !isCheckRoute) {
      const removed = await deleteWatchRecord(watchId)
      if (!removed) throw httpError(404, 'Watch not found')
      return sendJson(res, 200, { ok: true })
    }
    if (req.method === 'POST' && isCheckRoute) {
      startWatchScheduler()
      const watch = await runWatchCheck(watchId)
      if (!watch) throw httpError(404, 'Watch not found')
      return sendJson(res, 200, { watch })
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
  // Compare realpaths: on Android /data/user/0/... aliases /data/data/...,
  // so a raw import.meta.url vs argv[1] string match can miss.
  isMain = !!process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
} catch { isMain = false }
if (isMain) {
  startWatchScheduler()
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
