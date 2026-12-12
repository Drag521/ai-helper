import { test, expect } from '@playwright/test'
import { createServer } from 'http'

const stamp = Date.now().toString(36)

interface CapturedAlert {
  event?: string
  message?: string
  content?: string
}

async function startTarget() {
  let bodyText = 'Version 1'
  let statusCode = 200
  const alerts: CapturedAlert[] = []
  const server = createServer((req, res) => {
    if (req.url === '/alert') {
      const chunks: Buffer[] = []
      req.on('data', (c) => chunks.push(c as Buffer))
      req.on('end', () => {
        try {
          alerts.push(JSON.parse(Buffer.concat(chunks).toString('utf-8')) as CapturedAlert)
        } catch {
          alerts.push({})
        }
        res.writeHead(204)
        res.end()
      })
      return
    }
    res.writeHead(statusCode, { 'content-type': 'text/html' })
    res.end(`<html><body><script>var ignored = 1</script><h1>${bodyText}</h1></body></html>`)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    server,
    alerts,
    pageUrl: `http://127.0.0.1:${port}/`,
    alertUrl: `http://127.0.0.1:${port}/alert`,
    setBody(next: string) { bodyText = next },
    setStatus(next: number) { statusCode = next },
  }
}

// Watchtower lifecycle: create -> baseline -> content change alert ->
// down alert -> recovered alert -> pause -> delete. Fully local: the
// watched page and the alert webhook are servers in this test process.
test('watchtower lifecycle: baseline, change, down, recovered, delete', async ({ request }) => {
  const target = await startTarget()
  let watchId = ''

  try {
    const created = await request.post('/api/watchtower', {
      data: {
        name: `ci-watch-${stamp}`,
        url: target.pageUrl,
        kind: 'change',
        interval_seconds: 60,
        alert_url: target.alertUrl,
        enabled: true,
      },
    })
    expect(created.status()).toBe(201)
    const createdBody = await created.json()
    watchId = createdBody.watch.id
    expect(watchId).toBeTruthy()
    expect(createdBody.watch.kind).toBe('change')

    async function getWatch() {
      const res = await request.get(`/api/watchtower/${watchId}`)
      if (!res.ok()) return null
      return (await res.json()).watch
    }

    async function waitForWatch(predicate: (w: any) => boolean) {
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline) {
        const watch = await getWatch()
        if (watch && predicate(watch)) return watch
        await new Promise((r) => setTimeout(r, 200))
      }
      throw new Error('timed out waiting for watch state')
    }

    // Creation kicks an initial check; wait for the baseline.
    const baseline = await waitForWatch((w) => w.lastCheckedAt !== null)
    expect(baseline.lastState).toBe('up')
    expect(baseline.lastStatusCode).toBe(200)
    expect(baseline.lastHash).toBeTruthy()
    expect(target.alerts).toHaveLength(0)

    // Content change -> changed event + webhook alert
    target.setBody('Version 2')
    const changedRes = await request.post(`/api/watchtower/${watchId}/check`)
    expect(changedRes.status()).toBe(200)
    const changed = (await changedRes.json()).watch
    expect(changed.events[0].type).toBe('changed')
    expect(changed.lastChangeAt).toBeTruthy()
    expect(target.alerts).toHaveLength(1)
    expect(target.alerts[0].event).toBe('changed')
    expect(target.alerts[0].content).toContain('content changed')

    // Same content again -> no new alert (transition-only semantics)
    const againRes = await request.post(`/api/watchtower/${watchId}/check`)
    expect(againRes.status()).toBe(200)
    expect(target.alerts).toHaveLength(1)

    // HTTP 503 -> down alert
    target.setStatus(503)
    const downRes = await request.post(`/api/watchtower/${watchId}/check`)
    expect(downRes.status()).toBe(200)
    const down = (await downRes.json()).watch
    expect(down.lastState).toBe('down')
    expect(down.events[0].type).toBe('down')
    expect(target.alerts).toHaveLength(2)
    expect(target.alerts[1].event).toBe('down')

    // Back to 200 -> recovered alert
    target.setStatus(200)
    const recoveredRes = await request.post(`/api/watchtower/${watchId}/check`)
    expect(recoveredRes.status()).toBe(200)
    const recovered = (await recoveredRes.json()).watch
    expect(recovered.lastState).toBe('up')
    expect(recovered.events[0].type).toBe('recovered')
    expect(target.alerts).toHaveLength(3)
    expect(target.alerts[2].event).toBe('recovered')

    // Pause, then delete
    const paused = await request.patch(`/api/watchtower/${watchId}`, { data: { enabled: false } })
    expect(paused.status()).toBe(200)
    expect((await paused.json()).watch.enabled).toBe(false)

    const removed = await request.delete(`/api/watchtower/${watchId}`)
    expect(removed.status()).toBe(200)
    expect((await request.get(`/api/watchtower/${watchId}`)).status()).toBe(404)
  } finally {
    if (watchId) {
      await request.delete(`/api/watchtower/${watchId}`).catch(() => undefined)
    }
    await new Promise<void>((resolve) => target.server.close(() => resolve()))
  }
})
