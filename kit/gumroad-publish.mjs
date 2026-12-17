#!/usr/bin/env node
// AI Helper — Gumroad publisher (zero dependencies, Node >= 18).
//
// Creates/updates the Pocket Server Kit draft listing end-to-end via the
// Gumroad v2 API: product -> listing copy/tags -> file upload -> cover ->
// thumbnail -> (optionally) publish. Safe to re-run: it finds the existing
// product by permalink and reuses it instead of duplicating.
//
// TOKEN (seller-only, never commit, never paste in chat):
//   Gumroad -> Settings -> Advanced -> Applications -> create an application
//   for your own account with product-editing access (edit_products; the
//   files/covers/thumbnails endpoints also need only edit_products).
//   Then either:  export GUMROAD_ACCESS_TOKEN=...
//   or put the token alone in <repo-root>/.gumroad-token (gitignored).
//   Revoke the token on Gumroad after publishing; the product stays live.
//
// Usage:
//   node kit/gumroad-publish.mjs             # draft, fully filled, NOT on sale
//   node kit/gumroad-publish.mjs --publish   # same + enable (puts it on sale)
//   node kit/gumroad-publish.mjs --dry-run   # print the plan (+ token check if present)
//
// Defaults: file=dist/ai-helper-phone-kit.tar.gz (build via kit/build-kit.sh),
// price=$12.00, cover=https://raw.githubusercontent.com/Drag521/ai-helper/main/kit/cover.png
// (Gumroad fetches the cover URL itself and copies it to its CDN).
// See kit/LISTING.md for the listing copy this publishes.
import { readFile, stat } from 'fs/promises'
import { existsSync, readFileSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const API = 'https://api.gumroad.com/v2'
const NAME = 'Pocket Server Kit — Turn an Android Phone into a 24/7 Automation Hub'
const PERMALINK = 'pocket-server-kit'
const PRICE_CENTS_DEFAULT = 1200
const SUMMARY = 'Turn that spare Android phone in a drawer into a tiny always-on automation server. No root, no cloud bill, no subscription — a hub + roaming agent that run real tasks on your devices, in about 10 minutes of setup.'
const RECEIPT = 'Thanks for grabbing Pocket Server Kit. Start with README.md, then docs/TERMUX.md. Questions: message the seller on Gumroad.'
const TAGS = ['termux', 'android', 'self-hosted', 'home-lab', 'automation', 'no-root', 'raspberry pi']
const DESCRIPTION_HTML = [
  '<p><strong>Your old phone is a computer. Give it a job.</strong></p>',
  '<p>Most of us have a retired Android phone sitting in a drawer. This kit turns it into a pocket server: a little chameleon hub that coordinates tasks across your devices — checking systems, watching batteries, running scripts, speaking up when work is done — all for $0/month.</p>',
  '<p><strong>What is inside:</strong></p>',
  '<ul>',
  '<li><strong>Micro-hub + dashboard</strong> (hub/server.mjs + hub/pages/) — registers devices, queues tasks, collects results, serves a terminal-style web dashboard (Terminal / Nodes / Watchtower / Config / Logs) in any phone browser. Zero dependencies.</li>',
  '<li><strong>Roaming agent</strong> (agent/ai-helper-agent.mjs) — runs on any device with Node.js, advertises its capabilities, executes tasks locally under a safety allowlist, and resolves intent tasks (battery_status, storage_report, announce) to the right local command.</li>',
  '<li><strong>Watchtower</strong> — scheduled up/down + content-change website watches with transition-only webhook alerts, plus a public beta request form.</li>',
  '<li><strong>Bluesky digest poster</strong> (agent/bluesky-digest.mjs) — optional smart status posts from your hub (varies wording, skips unchanged posts).</li>',
  '<li><strong>Complete Termux runbook</strong> — install, first run, keep-alive/battery settings, auto-start on boot, private Tailscale access, troubleshooting.</li>',
  '<li><strong>Architecture guide</strong> — the whole design in plain English plus a technical spec.</li>',
  '<li><strong>Task cookbook</strong> — copy-paste examples: system info, storage, battery reports, spoken notifications, capability-gated and device-targeted tasks.</li>',
  '</ul>',
  '<p><strong>Built for real life:</strong> no root, no paid services, works offline at home, reach it from anywhere privately with Tailscale (free). Safety-first: per-device tokens hashed at rest, local command allowlists, destructive commands blocked by default on every node.</p>',
  '<p><strong>You need:</strong> any modern Android phone, the free Termux app (F-Droid), and a charger. And an honest note: this is a toolbox plus guided setup, not a money machine or a managed service. What you build with it is up to you.</p>',
].join('')

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv) {
  const args = { publish: false, dryRun: false, file: path.join(ROOT, 'dist', 'ai-helper-phone-kit.tar.gz'), coverUrl: 'https://raw.githubusercontent.com/Drag521/ai-helper/main/kit/cover.png', thumbnailUrl: 'https://raw.githubusercontent.com/Drag521/ai-helper/main/kit/thumbnail.png', priceCents: PRICE_CENTS_DEFAULT }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--publish') args.publish = true
    else if (a === '--dry-run') args.dryRun = true
    else if (a === '--file') args.file = path.resolve(argv[++i])
    else if (a === '--cover-url') args.coverUrl = argv[++i]
    else if (a === '--thumbnail-url') args.thumbnailUrl = argv[++i]
    else if (a === '--price-cents') args.priceCents = Number(argv[++i]) || args.priceCents
    else if (a === '--help' || a === '-h') args.help = true
  }
  return args
}

function loadToken(explicitFile) {
  if (process.env.GUMROAD_ACCESS_TOKEN) return process.env.GUMROAD_ACCESS_TOKEN.trim()
  const candidates = explicitFile
    ? [path.resolve(explicitFile)]
    : [path.join(ROOT, '.gumroad-token'), path.join(ROOT, 'kit', '.gumroad-token')]
  for (const f of candidates) {
    if (existsSync(f)) {
      const t = readFileSync(f, 'utf-8').trim()
      if (t) return t
    }
  }
  return ''
}

let TOKEN = ''

async function api(urlPath, { method = 'GET', form } = {}) {
  const params = new URLSearchParams()
  if (form) for (const [k, v] of form) params.append(k, String(v))
  const res = await fetch(`${API}${urlPath}`, {
    method,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: form ? params.toString() : undefined,
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* non-JSON */ }
  if (!res.ok || json?.success === false) {
    const detail = json?.message || json?.error || text.slice(0, 300)
    throw new Error(`${method} ${urlPath} -> HTTP ${res.status}: ${detail}`)
  }
  return json
}

function asProduct(json) {
  return json?.product ?? json
}

async function findExistingProduct() {
  let pageKey = ''
  for (let page = 0; page < 20; page++) {
    const suffix = pageKey ? `?page=${encodeURIComponent(pageKey)}` : ''
    const json = await api(`/products${suffix}`)
    const products = json?.products ?? []
    const hit = products.find((p) => p.custom_permalink === PERMALINK || p.permalink === PERMALINK)
    if (hit) return hit
    pageKey = json?.next_page_key ?? ''
    if (!pageKey || products.length === 0) break
  }
  return null
}

async function getProduct(id) {
  return asProduct(await api(`/products/${id}`))
}

function attachedFiles(product) {
  const files = []
  for (const f of product?.files ?? []) {
    const name = f.name || f.file_name || ''
    const size = typeof f.file_size === 'number' ? f.file_size : typeof f.size === 'number' ? f.size : null
    if (name) files.push({ name, size })
  }
  if (product?.file_info?.name) {
    files.push({ name: product.file_info.name, size: typeof product.file_info.size === 'number' ? product.file_info.size : null })
  }
  return files
}

async function uploadFile(filePath) {
  const data = await readFile(filePath)
  const filename = path.basename(filePath)
  console.log(`  presign ${filename} (${data.length} bytes)...`)
  const pre = await api('/files/presign', {
    method: 'POST',
    form: [['filename', filename], ['file_size', data.length]],
  })
  const PART_SIZE = 100 * 1024 * 1024
  const parts = []
  for (const part of pre.parts) {
    const start = (part.part_number - 1) * PART_SIZE
    const chunk = data.subarray(start, Math.min(start + PART_SIZE, data.length))
    const up = await fetch(part.presigned_url, { method: 'PUT', body: chunk })
    if (!up.ok) throw new Error(`S3 part ${part.part_number} upload failed: HTTP ${up.status}`)
    parts.push({ part_number: part.part_number, etag: up.headers.get('etag') ?? '' })
  }
  console.log('  completing multipart upload...')
  const done = await api('/files/complete', {
    method: 'POST',
    form: [
      ['upload_id', pre.upload_id],
      ['key', pre.key],
      ...parts.flatMap((p) => [['parts[][part_number]', p.part_number], ['parts[][etag]', p.etag]]),
    ],
  })
  return { fileUrl: done.file_url, filename }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    console.log('Usage: node kit/gumroad-publish.mjs [--publish] [--dry-run] [--file <tarball>] [--cover-url <url>] [--thumbnail-url <url>] [--price-cents <n>]')
    console.log('Token: env GUMROAD_ACCESS_TOKEN, or repo-root .gumroad-token file (gitignored). See kit/LISTING.md.')
    return
  }

  const fileStat = await stat(args.file).catch(() => null)
  console.log('Gumroad publish plan:')
  console.log(`  product:    ${NAME}`)
  console.log(`  permalink:  gumroad.com/l/${PERMALINK}`)
  console.log(`  price:      $${(args.priceCents / 100).toFixed(2)} (fixed, not pay-what-you-want)`)
  console.log(`  file:       ${args.file}${fileStat ? ` (${fileStat.size} bytes)` : '  <-- MISSING: run bash kit/build-kit.sh first'}`)
  console.log(`  cover:      ${args.coverUrl}`)
  console.log(`  thumbnail:  ${args.thumbnailUrl}`)
  console.log(`  mode:       ${args.dryRun ? 'dry-run (no writes)' : args.publish ? 'create/update + ENABLE (live)' : 'create/update draft only'}`)

  TOKEN = loadToken()
  if (!TOKEN) {
    console.log('')
    console.log(args.dryRun
      ? 'Dry-run OK without a token. To actually publish, add GUMROAD_ACCESS_TOKEN (see header of this script).'
      : 'ERROR: no Gumroad token found. Set GUMROAD_ACCESS_TOKEN or create <repo-root>/.gumroad-token (see header).')
    if (!args.dryRun) process.exit(2)
    return
  }
  if (!fileStat) {
    console.error('ERROR: kit tarball missing. Run: bash kit/build-kit.sh')
    process.exit(2)
  }

  const user = await api('/user')
  console.log(`Authenticated as: ${user?.user?.name || user?.name || '(account)'}`)

  if (args.dryRun) {
    const existing = await findExistingProduct()
    console.log(existing ? `Existing product found (id ${existing.id}) — a real run would update it.` : 'No existing product with this permalink — a real run would create it as a draft.')
    console.log('Dry-run complete. No changes made.')
    return
  }

  console.log('[1/8] Finding or creating the draft product...')
  let product = await findExistingProduct()
  if (product) {
    console.log(`  reusing existing product ${product.id}`)
  } else {
    const created = asProduct(await api('/products', {
      method: 'POST',
      form: [['name', NAME], ['price', args.priceCents], ['draft', 'true']],
    }))
    product = created
    console.log(`  created draft ${product.id}`)
  }
  const id = product.id

  console.log('[2/8] Filling listing copy, summary, permalink, tags, receipt...')
  await api(`/products/${id}`, {
    method: 'PUT',
    form: [
      ['name', NAME],
      ['price', args.priceCents],
      ['description', DESCRIPTION_HTML],
      ['custom_summary', SUMMARY],
      ['custom_permalink', PERMALINK],
      ['custom_receipt', RECEIPT],
      ['customizable_price', 'false'],
      ...TAGS.map((t) => ['tags[]', t]),
    ],
  })

  console.log('[3/8] Checking attached files...')
  product = await getProduct(id)
  const filename = path.basename(args.file)
  const existingFile = attachedFiles(product).find((f) => f.name.includes(filename))
  if (existingFile && existingFile.size !== null && existingFile.size === fileStat.size) {
    console.log('  kit file already attached with matching size — skipping upload')
  } else {
    if (existingFile) console.log('  kit file exists but size differs (new version) — replacing via upload + attach')
    console.log('[4/8] Uploading kit file...')
    const { fileUrl } = await uploadFile(args.file)
    console.log('[5/8] Attaching file to product...')
    await api(`/products/${id}`, {
      method: 'PUT',
      form: [['files[][url]', fileUrl], ['files[][name]', filename]],
    })
    console.log('  waiting for Gumroad to process the file...')
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => setTimeout(r, 5000))
      product = await getProduct(id)
      if (attachedFiles(product).length > 0) break
    }
  }

  console.log('[6/8] Adding cover image...')
  product = await getProduct(id)
  if ((product.covers ?? []).length === 0) {
    await api(`/products/${id}/covers`, { method: 'POST', form: [['url', args.coverUrl]] })
    console.log('  cover added')
  } else {
    console.log('  cover already present — skipping')
  }

  console.log('[7/8] Adding thumbnail (must be square)...')
  if (product.thumbnail || product.thumbnail_url) {
    console.log('  thumbnail already present — skipping')
  } else {
    try {
      await api(`/products/${id}/thumbnail`, { method: 'POST', form: [['url', args.thumbnailUrl]] })
      console.log('  thumbnail set')
    } catch (err) {
      console.log(`  thumbnail skipped (${err.message})`)
    }
  }

  if (args.publish) {
    console.log('[8/8] Publishing (enable)...')
    await api(`/products/${id}/enable`, { method: 'PUT', form: [] })
    console.log(`LIVE: https://gumroad.com/l/${PERMALINK}`)
  } else {
    console.log('[8/8] Draft only — not enabled. Review it, then re-run with --publish.')
    console.log(`Draft product id: ${id} (permalink gumroad.com/l/${PERMALINK} once enabled)`)
  }
  console.log('Done. Remember: revoke the API token in Gumroad settings when finished.')
}

main().catch((err) => {
  console.error(`ERROR: ${err.message}`)
  console.error('Tip: re-running is safe — the script finds the existing draft by permalink and resumes.')
  process.exit(1)
})
