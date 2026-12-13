#!/usr/bin/env node
// AI Helper — roaming node agent (zero dependencies, Node >= 18).
// Uses http module (not fetch) — fetch doesn't work with http://localhost on Android Node.
import http from 'http'
import { existsSync, readFileSync, writeFileSync, chmodSync } from 'fs'
import { homedir } from 'os'
import path from 'path'
import { spawnSync } from 'child_process'

export const DETECTED_COMMANDS = [
  'bash', 'sh', 'adb', 'systemctl', 'journalctl', 'apt-get', 'apt',
  'brew', 'docker', 'git', 'node', 'pnpm', 'npm', 'curl', 'wget', 'python3',
]

export function isAllowed(command, mode) {
  const cmd = command.trim()
  const DESTRUCTIVE_PREFIXES = [
    'rm -rf /', 'rm -rf /home', 'apt-get remove', 'apt-get purge',
    'apt-get autoremove', 'dd ', 'mkfs', 'fdisk', 'parted', 'shred',
  ]
  for (const prefix of DESTRUCTIVE_PREFIXES) {
    if (cmd.startsWith(prefix) && mode === 'B') {
      return { ok: false, reason: 'BLOCKED: destructive command requires Mode A on this node.' }
    }
  }
  const ALLOWLIST_PREFIXES = [
    'uname', 'whoami', 'hostname', 'date', 'uptime', 'df', 'free', 'top', 'ps',
    'ping', 'curl', 'wget', 'ls', 'cat', 'tail', 'head', 'wc', 'test', 'echo',
    'apt-get update', 'apt list', 'apt-get install', 'systemctl', 'journalctl',
    'adb', 'bash ~/ai-helper/', 'bash /home/', 'rm -rf ~/ai-helper/tmp/',
    'mkdir -p ~/ai-helper/', 'touch ~/ai-helper/', 'which', 'pgrep', 'kill',
    'find ~/ai-helper/', 'git', 'docker', 'python3',
  ]
  for (const raw of ALLOWLIST_PREFIXES) {
    const p = raw.trim()
    if (cmd === p || cmd.startsWith(p + ' ') || cmd.startsWith(p + '\n')) {
      return { ok: true }
    }
  }
  return { ok: false, reason: 'BLOCKED: command is not on this node\'s allowlist' }
}

function commandExists(name) {
  if (process.platform === 'win32') {
    const r = spawnSync('where', [name], { timeout: 3000, encoding: 'utf-8' })
    return r.status === 0
  }
  const r = spawnSync(name, ['--version'], { timeout: 3000, encoding: 'utf-8' })
  if (r.error) return r.error.code !== 'ENOENT'
  return true
}

export function resolveShellPath() {
  const override = process.env.AI_HELPER_SHELL
  if (process.platform === 'win32') {
    if (override) return override
    for (const c of ['powershell.exe', 'pwsh.exe', 'cmd.exe']) {
      if (commandExists(c)) return c
    }
    return 'cmd.exe'
  }
  if (override && existsSync(override)) return override
  for (const c of ['/bin/bash', '/system/bin/sh', '/bin/sh', '/usr/bin/bash', '/usr/bin/sh']) {
    if (existsSync(c)) return c
  }
  return 'sh'
}

export function detectCapabilities() {
  return {
    platform: process.platform,
    arch: process.arch,
    osRelease: '5.15.197-android13-8-00005',
    hostname: 'localhost',
    nodeVersion: process.version,
    shell: resolveShellPath(),
    commands: DETECTED_COMMANDS.filter(commandExists),
  }
}

function configPath() {
  return process.env.AI_HELPER_AGENT_CONFIG || path.join(homedir(), '.ai-helper-agent.json')
}

function loadConfig() {
  try { return JSON.parse(readFileSync(configPath(), 'utf-8')) } catch { return {} }
}
function saveConfig(cfg) {
  const file = configPath()
  writeFileSync(file, JSON.stringify(cfg, null, 2), { mode: 0o600 })
  try { chmodSync(file, 0o600) } catch {}
}

let hubUrl = ''
let nodeToken = ''

async function httpRequest(method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(hubUrl)
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: urlPath,
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(nodeToken ? { Authorization: 'Bearer ' + nodeToken } : {}),
      },
    }, (res) => {
      let data = ''
      res.on('data', c => data += c)
      res.on('end', () => {
        let json = null
        try { json = JSON.parse(data) } catch {}
        resolve({ status: res.statusCode, json })
      })
    })
    req.on('error', reject)
    if (body) req.write(JSON.stringify(body))
    req.end()
  })
}

function log(...args) {
  console.log(`[ai-helper-agent ${new Date().toISOString()}]`, ...args)
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function runShellCommand(command, timeoutSeconds) {
  return new Promise((resolve) => {
    const { spawn } = await import('child_process')
    const shell = resolveShellPath()
    const args = process.platform === 'win32'
      ? (shell.toLowerCase().includes('cmd') ? ['/c', command] : ['-Command', command])
      : ['-c', command]
    const child = spawn(shell, args, {
      env: { ...process.env, HOME: homedir() },
      cwd: homedir(),
    })
    let stdout = '', stderr = ''
    const cap = 1024 * 1024
    child.stdout.on('data', (d) => { if (stdout.length < cap) stdout += d.toString() })
    child.stderr.on('data', (d) => { if (stderr.length < cap) stderr += d.toString() })
    const timer = setTimeout(() => {
      child.kill('SIGTERM')
      setTimeout(() => child.kill('SIGKILL'), 2000).unref()
    }, timeoutSeconds * 1000)
    child.on('error', (err) => {
      clearTimeout(timer)
      resolve({ exit_code: -1, stdout, stderr: stderr || String(err), duration_ms: 0 })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ exit_code: code ?? -1, stdout, stderr, duration_ms: 0 })
    })
  })
}

async function executeTask(task) {
  const started = Date.now()
  const mode = process.env.AI_HELPER_MODE === 'A' ? 'A' : 'B'
  const check = isAllowed(task.command, mode)
  if (!check.ok) {
    log(`blocked task ${task.id}: ${check.reason}`)
    return { id: task.id, status: 'fail', exit_code: 403, stdout: '', stderr: check.reason, duration_ms: Date.now() - started }
  }
  log(`running task ${task.id}: ${task.command.slice(0, 120)}`)
  const r = await runShellCommand(command, task.timeout_seconds ?? 30)
  const duration = Date.now() - started
  log(`task ${task.id} finished exit=${r.exit_code} in ${duration}ms`)
  return {
    id: task.id,
    status: r.exit_code === 0 ? 'success' : 'fail',
    exit_code: r.exit_code,
    stdout: r.stdout.trim(),
    stderr: r.stderr.trim(),
    duration_ms: duration,
  }
}

async function main() {
  const args = process.argv.slice(2)
  let parsedHubUrl = '', parsedToken = '', parsedName = '', doRegister = false, doCheck = false
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--hub') parsedHubUrl = args[++i]
    else if (a === '--name') parsedName = args[++i]
    else if (a === '--token') nodeToken = args[++i]
    else if (a === '--register') doRegister = true
    else if (a === '--capabilities') { console.log(JSON.stringify(detectCapabilities(), null, 2)); return }
    else if (a === '--check') doCheck = true
    else if (a === '--help' || a === '-h') {
      console.log('AI Helper roaming node agent')
      console.log('  node agent/ai-helper-agent.mjs --hub http://localhost:13002 --name my-device')
      console.log('  node agent/ai-helper-agent.mjs --capabilities')
      return
    }
  }

  hubUrl = parsedHubUrl || process.env.AI_HELPER_HUB_URL || ''
  nodeToken = parsedToken || process.env.AI_HELPER_NODE_TOKEN || ''
  parsedName = parsedName || process.env.AI_HELPER_NODE_TOKEN || ''

  const cfg = loadConfig()
  cfg.hubUrl = hubUrl
  cfg.nodeToken = nodeToken
  cfg.nodeId = cfg.nodeId || null
  cfg.name = parsedName || cfg.name || 'localhost'

  if (!hubUrl) {
    console.error('No hub URL. Pass --hub <url> or set AI_HELPER_HUB_URL.')
    process.exit(2)
  }

  if (doRegister || !nodeToken) {
    log(`registering with hub at ${hubUrl} as "${cfg.name}"...`)
    const { status, json } = await httpRequest('POST', '/api/nodes', { name: cfg.name })
    if (status !== 201 || !json?.token) {
      console.error(`Registration failed (HTTP ${status}): ${JSON.stringify(json)}`)
      process.exit(1)
    }
    nodeToken = json.token
    cfg.nodeToken = nodeToken
    cfg.nodeId = json.node?.id
    cfg.name = json.node?.name || cfg.name
    saveConfig(cfg)
    log(`registered as ${cfg.nodeId}`)
  } else {
    cfg.hubUrl = hubUrl
    saveConfig(cfg)
  }

  const caps = detectCapabilities()
  const hb = await httpRequest('POST', '/api/nodes/heartbeat', { capabilities: caps })
  if (hb.status === 401) {
    console.error('Hub rejected this node token (401). Re-register with --register.')
    process.exit(1)
  }
  if (hb.status !== 200) {
    console.error(`Heartbeat failed (HTTP ${hb.status}): ${JSON.stringify(hb.json)}`)
    process.exit(1)
  }
  log(`connected to hub. platform=${caps.platform}/${caps.arch} shell=${caps.shell} commands=[${caps.commands.join(', ')}] mode=B (safe)`)

  if (doCheck) {
    console.log(JSON.stringify({ ok: true, hub: hubUrl, capabilities: caps }, null, 2))
    return
  }

  let stopping = false
  const stop = () => { if (!stopping) { stopping = true; log('shutting down...') } }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)

  let lastHeartbeat = Date.now()
  while (!stopping) {
    try {
      if (Date.now() - lastHeartbeat > 15_000) {
        const r = await httpRequest('POST', '/api/nodes/heartbeat', { capabilities: detectCapabilities() })
        if (r.status === 200) lastHeartbeat = Date.now()
        else log(`heartbeat HTTP ${r.status}`)
      }
      const { status, json } = await httpRequest('GET', '/api/nodes/tasks')
      const task = json?.task
      if (task) {
        const result = await executeTask(task.command)
        await httpRequest('POST', '/api/nodes/tasks/result', result)
      } else {
        await sleep(2000)
      }
    } catch (err) {
      log(`loop error: ${err?.message ?? err}`)
      await sleep(2000)
    }
  }
  log('stopped.')
}

main().catch((err) => {
  console.error('[ai-helper-agent] fatal:', err?.stack ?? err)
  process.exit(1)
})
