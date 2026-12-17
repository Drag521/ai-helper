// Watchtower — website/status watch persistence.
// Single JSON file at ~/ai-helper/watchtower.json (same pattern as
// lib/hub-store.ts). The hub itself performs checks (see
// lib/watch-checker.ts); this module only stores watches and outcomes.
// The standalone micro-hub (hub/server.mjs) mirrors this file format.
import { readFile, writeFile, mkdir, rename } from 'fs/promises'
import path from 'path'
import { randomUUID } from 'crypto'
import { aiHelperHome } from './ai-helper-home'

export type WatchKind = 'status' | 'change'
export type WatchState = 'unknown' | 'up' | 'down'
export type WatchEventType = 'baselined' | 'down' | 'recovered' | 'changed' | 'check_failed' | 'alert_failed'

export interface WatchEventRecord {
  at: string
  type: WatchEventType
  message: string
  statusCode?: number | null
}

export interface WatchRecord {
  id: string
  name: string
  url: string
  kind: WatchKind
  intervalSeconds: number
  enabled: boolean
  alertUrl: string
  /** Beta requester contact (handle/email/URL) — set only via the public beta endpoint. */
  contact?: string
  createdAt: string
  updatedAt: string
  nextCheckAt: string
  lastCheckedAt: string | null
  lastStatusCode: number | null
  lastHash: string | null
  lastState: WatchState
  lastChangeAt: string | null
  lastError: string | null
  lastDurationMs: number | null
  consecutiveFailures: number
  events: WatchEventRecord[]
}

interface WatchData {
  watches: WatchRecord[]
}

export interface CreateWatchInput {
  name: string
  url: string
  kind: WatchKind
  intervalSeconds: number
  enabled: boolean
  alertUrl: string
  contact?: string
}

export interface CheckOutcome {
  checkedAt: string
  statusCode: number | null
  hash: string | null
  healthy: boolean
  error: string | null
  durationMs: number
  state: WatchState
  eventType: WatchEventType | null
  message: string
  alertError: string | null
}

const MAX_EVENTS = 20

function watchPath() {
  return process.env.AI_HELPER_WATCH_FILE || path.join(aiHelperHome(), 'watchtower.json')
}

async function readWatches(): Promise<WatchData> {
  try {
    const parsed = JSON.parse(await readFile(watchPath(), 'utf-8')) as Partial<WatchData>
    return { watches: Array.isArray(parsed.watches) ? parsed.watches : [] }
  } catch {
    return { watches: [] }
  }
}

async function writeWatches(data: WatchData): Promise<void> {
  const file = watchPath()
  await mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  await writeFile(tmp, JSON.stringify(data, null, 2), { encoding: 'utf-8', mode: 0o600 })
  await rename(tmp, file)
}

let chain: Promise<unknown> = Promise.resolve()
function mutate<T>(fn: (data: WatchData) => T): Promise<T> {
  const run = chain.then(async () => {
    const data = await readWatches()
    const result = fn(data)
    await writeWatches(data)
    return result
  })
  chain = run.then(() => undefined, () => undefined)
  return run
}

export async function listWatches(): Promise<WatchRecord[]> {
  const data = await readWatches()
  return [...data.watches].reverse()
}

export async function getWatch(id: string): Promise<WatchRecord | null> {
  const data = await readWatches()
  return data.watches.find((w) => w.id === id) ?? null
}

export async function createWatch(input: CreateWatchInput): Promise<WatchRecord> {
  const now = new Date().toISOString()
  const watch: WatchRecord = {
    id: `watch_${randomUUID()}`,
    name: input.name,
    url: input.url,
    kind: input.kind,
    intervalSeconds: input.intervalSeconds,
    enabled: input.enabled,
    alertUrl: input.alertUrl,
    ...(input.contact ? { contact: input.contact } : {}),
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
  await mutate((data) => { data.watches.push(watch) })
  return watch
}

export type UpdateWatchInput = Partial<Omit<CreateWatchInput, never>>

export async function updateWatch(id: string, patch: UpdateWatchInput): Promise<WatchRecord | null> {
  return mutate((data) => {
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
    if (watch.enabled && (!wasEnabled || patch.intervalSeconds !== undefined)) {
      watch.nextCheckAt = now.toISOString()
    }
    return { ...watch, events: [...watch.events] }
  })
}

export async function deleteWatch(id: string): Promise<boolean> {
  return mutate((data) => {
    const before = data.watches.length
    data.watches = data.watches.filter((w) => w.id !== id)
    return data.watches.length !== before
  })
}

export async function recordCheckOutcome(id: string, outcome: CheckOutcome): Promise<WatchRecord | null> {
  return mutate((data) => {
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
      watch.events.unshift({
        at: outcome.checkedAt,
        type: outcome.eventType,
        message: outcome.message,
        statusCode: outcome.statusCode,
      })
    }
    if (outcome.alertError) {
      watch.events.unshift({
        at: outcome.checkedAt,
        type: 'alert_failed',
        message: `Alert delivery failed: ${outcome.alertError}`,
        statusCode: outcome.statusCode,
      })
    }
    watch.events = watch.events.slice(0, MAX_EVENTS)
    return { ...watch, events: [...watch.events] }
  })
}

export async function dueWatches(now = new Date()): Promise<WatchRecord[]> {
  const data = await readWatches()
  return data.watches.filter((w) => w.enabled && Date.parse(w.nextCheckAt) <= now.getTime())
}

export interface NormalizedWatchInput {
  value: Partial<CreateWatchInput>
  error?: string
}

function validHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  try {
    const url = new URL(raw.trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.toString()
  } catch {
    return null
  }
}

export function normalizeWatchInput(body: Record<string, unknown>, partial = false): NormalizedWatchInput {
  const value: Partial<CreateWatchInput> = {}

  if (!partial || body.name !== undefined) {
    if (typeof body.name !== 'string' || !body.name.trim()) return { value, error: 'name is required' }
    if (body.name.trim().length > 120) return { value, error: 'name is too long (max 120 chars)' }
    value.name = body.name.trim()
  }
  if (!partial || body.url !== undefined) {
    const url = validHttpUrl(body.url)
    if (!url) return { value, error: 'url must be a valid http(s) URL' }
    if (url.length > 2048) return { value, error: 'url is too long (max 2048 chars)' }
    value.url = url
  }
  if (!partial || body.kind !== undefined) {
    const kind = body.kind ?? 'status'
    if (kind !== 'status' && kind !== 'change') return { value, error: "kind must be 'status' or 'change'" }
    value.kind = kind
  }
  if (!partial || body.interval_seconds !== undefined || body.intervalSeconds !== undefined) {
    const raw = body.interval_seconds ?? body.intervalSeconds ?? 300
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return { value, error: 'interval_seconds must be a number' }
    value.intervalSeconds = Math.min(86_400, Math.max(60, Math.round(raw)))
  }
  if (!partial || body.alert_url !== undefined || body.alertUrl !== undefined) {
    const raw = body.alert_url ?? body.alertUrl ?? ''
    if (raw === '') {
      value.alertUrl = ''
    } else {
      const url = validHttpUrl(raw)
      if (!url) return { value, error: 'alert_url must be a valid http(s) URL (or empty)' }
      if (url.length > 2048) return { value, error: 'alert_url is too long (max 2048 chars)' }
      value.alertUrl = url
    }
  }
  if (!partial || body.enabled !== undefined) {
    value.enabled = typeof body.enabled === 'boolean' ? body.enabled : true
  }
  return { value }
}

export const BETA_MAX_WATCHES = 100
export const BETA_MIN_INTERVAL_SECONDS = 300

/**
 * Public beta watch request normalization. Stricter than admin creation:
 * interval is clamped to >= 300s, name defaults to the URL hostname, and
 * `contact` may be a webhook URL (used as alertUrl) or a plain
 * handle/email stored for operator follow-up.
 */
export function normalizeBetaRequest(body: Record<string, unknown>): NormalizedWatchInput {
  const url = validHttpUrl(body.url)
  if (!url) return { value: {}, error: 'url must be a valid http(s) URL' }
  if (url.length > 2048) return { value: {}, error: 'url is too long (max 2048 chars)' }

  const kind = body.kind ?? 'status'
  if (kind !== 'status' && kind !== 'change') return { value: {}, error: "kind must be 'status' or 'change'" }

  const rawInterval = body.interval_seconds ?? body.intervalSeconds ?? BETA_MIN_INTERVAL_SECONDS
  if (typeof rawInterval !== 'number' || !Number.isFinite(rawInterval)) {
    return { value: {}, error: 'interval_seconds must be a number' }
  }

  let name = ''
  if (typeof body.name === 'string' && body.name.trim()) {
    if (body.name.trim().length > 120) return { value: {}, error: 'name is too long (max 120 chars)' }
    name = body.name.trim()
  } else {
    name = new URL(url).hostname
  }

  const contactRaw = typeof body.contact === 'string' ? body.contact.trim() : ''
  if (contactRaw.length > 120) return { value: {}, error: 'contact is too long (max 120 chars)' }
  const contactUrl = contactRaw ? validHttpUrl(contactRaw) : null

  return {
    value: {
      name: '[beta] ' + name,
      url,
      kind,
      intervalSeconds: Math.min(86_400, Math.max(BETA_MIN_INTERVAL_SECONDS, Math.round(rawInterval))),
      enabled: true,
      alertUrl: contactUrl ?? '',
      ...(contactRaw ? { contact: contactRaw } : {}),
    },
  }
}

const betaHits = new Map<string, number[]>()

/** In-process beta rate limit: max 5 requests per IP per hour. */
export function checkBetaRateLimit(key: string, now = Date.now()): boolean {
  const windowStart = now - 3_600_000
  const hits = (betaHits.get(key) ?? []).filter((t) => t > windowStart)
  if (hits.length >= 5) {
    betaHits.set(key, hits)
    return false
  }
  hits.push(now)
  betaHits.set(key, hits)
  return true
}
