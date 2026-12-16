import { test, expect } from '@playwright/test'

const stamp = Date.now().toString(36)

// Intent tasks: create by intent name (no command), node claims by its
// advertised capabilities, reports result; stored record keeps intent.
test('intent task lifecycle: create by intent, claim, report', async ({ request }) => {
  const name = `ci-intent-${stamp}`

  const reg = await request.post('/api/nodes', { data: { name } })
  expect(reg.status()).toBe(201)
  const regBody = await reg.json()
  const auth = { Authorization: `Bearer ${regBody.token}` }

  const hb = await request.post('/api/nodes/heartbeat', {
    headers: auth,
    data: {
      capabilities: {
        platform: 'android', arch: 'arm64', osRelease: 'ci', hostname: 'ci-phone',
        nodeVersion: 'v24', shell: '/system/bin/sh',
        commands: ['sh', 'df', 'termux-battery-info', 'termux-tts-speak'],
      },
    },
  })
  expect(hb.status()).toBe(200)

  const bad = await request.post('/api/tasks', { data: { intent: 'Bad Intent!' } })
  expect(bad.status()).toBe(400)

  const created = await request.post('/api/tasks', {
    data: { intent: 'battery_status', node_id: regBody.node.id },
  })
  expect(created.status()).toBe(201)
  const { task } = await created.json()
  expect(task.intent).toBe('battery_status')
  expect(task.command).toBe('intent:battery_status')
  expect(task.status).toBe('queued')

  const poll = await request.get('/api/nodes/tasks', { headers: auth })
  expect(poll.status()).toBe(200)
  const claimed = (await poll.json()).task
  expect(claimed?.id).toBe(task.id)
  expect(claimed?.intent).toBe('battery_status')

  const reported = await request.post('/api/nodes/tasks/result', {
    headers: auth,
    data: {
      id: task.id,
      status: 'success',
      exit_code: 0,
      stdout: '{"percentage":87,"status":"CHARGING"}',
      stderr: '',
      duration_ms: 21,
    },
  })
  expect(reported.status()).toBe(200)

  const announce = await request.post('/api/tasks', {
    data: { intent: 'announce', params: { text: 'Task complete' }, node_id: regBody.node.id },
  })
  expect(announce.status()).toBe(201)
  const announceTask = (await announce.json()).task
  expect(announceTask.intent).toBe('announce')
  expect(announceTask.params?.text).toBe('Task complete')

  const tasks = await request.get('/api/tasks')
  const list = (await tasks.json()).tasks
  const done = list.find((t: { id: string }) => t.id === task.id)
  expect(done.status).toBe('success')
  expect(done.intent).toBe('battery_status')
  expect(done.result.stdout).toContain('87')
})

test('wifi_status intent lifecycle', async ({ request }) => {
  const name = `ci-wifi-${stamp}`
  const reg = await request.post('/api/nodes', { data: { name } })
  expect(reg.status()).toBe(201)
  const regBody = await reg.json()
  const auth = { Authorization: `Bearer ${regBody.token}` }

  const hb = await request.post('/api/nodes/heartbeat', {
    headers: auth,
    data: {
      capabilities: {
        platform: 'android', arch: 'arm64', osRelease: 'ci', hostname: 'ci-phone',
        nodeVersion: 'v24', shell: '/system/bin/sh',
        commands: ['sh', 'ping', 'termux-wifi-connectioninfo'],
      },
    },
  })
  expect(hb.status()).toBe(200)

  const created = await request.post('/api/tasks', {
    data: { intent: 'wifi_status', node_id: regBody.node.id },
  })
  expect(created.status()).toBe(201)
  const { task } = await created.json()
  expect(task.intent).toBe('wifi_status')

  const poll = await request.get('/api/nodes/tasks', { headers: auth })
  const claimed = (await poll.json()).task
  expect(claimed?.id).toBe(task.id)

  const reported = await request.post('/api/nodes/tasks/result', {
    headers: auth,
    data: {
      id: task.id,
      status: 'success',
      exit_code: 0,
      stdout: '{"ssid":"HomeWiFi","signal_strength":-42}',
      stderr: '',
      duration_ms: 18,
    },
  })
  expect(reported.status()).toBe(200)
})

test('caller_lookup intent lifecycle', async ({ request }) => {
  const name = `ci-caller-${stamp}`
  const reg = await request.post('/api/nodes', { data: { name } })
  expect(reg.status()).toBe(201)
  const regBody = await reg.json()
  const auth = { Authorization: `Bearer ${regBody.token}` }

  const hb = await request.post('/api/nodes/heartbeat', {
    headers: auth,
    data: {
      capabilities: {
        platform: 'android', arch: 'arm64', osRelease: 'ci', hostname: 'ci-phone',
        nodeVersion: 'v24', shell: '/system/bin/sh',
        commands: ['sh', 'termux-contact-list'],
      },
    },
  })
  expect(hb.status()).toBe(200)

  const created = await request.post('/api/tasks', {
    data: { intent: 'caller_lookup', params: { number: '+18005551212' }, node_id: regBody.node.id },
  })
  expect(created.status()).toBe(201)
  const { task } = await created.json()
  expect(task.intent).toBe('caller_lookup')
  expect(task.params?.number).toBe('+18005551212')

  const poll = await request.get('/api/nodes/tasks', { headers: auth })
  const claimed = (await poll.json()).task
  expect(claimed?.id).toBe(task.id)

  const reported = await request.post('/api/nodes/tasks/result', {
    headers: auth,
    data: {
      id: task.id,
      status: 'success',
      exit_code: 0,
      stdout: 'Caller +18005551212: KNOWN CONTACT Test Person',
      stderr: '',
      duration_ms: 15,
    },
  })
  expect(reported.status()).toBe(200)
})
