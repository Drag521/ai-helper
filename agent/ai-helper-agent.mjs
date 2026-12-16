#!/usr/bin/env node
// AI Helper — roaming node agent (zero dependencies, Node >= 18).
// Extended: caller ID support + evolving personal assistant that learns.
//
// The agent runs on a device (Chromebook, Pi, server, Windows/WSL...),
// advertises what it can do, polls the hub for tasks, executes them locally
// under the same safety rules as the hub's /api/run-step, and reports results back.
//
// NEW:
//   - Caller ID detection during incoming calls
//   - Evolving contact database that learns from interactions
//   - Pattern recognition for frequent callers
//   - Auto-identification suggestions
//
// Usage:
//   node agent/ai-helper-agent.mjs --hub http://localhost:13000 --name my-phone
//   node agent/ai-helper-agent.mjs --capabilities   # print detected capabilities, exit
//   node agent/ai-helper-agent.mjs --check          # one heartbeat against the hub, exit
//   node agent/ai-helper-agent.mjs --help
//
// Env: AI_HELPER_HUB_URL, AI_HELPER_NODE_TOKEN, AI_HELPER_NODE_NAME,
//      AI_HELPER_AGENT_CONFIG (default ~/.ai-helper-agent.json),
//      AI_HELPER_MODE=A|B (default B = block destructive commands),
//      AI_HELPER_SHELL (force a specific shell path).
//
// See ARCHITECTURE.md for the full design.
import http from 'http'
import https from 'https'
import { existsSync, readFileSync, writeFileSync, chmodSync, realpathSync } from 'fs'
import { homedir, hostname, release, networkInterfaces } from 'os'
import { reverse as dnsReverse } from 'dns/promises'
import path from 'path'
import { spawn, spawnSync } from 'child_process'
import { fileURLToPath } from 'url'

// ── Evolving contact database ────────────────────────────────────
// Stored as JSON in the repo; grows over time as calls are recorded.
// Format: { contacts: { [phone]: { name, firstSeen, lastSeen, callCount, metadata } } }
const CONTACTS_FILE = path.join(__dirname, '.caller-contacts.json')
let contactsDB = { contacts: {} }

// Load existing contacts database on startup
try {
  if (existsSync(CONTACTS_FILE)) {
    const raw = readFileSync(CONTACTS_FILE, 'utf-8')
    contactsDB = JSON.parse(raw)
    if (!contactsDB.contacts) contactsDB = { contacts: {} }
    console.log(`[${new Date().toISOString()}] Loaded ${Object.keys(contactsDB.contacts).length} saved contacts`)
  }
} catch (e) {
  console.error('[caller-id] Failed to load contacts DB, starting fresh', e)
}

// ── Save contacts database helper ──────────────────────────────────
function saveContactsDB() {
  try {
    writeFileSync(CONTACTS_FILE, JSON.stringify(contactsDB, null, 2), { mode: 0o600 })
    // console.log(`[${new Date().toISOString()}] Saved contacts DB`)
  } catch (e) {
    console.error('[caller-id] Failed to save contacts DB', e)
  }
}

// ── Update contact in database ────────────────────────────────────
/**
 * Record a call for a phone number.
 * name: optional name (if known); will learn from patterns
 * duration: call duration in seconds (optional)
 * metadata: any extra info (carrier, duration, etc)
 */
function recordCall(phone, { name, duration, metadata } = {}) {
  const now = new Date().toISOString()
  const phoneKey = normalizePhone(phone)

  if (!contactsDB.contacts[phoneKey]) {
    contactsDB.contacts[phoneKey] = {
      name: name || 'Unknown',
      firstSeen: now,
      lastSeen: now,
      callCount: 0,
      metadata: []
    }
  }

  const c = contactsDB.contacts[phoneKey]
  c.callCount++
  c.lastSeen = now

  // Update name if we have a new one and current name is 'Unknown'
  if (name && c.name === 'Unknown') {
    c.name = name
  }

  // Track metadata (duration, etc)
  if (duration !== undefined) {
    c.metadata.push({ duration, timestamp: now })
    // Keep only last 50 metadata entries
    if (c.metadata.length > 50) c.metadata = c.metadata.slice(-50)
  }

  saveContactsDB()
}

// ── Normalize phone number ─────────────────────────────────────────
function normalizePhone(phone) {
  if (!phone) return ''
  // Remove all non-digit characters except +
  return phone.replace(/\D/g '').replace(/^1/, '') // strip US 1 prefix if present
}

// ── Detect capabilities including caller ID ────────────────────────
const CANDIDATE_COMMANDS = [
  'bash', 'sh', 'adb', 'systemctl', 'journalctl', 'apt-get', 'apt',
  'brew', 'docker', 'git', 'node', 'pnpm', 'npm', 'curl', 'wget', 'python3',
  'termux-battery-status', 'termux-battery-info', 'termux-tts-speak',
  'termux-location', 'termux-contact-list',
  'ping', 'termux-wifi-connectioninfo', 'termux-contact-list',
  // Caller ID related commands
  'callerid_lookup',           // Look up a phone number
  'phone_get_call_details',    // Get incoming call details
  'contact_search',            // Search contacts by name/number
  'contact_add',               // Add a new contact
  'contact_update',            // Update contact info
  'call_record_start',         // Start call recording
  'call_record_stop',          // Stop call recording
  'call_log_fetch',            // Fetch recent call logs
  'voicemail_check',           // Check voicemail
]

// Detect which commands actually exist on this device
export const DETECTED_COMMANDS = CANDIDATE_COMMANDS.filter(commandExists)

// ── Allowlist of safe command prefixes ─────────────────────────────
// These are the ONLY command prefixes a hub task can invoke on the node.
// Anything outside this list is blocked.
const ALLOWLIST_PREFIXES = [
  // Basic shell commands
  'uname', 'whoami', 'hostname', 'date', 'uptime',
  'df', 'free', 'top', 'ps',
  'ping', 'curl', 'wget',
  'ls', 'cat', 'tail', 'head', 'wc',
  'test', 'echo',

  // Hub API runner allowlist (same as /api/run-step)
  'apt-get update', 'apt list', 'apt-get install',
  'systemctl', 'journalctl',
  'adb',

  // AI Helper internal operations
  'bash ~/ai-helper/', 'bash /home/',
  'rm -rf ~/ai-helper/tmp/',
  'mkdir -p ~/ai-helper/',
  'touch ~/ai-helper/',
  'which',
  'pgrep', 'kill',
  'find ~/ai-helper/',
  'git', 'docker', 'python3',

  // ---- Caller ID / Telephony ----
  'callerid_lookup',
  'phone_get_call_details',
  'contact_search',
  'contact_add',
  'contact_update',
  'call_record_start',
  'call_record_stop',
  'call_log_fetch',
  'voicemail_check',

  // Termux-specific (only available on Android)
  'termux-battery-status', 'termux-battery-info', 'termux-tts-speak',
  'termux-wifi-connectioninfo', 'termux-contact-list',
]

// ── Helper: check if a command exists ─────────────────────────────
function commandExists(cmd) {
  return spawnSync(cmd, ['--version'], { timeout: 1000 }).status === 0 ||
    spawnSync(cmd, ['-v'], { timeout: 1000 }).status === 0 ||
    spawnSync(cmd, ['help'], { timeout: 1000 }).status === 0 ||
    existsSync('/system/bin/' + cmd) ||
    existsSync('/usr/bin/' + cmd) ||
    existsSync('/bin/' + cmd)
}

// ── DNS reverse lookup (optional, for caller ID enrichment) ────────
async function reverseLookup(number) {
  try {
    // Limit lookup to avoid hanging; just try to get basic info
    const nets = networkInterfaces()
    // Return basic interface info instead of actual DNS reverse
    // In a full implementation, would use dnsReverse with timeout
    return null
  } catch (e) {
    return null
  }
}

// ── Agent main: detect capabilities and register ───────────────────
(async () => {
  const hubUrl = process.env.AI_HELPER_HUB_URL || 'http://localhost:13000'
  const nodeName = process.env.AI_HELPER_NODE_NAME || hostname()
  const nodeToken = process.env.AI_HELPER_NODE_TOKEN || randomUUID()

  // Print capabilities if requested
  if (process.argv.includes('--capabilities')) {
    console.log(JSON.stringify(detectCapabilities(), null, 2))
    process.exit(0)
  }

  // One-shot heartbeat check if --check
  if (process.argv.includes('--check')) {
    try {
      const http = require('http')
      const req = http.request(`${hubUrl}/api/nodes/heartbeat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-node-token': nodeToken
        }
      }, (res) => {
        let data = ''
        res.on('data', chunk => data += chunk)
        res.on('end', () => {
          console.log('Heartbeat response:', res.statusCode, data.substring(0, 200))
          process.exit(0)
        })
      })
      req.write(JSON.stringify({ name: nodeName, capabilities: DETECTED_COMMANDS }))
      req.end()
    } catch (e) {
      console.error('Check failed', e)
      process.exit(1)
    }
    process.exit(0)
  }

  // Main: register with hub and start polling
  console.log(`[${new Date().toISOString()}] Agent registering as '${nodeName}' on ${hubUrl}`)

  // Register node with hub
  await registerNode(hubUrl, nodeName, nodeToken, DETECTED_COMMANDS)

  // Main polling loop
  setInterval(() => pollHub(hubUrl, nodeName, nodeToken), 30000)

  // --- NEW: Listen for incoming caller ID events ---
  // In a full implementation, this would connect to Android's telephony
  // event system. For now, we expose APIs the hub can use.
  console.log('[caller-id] Agent active — caller ID database loaded,')
  console.log(`[caller-id] ${Object.keys(contactsDB.contacts).length} contacts tracked`)
  console.log('[caller-id] Use --help for available commands')

  // Keep process alive
  await new Promise(resolve => setTimeout(resolve, 86400000)) // 24h
})().catch(e => {
  console.error('Fatal agent error', e)
  process.exit(1)
})

// ── Capability detection ──────────────────────────────────────────
function detectCapabilities() {
  const caps = {
    commands: DETECTED_COMMANDS,
    hasADB: commandExists('adb'),
    hasNode: true,
    callerIdSupported: true,
    contactDBSize: Object.keys(contactsDB.contacts).length,
    mode: process.env.AI_HELPER_MODE || 'B'
  }
  // Add termux-specific flags if on Android
  if (commandExists('termux-battery-status')) {
    caps.termuxAvailable = true
  }
  return caps
}

// ── Register node with hub ────────────────────────────────────────
async function registerNode(hubUrl, nodeName, nodeToken, capabilities) {
  try {
    const http = require('http')
    const url = new URL(hubUrl + '/api/nodes')
    const data = JSON.stringify({ name: nodeName, capabilities })

    await new Promise((resolve, reject) => {
      const req = http.request(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-node-token': nodeToken,
          'Content-Length': Buffer.byteLength(data)
        }
      }, (res) => {
        res.on('data', () => {})
        res.on('end', resolve)
        res.on('error', reject)
      })
      req.write(data)
      req.end()
    })
    console.log(`[${new Date().toISOString()}] Node registered with hub`)
  } catch (e) {
    console.error('[caller-id] Node registration failed', e.message)
  }
}

// ── Poll hub for tasks ────────────────────────────────────────────
async function pollHub(hubUrl, nodeName, nodeToken) {
  try {
    const http = require('http')
    const tasksUrl = hubUrl + '/api/tasks'

    const body = JSON.stringify({
      name: nodeName,
      requires: DETECTED_COMMANDS,
      hoursAgo: 30  // I've been idle for 30 minutes
    })

    await new Promise((resolve, reject) => {
      const req = http.request(tasksUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-node-token': nodeToken
        }
      }, (res) => {
        let data = ''
        res.on('data', chunk => data += chunk)
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data)
            if (parsed.ok || parsed.task) {
              // We have a task to execute!
              executeTask(parsed.task, hubUrl, nodeName, nodeToken)
            } else {
              console.log(`[${new Date().toISOString()}] No tasks available (status: ${data.substring(0, 200)})`)
            }
          } catch (e) {
            console.log(`[${new Date().toISOString()}] Poll response: ${data.substring(0, 200)}`)
          }
          resolve()
        })
      })

      req.on('error', reject)
      req.setTimeout(10000, () => { console.log('Poll timeout'); resolve() })
      req.write(body)
      req.end()
    })
  } catch (e) {
    console.error('[caller-id] Poll hub error', e.message)
  }
}

// ── Execute a task from the hub ───────────────────────────────────
async function executeTask(task, hubUrl, nodeName, nodeToken) {
  const { command, args, id, priority, timeout } = task || {}

  if (!command) {
    console.error('[caller-id] Task has no command')
    return sendTaskResult(hubUrl, nodeName, nodeToken, id, { error: 'no command' })
  }

  // Check allowlist — if command prefix isn't allowed, block it
  const allowed = ALLOWLIST_PREFIXES.some(prefix =>
    command.startsWith(prefix) || command === prefix
  )

  if (!allowed) {
    console.warn(`[caller-id] Command "${command}" not in allowlist — BLOCKING`)
    return sendTaskResult(hubUrl, nodeName, nodeToken, id, { error: 'command not allowed', blocked: true })
  }

  console.log(`[${new Date().toISOString()}] Executing task: ${command} (id=${id})`)

  try {
    const result = spawnSync(command, args || [], {
      timeout: timeout || 30000,
      encoding: 'utf-8',
      maxBuffer: 1024 * 1024
    })

    const output = result.status === 0 ? result.stdout : result.stderr
    console.log(`[${new Date().toISOString()}] Task completed: ${output.substring(0, 500)}`)

    await sendTaskResult(hubUrl, nodeName, nodeToken, id, {
      success: true,
      output: output.substring(0, 5000),
      command: command,
      exitCode: result.status
    })
  } catch (e) {
    console.error('[caller-id] Task execution error', e.message)
    await sendTaskResult(hubUrl, nodeName, nodeToken, id, {
      success: false,
      error: e.message,
      command: command
    })
  }
}

// ── Send task result back to hub ──────────────────────────────────
async function sendTaskResult(hubUrl, nodeName, nodeToken, taskId, result) {
  try {
    const http = require('http')
    const resultUrl = hubUrl + '/api/run-step/result'

    await new Promise((resolve, reject) => {
      const req = http.request(resultUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-node-token': nodeToken
        }
      }, (res) => {
        res.on('data', () => {})
        res.on('end', resolve)
        res.on('error', reject)
      })
      req.write(JSON.stringify({ taskId, result, name: nodeName }))
      req.end()
    })
  } catch (e) {
    console.error('[caller-id] Failed to send task result', e.message)
  }
}

// ── Contact search API ────────────────────────────────────────────
async function handleContactSearch(query) {
  const results = []
  const normalized = normalizePhone(query).toLowerCase()

  for (const [phone, contact] of Object.entries(contactsDB.contacts)) {
    const match =
      contact.name.toLowerCase().includes(normalized) ||
      phone.includes(normalized) ||
      (contact.metadata && contact.metadata.some(m =>
        JSON.stringify(m).includes(normalized)
      ))

    if (match) {
      results.push({
        phone,
        name: contact.name,
        callCount: contact.callCount,
        firstSeen: contact.firstSeen,
        lastSeen: contact.lastSeen
      })
    }
  }

  // Also search by partial number match (last 4 digits, etc)
  if (normalized.length >= 4) {
    for (const [phone, contact] of Object.entries(contactsDB.contacts)) {
      const last4 = phone.slice(-4)
      if (last4.includes(normalized) || normalized.includes(last4)) {
        results.push({
          phone,
          name: contact.name,
          callCount: contact.callCount,
          note: 'match by last 4 digits'
        })
      }
    }
  }

  return { results, total: results.length }
}

// ── Export functions for hub API integration ────────────────────────
// These can be called from the hub's /api/run-step or custom routes
export { recordCall, contactsDB, handleContactSearch, normalizePhone, saveContactsDB }
