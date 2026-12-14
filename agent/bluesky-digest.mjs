#!/usr/bin/env node
// AI Helper — Bluesky digest poster (zero dependencies, Node >= 18).
//
// Reads live hub status (health, nodes, last task, watches) and posts a
// compact update to Bluesky. Safe by default: --dry-run only prints.
//
// Setup (on the phone, never in chat or git):
//   1. Create a Bluesky App Password (Settings > Privacy and Security).
//   2. Put it in ~/.bluesky.env (chmod 600):
//        BSKY_HANDLE=drag521.bsky.social
//        BSKY_APP_PASSWORD=xxxx-xxxx-xxxx-xxxx
//   3. Dry run:  node agent/bluesky-digest.mjs --dry-run
//   4. Post:     node agent/bluesky-digest.mjs
//
// Env: HUB_URL (default http://127.0.0.1:13002), AI_HELPER_HUB_TOKEN
//      (only if the hub requires an admin token).
import http from 'http'
import https from 'https'

const HUB_URL = (process.env.HUB_URL || 'http://127.0.0.1:13002').replace(/\/$/, '')
const WRITEUP_URL = 'https://telegra.ph/I-turned-a-spare-Android-phone-into-a-247-automation-server-no-root-no-cloud-bill-12-14'
const KIT_URL = 'https://kctwave.gumroad.com/l/pocket-server-kit'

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

async function buildDigest() {
  const healthRes = await requestJson(HUB_URL, 'GET', '/health')
  const hubUp = healthRes.status === 200
  const nodesRes = await requestJson(HUB_URL, 'GET', '/api/nodes').catch(() => ({ json: null }))
  const tasksRes = await requestJson(HUB_URL, 'GET', '/api/tasks').catch(() => ({ json: null }))
  const watchesRes = await requestJson(HUB_URL, 'GET', '/api/watchtower').catch(() => ({ json: null }))

  const nodes = nodesRes.json?.nodes ?? []
  const online = nodes.filter((n) => n.online).length
  const lastTask = (tasksRes.json?.tasks ?? [])[0]
  const watches = watchesRes.json?.watches ?? []
  const down = watches.filter((w) => w.lastState === 'down').length

  let text = 'Pocket server update: hub ' + (hubUp ? 'ONLINE' : 'DOWN')
  text += ' · nodes ' + online + '/' + nodes.length + ' online'
  if (lastTask) {
    text += ' · last task ' + lastTask.status.toUpperCase() + ' "' + short(lastTask.command, 40) + '"'
  }
  text += ' · watches ' + (watches.length - down) + '/' + watches.length + ' up'
  text += '\nWriteup: ' + WRITEUP_URL
  text += '\nKit $12: ' + KIT_URL + ' #Termux #SelfHosted'
  return text.slice(0, 300)
}

async function main() {
  const dryRun = process.argv.includes('--dry-run')
  const handle = process.env.BSKY_HANDLE || ''
  const password = process.env.BSKY_APP_PASSWORD || ''

  const text = await buildDigest()
  console.log('[digest] ' + text.replace(/\n/g, ' | '))

  if (dryRun) {
    console.log('[digest] dry-run only — nothing posted.')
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
    record: { $type: 'app.bsky.feed.post', text, createdAt },
  }, sessionRes.json.accessJwt)

  if (postRes.status !== 200 || !postRes.json?.uri) {
    console.error('Post failed (HTTP ' + postRes.status + '): ' + JSON.stringify(postRes.json))
    process.exit(1)
  }
  const rkey = postRes.json.uri.split('/').pop()
  console.log('Posted: https://bsky.app/profile/' + handle + '/post/' + rkey)
}

main().catch((err) => {
  console.error('[digest] fatal: ' + (err?.stack ?? err))
  process.exit(1)
})
