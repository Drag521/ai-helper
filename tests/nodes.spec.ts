import { test, expect } from '@playwright/test'

const stamp = Date.now().toString(36)

// Chameleon hub lifecycle: register -> heartbeat -> queue task -> claim -> report.
// Exercises the real API routes against the dev server (see ARCHITECTURE.md).
test('node lifecycle: register, heartbeat, task claim, result', async ({ request }) => {
  const name = `ci-node-${stamp}`

  const reg = await request.post('/api/nodes', { data: { name } })
  expect(reg.status()).toBe(201)
  const regBody = await reg.json()
  expect(regBody.token).toBeTruthy()
  expect(regBody.node.name).toBe(name)

  const auth = { Authorization: `Bearer ${regBody.token}` }

  // Unauthenticated heartbeat/poll must be rejected
  expect((await request.post('/api/nodes/heartbeat', { data: {} })).status()).toBe(401)
  expect((await request.get('/api/nodes/tasks')).status()).toBe(401)

  const hb = await request.post('/api/nodes/heartbeat', {
    headers: auth,
    data: {
      capabilities: {
        platform: 'linux', arch: 'x64', osRelease: 'ci', hostname: 'ci-runner',
        nodeVersion: 'v24', shell: '/bin/bash', commands: ['echo', 'sh'],
      },
    },
  })
  expect(hb.status()).toBe(200)

  const created = await request.post('/api/tasks', {
    data: { command: 'echo ci-hello', node_id: regBody.node.id },
  })
  expect(created.status()).toBe(201)
  const { task } = await created.json()
  expect(task.status).toBe('queued')

  // Task requiring a command this node does not advertise must NOT be handed out
  const hard = await request.post('/api/tasks', {
    data: { command: 'adb devices', requires: ['adb'] },
  })
  expect(hard.status()).toBe(201)

  const poll = await request.get('/api/nodes/tasks', { headers: auth })
  expect(poll.status()).toBe(200)
  const claimed = (await poll.json()).task
  expect(claimed?.id).toBe(task.id)

  // Second poll: nothing else matches (the adb task requires a missing capability)
  const empty = await request.get('/api/nodes/tasks', { headers: auth })
  expect((await empty.json()).task).toBeNull()

  const reported = await request.post('/api/nodes/tasks/result', {
    headers: auth,
    data: { id: task.id, status: 'success', exit_code: 0, stdout: 'ci-hello', stderr: '', duration_ms: 12 },
  })
  expect(reported.status()).toBe(200)

  // A different (bogus) node cannot report someone else's task
  const stranger = await request.post('/api/nodes/tasks/result', {
    headers: { Authorization: 'Bearer not-a-real-token' },
    data: { id: task.id, status: 'success', exit_code: 0, stdout: '', stderr: '', duration_ms: 1 },
  })
  expect(stranger.status()).toBe(401)

  const nodes = await request.get('/api/nodes')
  expect(nodes.status()).toBe(200)
  const nodesBody = await nodes.json()
  const mine = nodesBody.nodes.find((n: { name: string }) => n.name === name)
  expect(mine).toBeTruthy()
  expect(mine.online).toBe(true)
  expect(mine.tokenHash).toBeUndefined()

  const tasks = await request.get('/api/tasks')
  const list = (await tasks.json()).tasks
  const done = list.find((t: { id: string }) => t.id === task.id)
  expect(done.status).toBe('success')
  expect(done.result.stdout).toBe('ci-hello')
})
