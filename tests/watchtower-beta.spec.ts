import { test, expect } from '@playwright/test'
import { createServer } from 'http'

const stamp = Date.now().toString(36)

// Watchtower beta: public request (no admin token) creates a clamped,
// prefixed watch with contact stored; invalid input is rejected.
test('watchtower beta request: public create, clamp, contact, cleanup', async ({ request }) => {
  // Fresh beta rate-limit bucket per run (all browser projects share one CI IP)
  const clientIp = `10.${1 + Math.floor(Math.random() * 254)}.${1 + Math.floor(Math.random() * 254)}.${1 + Math.floor(Math.random() * 254)}`
  const betaHeaders = { 'x-forwarded-for': clientIp }
  const target = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end('<html><body>beta target ok</body></html>')
  })
  await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve))
  const address = target.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const pageUrl = `http://127.0.0.1:${port}/`

  let watchId = ''
  try {
    const bad = await request.post('/api/watchtower/request', {
      headers: betaHeaders,
      data: { url: 'not-a-url', contact: 'someone@example.com' },
    })
    expect(bad.status()).toBe(400)

    const created = await request.post('/api/watchtower/request', {
      headers: betaHeaders,
      data: {
        url: pageUrl,
        kind: 'status',
        interval_seconds: 60,
        contact: `beta-${stamp}@example.com`,
      },
    })
    expect(created.status()).toBe(201)
    const body = await created.json()
    watchId = body.watch.id
    expect(watchId).toBeTruthy()
    expect(body.watch.name).toContain('[beta]')
    expect(body.watch.intervalSeconds).toBe(300)
    expect(body.watch.enabled).toBe(true)
    expect(body.watch.contact).toBe(`beta-${stamp}@example.com`)
    expect(body.watch.alertUrl).toBe('')

    const listed = await request.get('/api/watchtower')
    expect(listed.status()).toBe(200)
    const watches = (await listed.json()).watches
    const mine = watches.find((w: { id: string }) => w.id === watchId)
    expect(mine).toBeTruthy()
    expect(mine.contact).toBe(`beta-${stamp}@example.com`)
  } finally {
    if (watchId) {
      await request.delete(`/api/watchtower/${watchId}`).catch(() => undefined)
    }
    await new Promise<void>((resolve) => target.close(() => resolve()))
  }
})
