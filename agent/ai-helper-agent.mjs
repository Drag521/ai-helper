#!/usr/bin/env node
// AI Helper — roaming node agent (zero dependencies, Node >= 18).
//
// The agent runs on a device (Chromebook, Pi, server, Windows/WSL...),
// advertises what that device can do, then polls the hub for tasks,
// executes them locally under the same safety rules as the hub's
// /api/run-step, and reports results back.
//
// Usage:
//   node agent/ai-helper-agent.mjs --hub http://localhost:13000 --name my-laptop
//   node agent/ai-helper-agent.mjs --capabilities   # print detected capabilities, exit
//   node agent/ai-helper-agent.mjs --check          # one heartbeat against the hub, exit
//   node agent/ai-helper-agent.mjs --help
//
// Env: AI_HELPER_HUB_URL, AI_HELPER_NODE_TOKEN, AI_HELPER_NODE_NAME,
//      AI_HELPER_AGENT_CONFIG (default ~/.ai-helper-agent.json),
//      AI_HELPER_MODE=A|B (default B = block destructive commands),
//      AI_HELPER_SHELL (force a specific shell path).
//
// Assistant (local/cloud LLM) env — when set, the agent advertises the
// assistant_* intents to the hub and can answer natural-language tasks:
//   AI_HELPER_OPENROUTER_KEY     free cloud model (recommended; 20 req/day free)
//   AI_HELPER_OPENROUTER_ENDPOINT  default https://openrouter.ai/api/v1
//   AI_HELPER_MODEL_ENDPOINT   OpenAI-compatible local base URL (Ollama: http://127.0.0.1:11434/v1)
//   AI_HELPER_MODEL_NAME       model id (default: "meta/muse-ember-1.1:free" when OpenRouter key
//                              is set, else "assistant" for local; Ollama: "llama3.2:1b")
//   AI_HELPER_MODEL_DIR        path to weights (llama.cpp mode; not wired yet)
//   AI_HELPER_PERSONA_DIR      default <repo>/assistant/persona
//   AI_HELPER_MEMORY_DIR       default <repo>/assistant/memory
//   AI_HELPER_SKILLS_DIR       default <repo>/assistant/skills
//   AI_HELPER_MODEL_MAX_TOKENS (default 512)
//
// See ARCHITECTURE.md for the full design. See assistant/MODEL.md for the
// Ollama quick-start + free-cloud-model comparison.
import http from 'http'
import https from 'https'
import { existsSync, readFileSync, writeFileSync, chmodSync, realpathSync, readdirSync, appendFileSync, statSync } from 'fs'
import { homedir, hostname, release, networkInterfaces } from 'os'
import { fileURLToPath } from 'url'
import path from 'path'
import { spawn, spawnSync } from 'child_process'

// ── Assistant model routing ──────────────────────────────────────
// Priority: OpenRouter (free cloud, no hardware) > local endpoint > dir.
const DEFAULT_OPENROUTER_ENDPOINT = 'https://openrouter.ai/api/v1'
const DEFAULT_OPENROUTER_MODEL = 'meta/muse-ember-1.1:free'

export const DETECTED_COMMANDS = [
  'bash', 'sh', 'adb', 'systemctl', 'journalctl', 'apt-get', 'apt',
  'brew', 'docker', 'git', 'node', 'pnpm', 'npm', 'curl', 'wget', 'python3',
  'termux-battery-status', 'termux-battery-info', 'termux-tts-speak', 'termux-location',
  'ping', 'termux-wifi-connectioninfo', 'termux-contact-list',
]

// Assistant (local LLM) capabilities — these are *intents* (not shell
// commands). The agent exposes them when AI_HELPER_MODEL_DIR or
// AI_HELPER_MODEL_ENDPOINT are set, so the hub's node registry can route
// assistant_* tasks only to nodes that actually have a brain.
export const ASSISTANT_INTENTS = [
  'assistant_ask',        // natural-language question → local model answer
  'assistant_status',     // model endpoint reachable? persona + memory present?
  'assistant_summarize',  // summarize a file or a task result
  'assistant_plan',       // produce a 3-option plan for a goal (quick/balanced/robust)
  'assistant_auditor',    // self-audit: scan persona, memory, goals for inconsistencies
]

// Same philosophy as the hub's /api/run-step allowlist. The node enforces
// this locally — a hub task can never escalate a node into Mode A.
const ALLOWLIST_PREFIXES = [
  'uname', 'whoami', 'hostname', 'date', 'uptime',
  'df', 'free', 'top', 'ps',
  'ping', 'curl', 'wget',
  'ls', 'cat', 'tail', 'head', 'wc',
  'test', 'echo',
  'apt-get update', 'apt list', 'apt-get install',
  'systemctl', 'journalctl',
  'adb',
  'bash ~/ai-helper/', 'bash /home/',
  'rm -rf ~/ai-helper/tmp/',
  'mkdir -p ~/ai-helper/',
  'touch ~/ai-helper/',
  'which',
  'pgrep', 'kill',
  'find ~/ai-helper/',
  'git', 'docker', 'python3',
  'pkg install', 'pkg update',
  'termux-battery-status', 'termux-battery-info', 'termux-tts-speak', 'termux-location',
  'ping', 'termux-wifi-connectioninfo', 'termux-contact-list',
  // Local LLM / assistant (llama.cpp, Ollama, python inference)
  'llama', 'llama-server', 'llama-cli', 'llama-bench',
  'ollama',
  'python3 -m llama_cpp',
  // Note: AI_HELPER_* env vars are NOT shell commands — they are read in-
  // process by the assistant intents (assistant_ask/plan/etc) when the agent
  // starts. Do not add them to ALLOWLIST_PREFIXES; a command like
  // "echo $AI_HELPER_MODEL_DIR" would not match them as prefixes anyway.
]

const DESTRUCTIVE_PREFIXES = [
  'rm -rf /',
  'rm -rf /home',
  'apt-get remove',
  'apt-get purge',
  'apt-get autoremove',
  'dd ',
  'mkfs',
  'fdisk',
  'parted',
  'shred',
]

export function isAllowed(command, mode) {
  const cmd = command.trim()
  for (const prefix of DESTRUCTIVE_PREFIXES) {
    if (cmd.startsWith(prefix) && mode === 'B') {
      return { ok: false, reason: `BLOCKED: destructive command requires Mode A on this node. Command: ${prefix}...` }
    }
  }
  for (const raw of ALLOWLIST_PREFIXES) {
    const p = raw.trim()
    if (cmd === p || cmd.startsWith(`${p} `) || cmd.startsWith(`${p}\n`) || cmd.startsWith(raw)) {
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
  // Binary found => not ENOENT, even if `--version` exits non-zero (dash, etc.)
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
  const caps = {
    platform: process.platform,
    arch: process.arch,
    osRelease: release(),
    hostname: hostname(),
    nodeVersion: process.version,
    shell: resolveShellPath(),
    commands: DETECTED_COMMANDS.filter(commandExists),
  }
  // Assistant (local/cloud LLM) — advertised only when a brain is configured.
  const m = assistantModel()
  if (m.ready) {
    caps.assistant = {
      intents: ASSISTANT_INTENTS,
      mode: m.mode,                       // 'openrouter' | 'local' | 'dir'
      model: m.model,
      model_dir: m.modelDir || null,
      model_endpoint: m.endpoint || null,
      persona_dir: process.env.AI_HELPER_PERSONA_DIR || null,
      memory_dir: process.env.AI_HELPER_MEMORY_DIR || null,
      skills_dir: process.env.AI_HELPER_SKILLS_DIR || null,
      cloud: m.mode === 'openrouter',      // true when using free OpenRouter
    }
  }
  return caps
}

// ── Config (~/.ai-helper-agent.json, mode 0600) ──────────────────
function configPath() {
  return process.env.AI_HELPER_AGENT_CONFIG || path.join(homedir(), '.ai-helper-agent.json')
}

function loadConfig() {
  try {
    return JSON.parse(readFileSync(configPath(), 'utf-8'))
  } catch {
    return {}
  }
}

function saveConfig(cfg) {
  const file = configPath()
  writeFileSync(file, JSON.stringify(cfg, null, 2), { mode: 0o600 })
  try { chmodSync(file, 0o600) } catch { /* Windows: ignore */ }
}

// ── Hub client ────────────────────────────────────────────────────
let hubUrl = ''
let nodeToken = ''

async function hubRequest(method, urlPath, body) {
  return new Promise((resolve, reject) => {
    let base
    try {
      base = new URL(hubUrl)
    } catch (err) {
      reject(err)
      return
    }
    const transport = base.protocol === 'https:' ? https : http
    const req = transport.request({
      hostname: base.hostname,
      port: base.port || (base.protocol === 'https:' ? 443 : 80),
      path: urlPath,
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(nodeToken ? { Authorization: `Bearer ${nodeToken}` } : {}),
      },
    }, (res) => {
      let data = ''
      res.setEncoding('utf-8')
      res.on('data', (chunk) => { data += chunk })
      res.on('end', () => {
        let json = null
        try { json = JSON.parse(data) } catch { /* empty or non-JSON body */ }
        resolve({ status: res.statusCode ?? 0, json })
      })
    })
    req.on('error', reject)
    if (body !== undefined) req.write(JSON.stringify(body))
    req.end()
  })
}

function log(...args) {
  console.log(`[ai-helper-agent ${new Date().toISOString()}]`, ...args)
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

// ── Task execution ────────────────────────────────────────────────
function runShellCommand(command, timeoutSeconds) {
  return new Promise((resolve) => {
    const shell = resolveShellPath()
    const args = process.platform === 'win32'
      ? (shell.toLowerCase().includes('cmd') ? ['/c', command] : ['-Command', command])
      : ['-c', command]
    const child = spawn(shell, args, {
      env: { ...process.env, HOME: homedir() },
      cwd: homedir(),
    })
    let stdout = ''
    let stderr = ''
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

// Intent lite: named goals resolved locally on this node. Each intent maps
// to a fixed command template; announce text is sanitized + shell-quoted.
function sanitizeAnnounceText(raw) {
  const clean = String(raw ?? '').replace(/[^A-Za-z0-9 ,.!?'\-]/g, ' ').replace(/\s+/g, ' ').trim()
  return clean.slice(0, 200)
}

function sherpaEngineName() {
  try {
    const r = spawnSync('termux-tts-engines', [], { timeout: 3000, encoding: 'utf-8' })
    const tokens = String(r.stdout ?? '').split(/[\s,]+/).filter(Boolean)
    return tokens.find((t) => /sherpa/i.test(t) && /^[A-Za-z0-9._-]+$/.test(t)) ?? null
  } catch {
    return null
  }
}

function resolveIntent(task) {
  const params = task.params ?? {}
  switch (task.intent) {
    case 'battery_status': {
      const batteryCmd = commandExists('termux-battery-status') ? 'termux-battery-status' : 'termux-battery-info'
      return { ok: true, command: batteryCmd, needs: batteryCmd }
    }
    case 'storage_report':
      return { ok: true, command: 'df -h', needs: 'df' }
    case 'wifi_status':
      return { ok: true, command: 'termux-wifi-connectioninfo', needs: 'termux-wifi-connectioninfo' }
    case 'lan_scan':
      return { ok: true, internal: 'lan_scan', needs: 'ping' }
    case 'caller_lookup':
      return { ok: true, internal: 'caller_lookup', needs: 'termux-contact-list' }
    case 'announce': {
      const text = sanitizeAnnounceText(params.text)
      if (!text) return { ok: false, reason: 'announce intent requires params.text' }
      const quoted = "'" + text.replace(/'/g, "'\\''") + "'"
      const engine = sherpaEngineName()
      const command = engine ? `termux-tts-speak -e ${engine} ${quoted}` : `termux-tts-speak ${quoted}`
      return { ok: true, command, needs: 'termux-tts-speak' }
    }
    // ── Assistant (local LLM) intents ─────────────────────────────────
    // These need a model endpoint (Ollama / llama.cpp / LLMC / local OpenAI
    // compatible) or a model directory with weights. They run in-process
    // (no shell), so they're `internal` and not subject to the allowlist.
    case 'assistant_ask':
      return { ok: true, internal: 'assistant_ask', needs: 'assistant' }
    case 'assistant_status':
      return { ok: true, internal: 'assistant_status', needs: 'assistant' }
    case 'assistant_summarize':
      return { ok: true, internal: 'assistant_summarize', needs: 'assistant' }
    case 'assistant_plan':
      return { ok: true, internal: 'assistant_plan', needs: 'assistant' }
    case 'assistant_auditor':
      return { ok: true, internal: 'assistant_auditor', needs: 'assistant' }
    default:
      return { ok: false, reason: `Unknown intent: ${task.intent}` }
  }
}

// ── Assistant (local LLM) runtime ─────────────────────────────────
// The agent can optionally host a local LLM. Two modes:
//   1. Endpoint: AI_HELPER_MODEL_ENDPOINT=http://127.0.0.1:11434
//      (Ollama / llama-server / LM Studio / anything OpenAI-compatible)
//   2. Directory: AI_HELPER_MODEL_DIR=/path/to/weights (llama.cpp on-device)
// Persona + memory are injected from the configured dirs (default to
// ~/ai-helper/assistant/persona and .../memory) so the model's output is
// shaped by what the user writes.

function assistantContext() {
  const out = { persona: '', memory: '', skills: [] }
  const here = path.dirname(fileURLToPath(import.meta.url))
  const repoAssistant = path.join(here, '..', 'assistant')
  const personaDir = process.env.AI_HELPER_PERSONA_DIR || path.join(repoAssistant, 'persona')
  const memoryDir = process.env.AI_HELPER_MEMORY_DIR || path.join(repoAssistant, 'memory')
  const skillsDir = process.env.AI_HELPER_SKILLS_DIR || path.join(repoAssistant, 'skills')
  if (personaDir) {
    for (const f of ['core.md', 'goals.md']) {
      try { out.persona += `--- persona/${f} ---\n` + readFileSync(path.join(personaDir, f), 'utf-8') + '\n\n' } catch { /* missing */ }
    }
  }
  if (memoryDir) {
    try {
      const log = path.join(memoryDir, 'log.md')
      if (existsSync(log)) out.memory = `--- memory/log.md ---\n` + readFileSync(log, 'utf-8').slice(-20000)
    } catch { /* ignore */ }
  }
  if (skillsDir) {
    try {
      for (const entry of readdirSync(skillsDir)) {
        if (entry.endsWith('.md')) out.skills.push(entry)
      }
    } catch { /* no skills dir */ }
  }
  return out
}

function assistantModel() {
  const openrouterKey = process.env.AI_HELPER_OPENROUTER_KEY
  const openrouterEndpoint = process.env.AI_HELPER_OPENROUTER_ENDPOINT || DEFAULT_OPENROUTER_ENDPOINT
  const localEndpoint = process.env.AI_HELPER_MODEL_ENDPOINT
  const modelDir = process.env.AI_HELPER_MODEL_DIR
  // Cloud (free OpenRouter) wins when a key is set; local otherwise.
  const useOpenrouter = !!openrouterKey
  const model = process.env.AI_HELPER_MODEL_NAME ||
    (useOpenrouter ? DEFAULT_OPENROUTER_MODEL : 'assistant')
  return {
    mode: useOpenrouter ? 'openrouter' : (localEndpoint ? 'local' : (modelDir ? 'dir' : 'none')),
    endpoint: useOpenrouter ? openrouterEndpoint : localEndpoint,
    modelDir,
    model,
    hasKey: useOpenrouter,
    ready: useOpenrouter || !!localEndpoint || !!modelDir,
  }
}

async function assistantComplete(system, user, timeoutMs = 60_000) {
  const m = assistantModel()
  if (!m.ready) {
    return {
      ok: false,
      reason: 'No model configured. Set AI_HELPER_OPENROUTER_KEY (free cloud, recommended) or AI_HELPER_MODEL_ENDPOINT (local Ollama) or AI_HELPER_MODEL_DIR (llama.cpp weights).',
    }
  }
  if (m.mode === 'openrouter') {
    try {
      const { status, json } = await openrouterRequest(m.endpoint, m.model, system, user, process.env.AI_HELPER_OPENROUTER_KEY, timeoutMs)
      if (status !== 200) return { ok: false, reason: `OpenRouter HTTP ${status}: ${JSON.stringify(json).slice(0, 300)}` }
      const text = json?.choices?.[0]?.message?.content ?? ''
      if (!text) return { ok: false, reason: 'OpenRouter returned empty completion' }
      return { ok: true, text, source: `openrouter:${m.model}` }
    } catch (err) {
      return { ok: false, reason: `OpenRouter error: ${err?.message ?? err}` }
    }
  }
  if (m.mode === 'local') {
    try {
      const { status, json } = await hubRequestCompat(m.endpoint, '/chat/completions', {
        model: m.model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        stream: false,
        max_tokens: Number(process.env.AI_HELPER_MODEL_MAX_TOKENS || 512),
      }, timeoutMs)
      if (status !== 200) return { ok: false, reason: `local model endpoint HTTP ${status}: ${JSON.stringify(json).slice(0, 300)}` }
      const text = json?.choices?.[0]?.message?.content ?? ''
      if (!text) return { ok: false, reason: 'model returned empty completion' }
      return { ok: true, text, source: `local:${m.endpoint}` }
    } catch (err) {
      return { ok: false, reason: `local model endpoint error: ${err?.message ?? err}` }
    }
  }
  return {
    ok: false,
    reason: `AI_HELPER_MODEL_DIR set (${m.modelDir}) but llama.cpp is not wired yet. Use AI_HELPER_OPENROUTER_KEY (free cloud) or AI_HELPER_MODEL_ENDPOINT (local Ollama).`,
  }
}

// OpenRouter client (OpenAI-compatible + Bearer auth). The key is read
// from env only; it is NEVER logged or written to disk.
function openrouterRequest(base, model, system, user, key, timeoutMs = 60_000) {
  return new Promise((resolve) => {
    let url
    try { url = new URL(base + '/chat/completions') } catch {
      resolve({ status: 0, json: { error: 'bad OpenRouter URL' } }); return
    }
    const payload = JSON.stringify({
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      stream: false,
      max_tokens: Number(process.env.AI_HELPER_MODEL_MAX_TOKENS || 512),
    })
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload),
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      'HTTP-Referer': 'https://github.com/Drag521/ai-helper',
      'X-Title': 'AI Helper',
    }
    const req = https.request(url, { method: 'POST', headers }, (res) => {
      let data = ''
      res.setEncoding('utf-8')
      res.on('data', (c) => { data += c })
      res.on('end', () => {
        let json = null
        try { json = data ? JSON.parse(data) : null } catch { /* keep raw */ }
        resolve({ status: res.statusCode, json: json ?? { raw: data.slice(0, 500) } })
      })
    })
    req.on('error', (err) => resolve({ status: 0, json: { error: err?.message ?? String(err) } }))
    req.setTimeout(timeoutMs, () => { req.destroy(); resolve({ status: 0, json: { error: 'timeout' } }) })
    req.write(payload)
    req.end()
  })
}

// Minimal OpenAI-compatible client (no dep, http only)
function hubRequestCompat(base, p, body, timeoutMs = 60_000) {
  return new Promise((resolve) => {
    let url
    try { url = new URL(base + p) } catch {
      resolve({ status: 0, json: { error: 'bad endpoint URL' } }); return
    }
    const transport = url.protocol === 'https:' ? https : http
    const payload = JSON.stringify(body)
    const req = transport.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
    }, (res) => {
      let data = ''
      res.setEncoding('utf-8')
      res.on('data', (c) => { data += c })
      res.on('end', () => {
        let json = null
        try { json = data ? JSON.parse(data) : null } catch { /* keep raw */ }
        resolve({ status: res.statusCode, json: json ?? { raw: data.slice(0, 500) } })
      })
    })
    req.on('error', (err) => resolve({ status: 0, json: { error: err?.message ?? String(err) } }))
    req.setTimeout(timeoutMs, () => { req.destroy(); resolve({ status: 0, json: { error: 'timeout' } }) })
    req.write(payload)
    req.end()
  })
}

function assistantSystemPrompt(ctx) {
  return [
    'You are a personal assistant running locally on the user\'s hardware.',
    'Be honest about uncertainty. Verify before you claim. Keep answers compact.',
    '',
    '=== PERSONA ===',
    ctx.persona || '(no persona loaded)',
    '=== RECENT MEMORY ===',
    ctx.memory || '(no memory loaded)',
  ].join('\n')
}

async function runAssistantAsk(task, started) {
  const params = task.params ?? {}
  const question = String(params.question ?? '').slice(0, 4000)
  if (!question) {
    return { id: task.id, status: 'fail', exit_code: 400, stdout: '', stderr: 'assistant_ask requires params.question', duration_ms: Date.now() - started }
  }
  const ctx = assistantContext()
  const r = await assistantComplete(assistantSystemPrompt(ctx), question)
  if (!r.ok) {
    return { id: task.id, status: 'fail', exit_code: 501, stdout: '', stderr: r.reason, duration_ms: Date.now() - started }
  }
  // Append to memory log (best-effort)
  const memoryDir = process.env.AI_HELPER_MEMORY_DIR
  if (memoryDir) {
    try {
      const logPath = path.join(memoryDir, 'log.md')
      const stamp = new Date().toISOString()
      const entry = `\n## [${stamp}] ask\nQ: ${question}\nA: ${r.text}\n`
      appendFileSync(logPath, entry)
    } catch { /* ignore */ }
  }
  return {
    id: task.id, status: 'success', exit_code: 0,
    stdout: r.text, stderr: '', duration_ms: Date.now() - started,
  }
}

async function runAssistantStatus(_task, started) {
  const m = assistantModel()
  const ctx = assistantContext()
  const report = {
    model_endpoint: m.endpoint,
    model_dir: m.modelDir,
    model_name: m.model,
    persona_loaded: !!ctx.persona,
    memory_loaded: !!ctx.memory,
    persona_bytes: ctx.persona.length,
    memory_bytes: ctx.memory.length,
  }
  return {
    id: _task.id, status: 'success', exit_code: 0,
    stdout: JSON.stringify(report, null, 2), stderr: '', duration_ms: Date.now() - started,
  }
}

async function runAssistantSummarize(task, started) {
  const params = task.params ?? {}
  const target = String(params.target ?? '').slice(0, 20000)
  if (!target) {
    return { id: task.id, status: 'fail', exit_code: 400, stdout: '', stderr: 'assistant_summarize requires params.target (text or file path)', duration_ms: Date.now() - started }
  }
  let body = target
  if (/^[~/.\/]/.test(target) && existsSync(target)) {
    try { body = readFileSync(target, 'utf-8').slice(0, 20000) } catch { /* fall through */ }
  }
  const ctx = assistantContext()
  const r = await assistantComplete(
    assistantSystemPrompt(ctx) + '\n\nTask: summarize the provided text in 3 bullets, under 150 words total.',
    body,
  )
  if (!r.ok) return { id: task.id, status: 'fail', exit_code: 501, stdout: '', stderr: r.reason, duration_ms: Date.now() - started }
  return { id: task.id, status: 'success', exit_code: 0, stdout: r.text, stderr: '', duration_ms: Date.now() - started }
}

async function runAssistantPlan(task, started) {
  const params = task.params ?? {}
  const goal = String(params.goal ?? '').slice(0, 4000)
  if (!goal) {
    return { id: task.id, status: 'fail', exit_code: 400, stdout: '', stderr: 'assistant_plan requires params.goal', duration_ms: Date.now() - started }
  }
  const ctx = assistantContext()
  const r = await assistantComplete(
    assistantSystemPrompt(ctx) + '\n\nTask: for the goal below, propose THREE approaches — (1) quick (ship in <1h), (2) balanced (this week), (3) robust (long-term). For each: name, steps, risks, and one concrete next action. Be concrete, no filler.',
    goal,
  )
  if (!r.ok) return { id: task.id, status: 'fail', exit_code: 501, stdout: '', stderr: r.reason, duration_ms: Date.now() - started }
  return { id: task.id, status: 'success', exit_code: 0, stdout: r.text, stderr: '', duration_ms: Date.now() - started }
}

async function runAssistantAuditor(task, started) {
  const ctx = assistantContext()
  const m = assistantModel()
  const prompt = [
    'You are the self-auditor. Scan the following persona + memory and flag:',
    '  1. Stale or contradictory goals',
    '  2. Persona rules that conflict with observed behavior in memory',
    '  3. Memory entries that are now wrong or outdated',
    '  4. Skills or watches that are referenced but not present',
    '  5. Any credential or secret that is accidentally logged',
    'Be blunt. One line per finding, prefixed [OK], [WARN], or [CRIT].',
    '',
    '=== CONTEXT ===',
    JSON.stringify({ ...ctx, model: m }, null, 2),
  ].join('\n')
  const r = await assistantComplete(prompt, 'Audit now.')
  if (!r.ok) return { id: task.id, status: 'fail', exit_code: 501, stdout: '', stderr: r.reason, duration_ms: Date.now() - started }
  return { id: task.id, status: 'success', exit_code: 0, stdout: r.text, stderr: '', duration_ms: Date.now() - started }
}

function lanBaselinePath() {
  return process.env.AI_HELPER_LAN_BASELINE || path.join(homedir(), '.ai-helper-lan-baseline.json')
}

function loadLanBaseline() {
  try {
    const parsed = JSON.parse(readFileSync(lanBaselinePath(), 'utf-8'))
    return Array.isArray(parsed.ips) ? parsed.ips : []
  } catch {
    return []
  }
}

function saveLanBaseline(ips) {
  try {
    writeFileSync(lanBaselinePath(), JSON.stringify({ ips, updatedAt: new Date().toISOString() }, null, 2), { mode: 0o600 })
  } catch { /* best effort */ }
}

function readArpTable() {
  const map = new Map()
  try {
    for (const line of readFileSync('/proc/net/arp', 'utf-8').trim().split('\n').slice(1)) {
      const parts = line.trim().split(/\s+/)
      if (parts.length >= 4 && parts[0]) map.set(parts[0], parts[3])
    }
  } catch { /* not available everywhere */ }
  return map
}

function pingOnce(ip) {
  return new Promise((resolve) => {
    const args = process.platform === 'win32' ? ['-n', '1', '-w', '1000', ip] : ['-c', '1', '-W', '1', ip]
    const child = spawn('ping', args, { stdio: 'ignore' })
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(false) }, 2500)
    child.on('error', () => { clearTimeout(timer); resolve(false) })
    child.on('close', (code) => { clearTimeout(timer); resolve(code === 0) })
  })
}

async function runLanScan(task, started) {
  const nets = networkInterfaces()
  let ownIp = null
  for (const [name, addrs] of Object.entries(nets)) {
    const preferred = /^(wlan|eth|en)/i.test(name)
    for (const addr of addrs ?? []) {
      if (addr.family === 'IPv4' && !addr.internal) {
        ownIp = addr.address
        if (preferred) break
      }
    }
    if (ownIp && preferred) break
  }
  if (!ownIp) {
    return {
      id: task.id, status: 'fail', exit_code: 501,
      stdout: '', stderr: 'unsupported: no IPv4 interface found on this node', duration_ms: Date.now() - started,
    }
  }
  const parts = ownIp.split('.')
  const prefix = parts.slice(0, 3).join('.')
  const ownSuffix = Number(parts[3])
  const hosts = []
  for (let i = 1; i <= 254; i++) {
    if (i !== ownSuffix) hosts.push(prefix + '.' + i)
  }
  const responsive = []
  for (let i = 0; i < hosts.length; i += 32) {
    const batch = hosts.slice(i, i + 32)
    const results = await Promise.all(batch.map(async (ip) => ((await pingOnce(ip)) ? ip : null)))
    for (const ip of results) if (ip) responsive.push(ip)
  }
  const arp = readArpTable()
  const devices = await Promise.all(responsive.map(async (ip) => {
    let name = null
    try {
      const names = await Promise.race([
        dnsReverse(ip),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 600)),
      ])
      name = names?.[0] ?? null
    } catch { /* no PTR */ }
    return { ip, mac: arp.get(ip) ?? null, name }
  }))

  const previous = loadLanBaseline()
  const isBaseline = previous.length === 0
  const newDevices = isBaseline ? [] : responsive.filter((ip) => !previous.includes(ip))
  saveLanBaseline(responsive)

  let firstLine = `LAN scan ${prefix}.0/24: ${responsive.length} device(s) up.`
  firstLine += isBaseline ? ' Baseline saved.' : ` New: ${newDevices.length > 0 ? newDevices.join(', ') : 'none'}.`
  const stdout = [firstLine, ...devices.map((d) => `${d.ip}${d.mac ? ' ' + d.mac : ''}${d.name ? ' ' + d.name : ''}`)].join('\n')
  log(`lan_scan ${task.id}: ${firstLine}`)
  return {
    id: task.id, status: 'success', exit_code: 0,
    stdout, stderr: '', duration_ms: Date.now() - started,
  }
}

export function normalizePhone(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '')
  return digits.length > 10 ? digits.slice(-10) : digits
}

function callerBlocklistPath() {
  return process.env.AI_HELPER_CALLER_BLOCKLIST || path.join(homedir(), '.ai-helper-caller-blocklist.txt')
}

export function normalizePhoneFull(raw) {
  return String(raw ?? '').replace(/\D/g, '')
}

function loadBlocklist() {
  try {
    return readFileSync(callerBlocklistPath(), 'utf-8')
      .split('\n')
      .map((line) => normalizePhoneFull(line.trim()))
      .filter((n) => n.length >= 4)
  } catch {
    return []
  }
}

const NANP_AREA_NAMES = {
  '201': 'New Jersey', '202': 'Washington DC', '203': 'Connecticut', '206': 'Seattle WA',
  '210': 'San Antonio TX', '212': 'New York NY', '213': 'Los Angeles CA', '214': 'Dallas TX',
  '216': 'Cleveland OH', '225': 'Baton Rouge LA', '303': 'Denver CO', '312': 'Chicago IL',
  '313': 'Detroit MI', '404': 'Atlanta GA', '412': 'Pittsburgh PA', '414': 'Milwaukee WI',
  '415': 'San Francisco CA', '504': 'New Orleans LA', '512': 'Austin TX', '617': 'Boston MA',
  '615': 'Nashville TN', '619': 'San Diego CA', '651': 'Minneapolis MN', '702': 'Las Vegas NV',
  '704': 'Charlotte NC', '713': 'Houston TX', '801': 'Salt Lake City UT', '816': 'Kansas City MO',
  '919': 'Raleigh NC', '337': 'Lafayette LA',
}
const TOLL_FREE_AREA_CODES = new Set(['800', '822', '833', '844', '855', '866', '877', '888'])
const COUNTRY_BY_PREFIX = [
  ['44', 'UK'], ['61', 'Australia'], ['49', 'Germany'], ['33', 'France'],
  ['81', 'Japan'], ['86', 'China'], ['91', 'India'], ['55', 'Brazil'], ['52', 'Mexico'],
]

export function classifyNumber(fullDigits) {
  if (!fullDigits) return { region: 'unknown', type: 'unknown' }
  if (fullDigits.startsWith('1') && fullDigits.length === 11) {
    const area = fullDigits.slice(1, 4)
    if (TOLL_FREE_AREA_CODES.has(area)) return { region: 'US/Canada toll-free', type: 'toll-free' }
    const name = NANP_AREA_NAMES[area]
    return { region: name ? `US/Canada · ${name} (${area})` : `US/Canada (${area})`, type: 'landline/mobile (unverifiable)' }
  }
  if (fullDigits.startsWith('1900')) return { region: 'US/Canada premium', type: 'premium-rate' }
  // 10 digits with no leading 0/1: NANP only when the area code is one we
  // actually recognize — otherwise it may be an international local format.
  if (fullDigits.length === 10 && !'01'.includes(fullDigits[0])
      && (TOLL_FREE_AREA_CODES.has(fullDigits.slice(0, 3)) || NANP_AREA_NAMES[fullDigits.slice(0, 3)])) {
    return classifyNumber(`1${fullDigits}`)
  }
  for (const [prefix, name] of COUNTRY_BY_PREFIX) {
    if (fullDigits.startsWith(prefix)) return { region: name, type: 'international' }
  }
  if (fullDigits.startsWith('1')) return { region: 'US/Canada', type: 'unknown' }
  return { region: 'international (unknown country code)', type: 'international' }
}

export async function runCallerLookup(task, started = Date.now()) {
  const params = task.params ?? {}
  const number = normalizePhone(params.number)
  if (number.length < 7) {
    return {
      id: task.id, status: 'fail', exit_code: 400,
      stdout: '', stderr: 'caller_lookup requires params.number (at least 7 digits)', duration_ms: Date.now() - started,
    }
  }

  const fullNumber = normalizePhoneFull(params.number)
  for (const entry of loadBlocklist()) {
    if (fullNumber.startsWith(entry) || number.startsWith(entry) || entry.startsWith(number) || entry === fullNumber) {
      const verdict = `Caller ${String(params.number)}: BLOCKED (your blocklist, match ${entry})`
      log(verdict)
      return { id: task.id, status: 'success', exit_code: 0, stdout: verdict, stderr: '', duration_ms: Date.now() - started }
    }
  }

  if (!commandExists('termux-contact-list')) {
    const reason = 'caller lookup unsupported on this node: termux-contact-list not available (install Termux:API)'
    log(reason)
    return {
      id: task.id, status: 'fail', exit_code: 501,
      stdout: '', stderr: `unsupported: ${reason}`, duration_ms: Date.now() - started,
    }
  }

  let contactName = null
  try {
    const r = spawnSync('termux-contact-list', [], { timeout: 8000, encoding: 'utf-8' })
    const contacts = JSON.parse(r.stdout ?? '[]')
    if (Array.isArray(contacts)) {
      for (const contact of contacts) {
        if (contact.name
            && (normalizePhoneFull(contact.number) === fullNumber || normalizePhone(contact.number) === number)) {
          contactName = contact.name
          break
        }
      }
    }
  } catch { /* fall through to unknown */ }

  const cls = classifyNumber(fullNumber)
  const where = cls.region === 'unknown' ? '' : `${cls.region}, ${cls.type}; `
  const verdict = contactName
    ? `Caller ${String(params.number)}: KNOWN CONTACT ${contactName}`
    : `Caller ${String(params.number)}: UNKNOWN — ${where}no match in contacts or blocklist`
  log(verdict)
  return { id: task.id, status: 'success', exit_code: 0, stdout: verdict, stderr: '', duration_ms: Date.now() - started }
}

async function executeTask(task) {
  const started = Date.now()
  const mode = process.env.AI_HELPER_MODE === 'A' ? 'A' : 'B'

  let command = task.command
  if (task.intent) {
    const resolved = resolveIntent(task)
    if (!resolved.ok) {
      log(`unsupported intent ${task.id}: ${resolved.reason}`)
      return {
        id: task.id, status: 'fail', exit_code: 501,
        stdout: '', stderr: `unsupported: ${resolved.reason}`, duration_ms: Date.now() - started,
      }
    }
    if (resolved.internal === 'caller_lookup') {
      return runCallerLookup(task, started)
    }
    if (resolved.internal === 'lan_scan') {
      return runLanScan(task, started)
    }
    // ── Assistant (local LLM) intents — run in-process, no shell ──────
    if (resolved.internal === 'assistant') {
      const m = assistantModel()
      if (!m.ready) {
        const r = {
          id: task.id, status: 'fail', exit_code: 501,
          stdout: '', stderr: 'no model configured: set AI_HELPER_MODEL_ENDPOINT or AI_HELPER_MODEL_DIR',
          duration_ms: Date.now() - started,
        }
        log(r.stderr)
        return r
      }
      switch (task.intent) {
        case 'assistant_ask':        return runAssistantAsk(task, started)
        case 'assistant_status':     return runAssistantStatus(task, started)
        case 'assistant_summarize':  return runAssistantSummarize(task, started)
        case 'assistant_plan':       return runAssistantPlan(task, started)
        case 'assistant_auditor':    return runAssistantAuditor(task, started)
        default:
          return {
            id: task.id, status: 'fail', exit_code: 501,
            stdout: '', stderr: `assistant intent ${task.intent} not implemented`, duration_ms: Date.now() - started,
          }
      }
    }
    if (!commandExists(resolved.needs)) {
      const reason = `intent ${task.intent} unsupported on this node: ${resolved.needs} not available`
      log(reason)
      return {
        id: task.id, status: 'fail', exit_code: 501,
        stdout: '', stderr: `unsupported: ${reason}`, duration_ms: Date.now() - started,
      }
    }
    command = resolved.command
  }

  const check = isAllowed(command, mode)
  if (!check.ok) {
    log(`blocked task ${task.id}: ${check.reason}`)
    return {
      id: task.id, status: 'fail', exit_code: 403,
      stdout: '', stderr: check.reason, duration_ms: Date.now() - started,
    }
  }
  log(`running task ${task.id}: ${command.slice(0, 120)}`)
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

// ── Main ──────────────────────────────────────────────────────────
function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--hub') args.hub = argv[++i]
    else if (a === '--name') args.name = argv[++i]
    else if (a === '--token') args.token = argv[++i]
    else if (a === '--register') args.register = true
    else if (a === '--capabilities') args.capabilities = true
    else if (a === '--check') args.check = true
    else if (a === '--help' || a === '-h') args.help = true
  }
  return args
}

const USAGE = `AI Helper roaming node agent (zero dependencies)

  node agent/ai-helper-agent.mjs --hub http://localhost:13000 --name my-laptop
  node agent/ai-helper-agent.mjs --capabilities   # what this machine advertises
  node agent/ai-helper-agent.mjs --check          # one heartbeat, then exit
  node agent/ai-helper-agent.mjs --register       # force re-registration

Env: AI_HELPER_HUB_URL, AI_HELPER_NODE_TOKEN, AI_HELPER_NODE_NAME,
     AI_HELPER_AGENT_CONFIG, AI_HELPER_MODE=A|B (default B),
     AI_HELPER_SHELL.  See ARCHITECTURE.md.
`

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) { console.log(USAGE); return }
  if (args.capabilities) {
    console.log(JSON.stringify(detectCapabilities(), null, 2))
    return
  }

  const cfg = loadConfig()
  hubUrl = (args.hub || process.env.AI_HELPER_HUB_URL || cfg.hubUrl || '').replace(/\/$/, '')
  nodeToken = args.token || process.env.AI_HELPER_NODE_TOKEN || cfg.nodeToken || ''

  if (!hubUrl) {
    console.error('No hub URL. Pass --hub <url> or set AI_HELPER_HUB_URL.')
    console.error(USAGE)
    process.exit(2)
  }

  if (args.register || !nodeToken) {
    const name = args.name || process.env.AI_HELPER_NODE_NAME || cfg.name || hostname()
    log(`registering with hub at ${hubUrl} as "${name}"...`)
    const { status, json } = await hubRequest('POST', '/api/nodes', { name })
    if (status !== 201 || !json?.token) {
      console.error(`Registration failed (HTTP ${status}): ${JSON.stringify(json)}`)
      process.exit(1)
    }
    nodeToken = json.token
    cfg.hubUrl = hubUrl
    cfg.nodeToken = nodeToken
    cfg.nodeId = json.node?.id
    cfg.name = json.node?.name || name
    saveConfig(cfg)
    log(`registered as ${cfg.nodeId} — token saved to ${configPath()}`)
  } else {
    cfg.hubUrl = hubUrl
    saveConfig(cfg)
  }

  const caps = detectCapabilities()
  const hb = await hubRequest('POST', '/api/nodes/heartbeat', { capabilities: caps })
  if (hb.status === 401) {
    console.error('Hub rejected this node token (401). Delete the agent config and re-register with --register.')
    process.exit(1)
  }
  if (hb.status !== 200) {
    console.error(`Heartbeat failed (HTTP ${hb.status}): ${JSON.stringify(hb.json)}`)
    process.exit(1)
  }
  log(`connected to hub. platform=${caps.platform}/${caps.arch} shell=${caps.shell} commands=[${caps.commands.join(', ')}] mode=${process.env.AI_HELPER_MODE === 'A' ? 'A (live)' : 'B (safe)'}`)

  if (args.check) {
    console.log(JSON.stringify({ ok: true, hub: hubUrl, capabilities: caps }, null, 2))
    return
  }

  let stopping = false
  const stop = () => { if (!stopping) { stopping = true; log('shutting down after current task...') } }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)

  let lastHeartbeat = Date.now()
  let backoff = 2000
  while (!stopping) {
    try {
      backoff = 2000
      if (Date.now() - lastHeartbeat > 15_000) {
        const r = await hubRequest('POST', '/api/nodes/heartbeat', { capabilities: detectCapabilities() })
        if (r.status === 200) lastHeartbeat = Date.now()
        else log(`heartbeat HTTP ${r.status}`)
      }
      const { status, json } = await hubRequest('GET', '/api/nodes/tasks')
      if (status === 401) {
        console.error('Hub rejected this node token (401). Re-register with --register.')
        process.exit(1)
      }
      const task = json?.task
      if (task) {
        const result = await executeTask(task)
        const rep = await hubRequest('POST', '/api/nodes/tasks/result', result)
        if (rep.status !== 200) log(`result report HTTP ${rep.status}: ${JSON.stringify(rep.json)}`)
      } else {
        await sleep(2000)
      }
    } catch (err) {
      log(`loop error: ${err?.message ?? err} — retrying in ${backoff / 1000}s`)
      await sleep(backoff)
      backoff = Math.min(30_000, backoff * 2)
    }
  }
  log('stopped.')
}

let isMain = false
try {
  // Compare realpaths: on Android /data/user/0/... aliases /data/data/...,
  // so a raw import.meta.url vs argv[1] string match can miss.
  isMain = !!process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
} catch { isMain = false }
if (isMain) {
  main().catch((err) => {
    console.error(`[ai-helper-agent] fatal: ${err?.stack ?? err}`)
    process.exit(1)
  })
}
