#!/usr/bin/env node
// AI Helper — Gumroad art publisher (zero dependencies, Node >= 18).
//
// Creates/updates the Skull Series print-pack listing via the Gumroad v2
// API, using the same token as kit/gumroad-publish.mjs
// (GUMROAD_ACCESS_TOKEN env or repo-root .gumroad-token, gitignored).
//
// The pack zip (dist/skull-print-pack.zip) contains:
//   skull-with-axe.jpg (2604x3347), electric-skull.jpg (2563x3083),
//   vegvisir-skull.jpg (720x1043), LICENSE.txt (personal use)
//
// Usage:
//   node kit/gumroad-art-publish.mjs             # draft, fully filled
//   node kit/gumroad-art-publish.mjs --publish   # same + enable (live)
//   node kit/gumroad-art-publish.mjs --dry-run   # print plan (+ token check)
import { readFile, stat } from 'fs/promises'
import { existsSync, readFileSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const API = 'https://api.gumroad.com/v2'
const NAME = 'Skull Series — Digital Print Pack (3 Prints)'
const PERMALINK = 'skull-print-pack'
const PRICE_CENTS_DEFAULT = 1200
const SUMMARY = 'Three original skull artworks as high-resolution digital prints: Skull with Axe, Electric Skull, and Vegvisir Skull. Print at home or a local shop — personal use license included.'
const RECEIPT = 'Thanks for buying the Skull Series pack. Print tips and sizes are in LICENSE.txt in the download. Commercial use needs a separate license — message the seller.'
const TAGS = ['skull art', 'dark art', 'digital print', 'printable wall art', 'gothic', 'horror art']
const COVER_URL = 'https://files.catbox.moe/pem36y.jpg'
const THUMBNAIL_URL = 'https://files.catbox.moe/tmw4lh.jpg'
const DESCRIPTION_HTML = [
  '<p><strong>Three skulls. Three moods. One pack.</strong></p>',
  '<ul>',
  '<li><strong>Skull with Axe</strong> (2604×3347) — teal and bone, axe biting through the cranium. Poster-size friendly.</li>',
  '<li><strong>Electric Skull</strong> (2563×3083) — blue-lit hollow stare. Poster-size friendly.</li>',
  '<li><strong>Vegvisir Skull</strong> (720×1043) — sepia charcoal with the Norse vegvísir compass carved into the forehead, signed by the artist. Best at 5×7 to 8×10 in.</li>',
  '</ul>',
  '<p><strong>You receive:</strong> one ZIP with the three print files + LICENSE.txt. Print at home or at any print shop, frame them, gift them.</p>',
  '<p><strong>License:</strong> personal use included (your prints, your gifts). Reselling the files or prints, or merch made from the art, needs a commercial license — message the seller on Gumroad.</p>',
  '<p>Original artwork by Drag521. Digital delivery, instant download after purchase.</p>',
].join('')

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv) {
  const args = {
    publish: false,
    dryRun: false,
    file: path.join(ROOT, 'dist', 'skull-print-pack.zip'),
    coverUrl: COVER_URL,
    thumbnailUrl: THUMBNAIL_URL,
    priceCents: PRICE_CENTS_DEFAULT,
  }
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

function loadToken() {
  if (process.env.GUMROAD_ACCESS_TOKEN) return process.env.GUMROAD_ACCESS_TOKEN.trim()
  const candidates = [path.join(ROOT, '.gumroad-token'), path.join(ROOT, 'kit', '.gumroad-token')]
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
    console.log('Usage: node kit/gumroad-art-publish.mjs [--publish] [--dry-run] [--file <zip>] [--price-cents <n>]')
    console.log('Token: env GUMROAD_ACCESS_TOKEN, or repo-root .gumroad-token (gitignored).')
    return
  }

  const fileStat = await stat(args.file).catch(() => null)
  console.log('Gumroad art publish plan:')
  console.log(`  product:    ${NAME}`)
  console.log(`  permalink:  gumroad.com/l/${PERMALINK}`)
  console.log(`  price:      $${(args.priceCents / 100).toFixed(2)} (fixed)`)
  console.log(`  file:       ${args.file}${fileStat ? ` (${fileStat.size} bytes)` : '  <-- MISSING: download skull-print-pack.zip into dist/ first'}`)
  console.log(`  cover:      ${args.coverUrl}`)
  console.log(`  mode:       ${args.dryRun ? 'dry-run (no writes)' : args.publish ? 'create/update + ENABLE (live)' : 'create/update draft only'}`)

  TOKEN = loadToken()
  if (!TOKEN) {
    console.log('')
    console.log(args.dryRun
      ? 'Dry-run OK without a token. To actually publish, add GUMROAD_ACCESS_TOKEN or .gumroad-token.'
      : 'ERROR: no Gumroad token found. Set GUMROAD_ACCESS_TOKEN or create <repo-root>/.gumroad-token.')
    if (!args.dryRun) process.exit(2)
    return
  }
  if (!fileStat) {
    console.error('ERROR: skull-print-pack.zip missing. Download it into dist/ first.')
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
    product = asProduct(await api('/products', {
      method: 'POST',
      form: [['name', NAME], ['price', args.priceCents], ['draft', 'true']],
    }))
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
    console.log('  pack zip already attached with matching size — skipping upload')
  } else {
    if (existingFile) console.log('  pack zip exists but size differs — replacing via upload + attach')
    console.log('[4/8] Uploading pack zip...')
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

  console.log('[7/8] Adding thumbnail...')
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
  console.log('Done.')
}

main().catch((err) => {
  console.error(`ERROR: ${err.message}`)
  console.error('Tip: re-running is safe — the script finds the existing draft by permalink and resumes.')
  process.exit(1)
})
