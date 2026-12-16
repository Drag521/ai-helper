// Minimal behavioral test for the caller_lookup helpers. Run:
//   node scripts-dev/caller-lookup.test.mjs
// Uses a fake termux-contact-list on PATH so it works on any machine.
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

process.env.AI_HELPER_CALLER_BLOCKLIST = join(tmpdir(), `caller-bl-${Date.now()}.txt`)
writeFileSync(process.env.AI_HELPER_CALLER_BLOCKLIST, '# comment\n1800555\n+447700900123\n')

const bin = mkdtempSync(join(tmpdir(), 'caller-bin-'))
const shim = join(bin, 'termux-contact-list')
writeFileSync(shim, `#!/bin/sh
echo '[{"name":"Dana","number":"(512) 555-1234"},{"name":"Intl Friend","number":"+44 7700 900123"}]'
`)
import { chmodSync } from 'fs'
chmodSync(shim, 0o755)
process.env.PATH = `${bin}:${process.env.PATH}`

const { classifyNumber, runCallerLookup } = await import('../agent/ai-helper-agent.mjs')

let failures = 0
const check = (name, actual, expected) => {
  const ok = actual === expected
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` — got "${actual}", want "${expected}"`}`)
}

// classifyNumber
check('nanp 11-digit', classifyNumber('15125551234').region, 'US/Canada · Austin TX (512)')
check('nanp 10-digit heuristic', classifyNumber('5125551234').region, 'US/Canada · Austin TX (512)')
check('toll-free', classifyNumber('18005551212').type, 'toll-free')
check('toll-free 10-digit', classifyNumber('8005551212').type, 'toll-free')
check('uk', classifyNumber('447700900123').region, 'UK')
check('france', classifyNumber('33142687989').region, 'France')
check('unknown cc', classifyNumber('999123456789').region, 'international (unknown country code)')
check('unknown 10-digit non-nanp area', classifyNumber('9991234567').region, 'international (unknown country code)')

// runCallerLookup verdicts
const t = (n) => ({ id: 't1', intent: 'caller_lookup', params: { number: n } })
check('blocked verdict', (await runCallerLookup(t('+18005551212'))).stdout, 'Caller +18005551212: BLOCKED (your blocklist, match 1800555)')
check('intl blocklist', (await runCallerLookup(t('+447700900123'))).stdout, 'Caller +447700900123: BLOCKED (your blocklist, match 447700900123)')
check('known contact', (await runCallerLookup(t('+15125551234'))).stdout, 'Caller +15125551234: KNOWN CONTACT Dana')
check('intl contact', (await runCallerLookup(t('+447700900124'))).stdout, 'Caller +447700900124: UNKNOWN — UK, international; no match in contacts or blocklist')
check('unknown nanp verdict', (await runCallerLookup(t('+19195551234'))).stdout, 'Caller +19195551234: UNKNOWN — US/Canada · Raleigh NC (919), landline/mobile (unverifiable); no match in contacts or blocklist')

rmSync(bin, { recursive: true, force: true })
rmSync(process.env.AI_HELPER_CALLER_BLOCKLIST, { force: true })
if (failures) { console.error(`${failures} failure(s)`); process.exit(1) }
console.log('ALL PASS')
