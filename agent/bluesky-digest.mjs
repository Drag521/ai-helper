#!/usr/bin/env node
// AI Helper — Bluesky digest poster (zero dependencies, Node >= 18).
//
// Reads live hub status (health, nodes, tasks, watches) and posts a varied
// update to Bluesky — but only when something actually changed (or 24h
// passed), so the loop never spams identical posts.
//
// Setup (on the phone, never in chat or git):
//   1. Create a Bluesky App Password (Settings > Privacy and Security).
//   2. Put it in ~/.bluesky.env (chmod 600):
//        BSKY_HANDLE=drag521.bsky.social
//        BSKY_APP_PASSWORD=xxxx-xxxx-xxxx-xxxx
//   3. Dry run:  node agent/bluesky-digest.mjs --dry-run
//   4. Post:     node agent/bluesky-digest.mjs [--force]
//
// Env: HUB_URL (default http://127.0.0.1:13002), AI_HELPER_HUB_TOKEN,
//      DIGEST_STATE_FILE (default ~/.bluesky-digest-state.json).
import http from 'http'
import https from 'https'
import { readFileSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import { realpathSync } from 'fs'

const HUB_URL = (process.env.HUB_URL || 'http://127.0.0.1:13002').replace(/\/$/, '')
const WRITEUP_URL = 'https://telegra.ph/I-turned-a-spare-Android-phone-into-a-247-automation-server-no-root-no-cloud-bill-12-14'
const KIT_URL = 'https://kctwave.gumroad.com/l/pocket-server-kit'
const DAY_MS = 24 * 60 * 60 * 1000

const OPENERS = [
  'Pocket server update',
  'Phone-server check-in',
  'Pocket datacenter status',
  'On-device hub report',
  'Pocket server, still humming',
]
const TIPS = [
  'Tip: queue any shell task from the hub — agents run it locally.',
  'Watchtower alerts only on transitions — no per-tick spam.',
  'Try it: queue `df -h` as a hub task.',
  'Mode B blocks destructive commands on every node, by default.',
  'Hub + agent relaunch automatically on phone boot.',
  'A spare phone is a $0/month server.',
]

function requestJson(baseUrl, method, urlPath, body, token) {
  return new Promise((resolve, reject) => {
    const base = new URL(baseUrl)
    const transport = base.protocol === 'https:' ? https : http
    const headers = {}
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    if (token) headers.Authorization = 'Bearer ' + token
    if (process.env.AI_HELPER_HUB_TOKEN && base.origin === new URL(HUB_URL).origin) {
      headers['x-hub-token'] = process.env.AI_HELPER_HUB_TOKEN
    }
    const req = transport.request({
      hostname: base.hostname,
      port: base.port || (base.protocol === 'https:' ? 443 : 80),
      path: urlPath,
      method,
      headers,
    }, (res) => {
      let data = ''
      res.setEncoding('utf-8')
      res.on('data', (chunk) => { data += chunk })
      res.on('end', () => {
        let json = null
        try { json = JSON.parse(data) } catch { /* empty body */ }
        resolve({ status: res.statusCode ?? 0, json })
      })
    })
    req.on('error', reject)
    if (body !== undefined) req.write(JSON.stringify(body))
    req.end()
  })
}

function short(text, max) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean
}

function statePath() {
  return process.env.DIGEST_STATE_FILE || path.join(homedir(), '.bluesky-digest-state.json')
}

function loadState() {
  try { return JSON.parse(readFileSync(statePath(), 'utf-8')) } catch { return {} }
}

function saveState(state) {
  try { writeFileSync(statePath(), JSON.stringify(state, null, 2)) } catch { /* best effort */ }
}

export async function buildDigest() {
  const healthRes = await requestJson(HUB_URL, 'GET', '/health').catch(() => ({ status: 0, json: null }))
  const hubUp = healthRes.status === 200
  const nodesRes = await requestJson(HUB_URL, 'GET', '/api/nodes').catch(() => ({ json: null }))
  const tasksRes = await requestJson(HUB_URL, 'GET', '/api/tasks').catch(() => ({ json: null }))
  const watchesRes = await requestJson(HUB_URL, 'GET', '/api/watchtower').catch(() => ({ json: null }))

  const nodes = nodesRes.json?.nodes ?? []
  const online = nodes.filter((n) => n.online).length
  const tasks = tasksRes.json?.tasks ?? []
  const lastTask = tasks[0]
  const doneTasks = tasks.filter((t) => t.status === 'success' || t.status === 'fail')
  const okTasks = doneTasks.filter((t) => t.status === 'success').length
  const watches = watchesRes.json?.watches ?? []
  const down = watches.filter((w) => w.lastState === 'down').length

  const facts = {
    hubUp,
    online,
    total: nodes.length,
    lastTaskId: lastTask?.id ?? null,
    lastTaskStatus: lastTask?.status ?? null,
    taskOk: okTasks,
    taskDone: doneTasks.length,
    watchKey: watches.map((w) => w.id + ':' + w.lastState + ':' + w.lastStatusCode).join(','),
  }
  const signature = JSON.stringify(facts)

  const now = new Date()
  const daySeed = Math.floor(now.getTime() / DAY_MS)
  const opener = OPENERS[daySeed % OPENERS.length]
  const tip = TIPS[daySeed % TIPS.length]

  const state = loadState()
  const lastPostAt = state.lastPostAt ? Date.parse(state.lastPostAt) : 0
  const newEvents = []
  if (lastPostAt > 0) {
    const seen = new Set()
    for (const watch of watches) {
      for (const event of watch.events ?? []) {
        if (Date.parse(event.at) > lastPostAt && !seen.has(event.type + event.at)) {
          seen.add(event.type + event.at)
          newEvents.push(watch.name + ' ' + event.type)
        }
      }
    }
  }

  let factsLine = 'hub ' + (hubUp ? 'ONLINE' : 'DOWN') + ' · nodes ' + online + '/' + nodes.length + ' · tasks ' + okTasks + '/' + doneTasks.length + ' ok · watches ' + (watches.length - down) + '/' + watches.length + ' up'
  if (lastTask?.result?.stdout && lastTask.status === 'success') {
    factsLine += ' · last output "' + short(lastTask.result.stdout, 60) + '"'
  } else if (lastTask) {
    factsLine += ' · last task ' + lastTask.status.toUpperCase() + ' "' + short(lastTask.command, 40) + '"'
  }
  if (newEvents.length > 0) factsLine += ' · new: ' + short(newEvents.slice(0, 3).join(', '), 70)

  const links = 'Kit $19: ' + KIT_URL + ' · ' + WRITEUP_URL + ' #Termux #SelfHosted'
  let head = opener + ': ' + factsLine + '\n' + tip
  if (head.length + links.length + 1 > 300) head = opener + ': ' + factsLine
  if (head.length + links.length + 1 > 300) head = head.slice(0, 300 - links.length - 4) + '…'
  const text = head + '\n' + links

  const hoursSince = lastPostAt > 0 ? (Date.now() - lastPostAt) / 3600000 : Infinity
  const changed = state.signature !== signature
  const shouldPost = changed || hoursSince >= 24 || newEvents.length > 0
  return { text, signature, shouldPost, changed, hoursSince, newEvents }
}

async function main() {
  const dryRun = process.argv.includes('--dry-run')
  const force = process.argv.includes('--force')
  const handle = process.env.BSKY_HANDLE || ''
  const password = process.env.BSKY_APP_PASSWORD || ''

  const digest = await buildDigest()
  console.log('[digest] ' + digest.text.replace(/\n/g, ' | '))

  if (!force && !digest.shouldPost) {
    console.log('[digest] skipped — nothing changed since last post (' + digest.hoursSince.toFixed(1) + 'h ago).')
    return
  }
  if (dryRun) {
    console.log('[digest] dry-run only — nothing posted. Reason: ' + (digest.changed ? 'state changed' : '24h heartbeat') + (digest.newEvents.length ? ', new events: ' + digest.newEvents.join(', ') : '') + '.')
    return
  }
  if (!handle || !password) {
    console.error('Missing BSKY_HANDLE / BSKY_APP_PASSWORD. See header of this file.')
    process.exit(2)
  }

  const sessionRes = await requestJson('https://bsky.social', 'POST', '/xrpc/com.atproto.server.createSession', {
    identifier: handle,
    password,
  })
  if (sessionRes.status !== 200 || !sessionRes.json?.accessJwt) {
    console.error('Bluesky login failed (HTTP ' + sessionRes.status + '). Check handle/app password.')
    process.exit(1)
  }

  const createdAt = new Date().toISOString().replace(/\.\d{3}Z$/, '.000Z')
  const postRes = await requestJson('https://bsky.social', 'POST', '/xrpc/com.atproto.repo.createRecord', {
    collection: 'app.bsky.feed.post',
    repo: sessionRes.json.did,
    record: { $type: 'app.bsky.feed.post', text: digest.text, createdAt },
  }, sessionRes.json.accessJwt)

  if (postRes.status !== 200 || !postRes.json?.uri) {
    console.error('Post failed (HTTP ' + postRes.status + '): ' + JSON.stringify(postRes.json))
    process.exit(1)
  }
  saveState({ signature: digest.signature, lastPostAt: new Date().toISOString() })
  const rkey = postRes.json.uri.split('/').pop()
  console.log('Posted: https://bsky.app/profile/' + handle + '/post/' + rkey)
}

let isMain = false
try {
  isMain = !!process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
} catch { isMain = false }
if (isMain) {
  main().catch((err) => {
    console.error('[digest] fatal: ' + (err?.stack ?? err))
    process.exit(1)
  })
}
