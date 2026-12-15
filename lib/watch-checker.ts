// Watchtower checker + scheduler (Next.js side).
// The hub itself fetches watched URLs on an interval, compares status /
// content hash with the previous check, and posts to the watch's alert
// webhook only on transitions (down, recovered, changed) — never on every
// tick. The standalone micro-hub (hub/server.mjs) mirrors this logic.
import { createHash } from 'crypto'
import {
  dueWatches,
  getWatch,
  recordCheckOutcome,
  type CheckOutcome,
  type WatchEventType,
  type WatchRecord,
} from './watch-store'
import { createTask, listTasks } from './hub-store'

const CHECK_TIMEOUT_MS = 15_000
const ALERT_TIMEOUT_MS = 10_000
const MAX_BODY_BYTES = 1_000_000
const SCHEDULER_TICK_MS = 15_000
const LAN_SCAN_INTERVAL_MS = Math.max(60, Number(process.env.AI_HELPER_LAN_SCAN_SECONDS || 21600)) * 1000

interface FetchOutcome {
  statusCode: number | null
  hash: string | null
  healthy: boolean
  error: string | null
  durationMs: number
  checkedAt: string
}

function truncate(text: string, max = 500): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

export function normalizeForHash(html: string): string {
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

async function fetchWatch(watch: WatchRecord): Promise<FetchOutcome> {
  const started = Date.now()
  const checkedAt = new Date(started).toISOString()
  try {
    const res = await fetch(watch.url, {
      headers: { 'user-agent': 'AI-Helper-Watchtower/0.1' },
      redirect: 'follow',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    })
    const buffer = Buffer.from(await res.arrayBuffer()).subarray(0, MAX_BODY_BYTES)
    const hash = watch.kind === 'change'
      ? createHash('sha256').update(normalizeForHash(buffer.toString('utf-8'))).digest('hex')
      : null
    return {
      statusCode: res.status,
      hash,
      healthy: res.status >= 200 && res.status < 400,
      error: null,
      durationMs: Date.now() - started,
      checkedAt,
    }
  } catch (err) {
    return {
      statusCode: null,
      hash: null,
      healthy: false,
      error: truncate(err instanceof Error ? err.message : String(err)),
      durationMs: Date.now() - started,
      checkedAt,
    }
  }
}

async function sendAlert(
  watch: WatchRecord,
  event: WatchEventType,
  message: string,
  outcome: FetchOutcome,
): Promise<string | null> {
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
      signal: AbortSignal.timeout(ALERT_TIMEOUT_MS),
    })
    if (!res.ok) return truncate(`Webhook returned HTTP ${res.status}`, 200)
    return null
  } catch (err) {
    return truncate(err instanceof Error ? err.message : String(err), 200)
  }
}

const inFlight = new Set<string>()

export async function runWatchCheck(id: string): Promise<WatchRecord | null> {
  const watch = await getWatch(id)
  if (!watch) return null
  if (inFlight.has(id)) return watch
  inFlight.add(id)
  try {
    const outcome = await fetchWatch(watch)
    const baseline = watch.lastCheckedAt === null
    let eventType: WatchEventType | null = null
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

    let alertError: string | null = null
    if (eventType !== null && eventType !== 'baselined' && eventType !== 'check_failed') {
      alertError = await sendAlert(watch, eventType, message, outcome)
    }

    const record: CheckOutcome = {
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
    }
    return await recordCheckOutcome(id, record)
  } finally {
    inFlight.delete(id)
  }
}

async function maybeScheduleLanScan(): Promise<void> {
  if (process.env.AI_HELPER_LAN_SCAN_DISABLED === '1') return
  const nodeId = process.env.AI_HELPER_LAN_NODE_ID || null
  const tasks = await listTasks(50)
  const last = tasks.find((t) => t.intent === 'lan_scan' && (!nodeId || t.node_id === nodeId || t.assignedNodeId === nodeId))
  if (last && Date.now() - Date.parse(last.createdAt) < LAN_SCAN_INTERVAL_MS) return
  await createTask({ command: '', intent: 'lan_scan', node_id: nodeId, timeout_seconds: 180 })
}

type SchedulerGlobals = {
  __aiHelperWatchTimer?: ReturnType<typeof setInterval>
  __aiHelperWatchRunning?: boolean
}

async function runDueWatches(): Promise<void> {
  const globals = globalThis as SchedulerGlobals
  if (globals.__aiHelperWatchRunning) return
  globals.__aiHelperWatchRunning = true
  try {
    for (const watch of await dueWatches()) {
      try {
        await runWatchCheck(watch.id)
      } catch (err) {
        console.error('[watchtower] scheduled check failed', watch.id, err)
      }
    }
    try {
      await maybeScheduleLanScan()
    } catch (err) {
      console.error('[watchtower] lan scan scheduling failed', err)
    }
  } finally {
    globals.__aiHelperWatchRunning = false
  }
}

/**
 * Start the in-process scheduler exactly once. Works in a long-lived Node
 * server (`pnpm start`, the micro-hub). On serverless platforms timers do
 * not persist between invocations — use the micro-hub or a VM there.
 */
export function ensureWatchScheduler(): void {
  const globals = globalThis as SchedulerGlobals
  if (globals.__aiHelperWatchTimer) return
  globals.__aiHelperWatchTimer = setInterval(() => {
    runDueWatches().catch((err) => console.error('[watchtower] scheduler tick failed', err))
  }, SCHEDULER_TICK_MS)
  globals.__aiHelperWatchTimer.unref?.()
  setTimeout(() => {
    runDueWatches().catch((err) => console.error('[watchtower] initial tick failed', err))
  }, 500).unref?.()
}
