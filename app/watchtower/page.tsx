'use client'

import { useCallback, useEffect, useState } from 'react'
import type { WatchRecord } from '@/lib/watch-store'

const STATE_COLORS: Record<WatchRecord['lastState'], string> = {
  unknown: 'var(--amber)',
  up: 'var(--green)',
  down: 'var(--red)',
}

function adminHeaders(): Record<string, string> {
  try {
    const token = localStorage.getItem('hubAdminToken')
    return token ? { 'x-hub-token': token } : {}
  } catch {
    return {}
  }
}

export default function WatchtowerPage() {
  const [watches, setWatches] = useState<WatchRecord[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState('')

  const [adminToken, setAdminToken] = useState('')
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [kind, setKind] = useState<'status' | 'change'>('status')
  const [intervalSeconds, setIntervalSeconds] = useState('300')
  const [alertUrl, setAlertUrl] = useState('')
  const [enabled, setEnabled] = useState(true)
  const [creating, setCreating] = useState(false)
  const [notice, setNotice] = useState('')

  const [betaContact, setBetaContact] = useState('')
  const [betaUrl, setBetaUrl] = useState('')
  const [betaKind, setBetaKind] = useState<'status' | 'change'>('status')
  const [betaBusy, setBetaBusy] = useState(false)
  const [betaNotice, setBetaNotice] = useState('')

  const fetchAll = useCallback(async () => {
    try {
      const res = await fetch('/api/watchtower', { headers: adminHeaders() })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`)
      setWatches(json.watches ?? [])
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    try { setAdminToken(localStorage.getItem('hubAdminToken') ?? '') } catch { /* ignore */ }
    fetchAll()
    const id = setInterval(fetchAll, 5000)
    return () => clearInterval(id)
  }, [fetchAll])

  function saveToken(token: string) {
    setAdminToken(token)
    try {
      if (token) localStorage.setItem('hubAdminToken', token)
      else localStorage.removeItem('hubAdminToken')
    } catch { /* ignore */ }
    setTimeout(fetchAll, 50)
  }

  async function act(watch: WatchRecord, action: 'check' | 'toggle' | 'delete') {
    if (action === 'delete' && !window.confirm(`Delete watch "${watch.name}"?`)) return
    setBusyId(watch.id)
    setNotice('')
    try {
      let res: Response
      if (action === 'check') {
        res = await fetch(`/api/watchtower/${watch.id}/check`, { method: 'POST', headers: adminHeaders() })
      } else if (action === 'toggle') {
        res = await fetch(`/api/watchtower/${watch.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', ...adminHeaders() },
          body: JSON.stringify({ enabled: !watch.enabled }),
        })
      } else {
        res = await fetch(`/api/watchtower/${watch.id}`, { method: 'DELETE', headers: adminHeaders() })
      }
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`)
      await fetchAll()
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e))
    } finally {
      setBusyId('')
    }
  }

  async function createWatch(e: React.FormEvent) {
    e.preventDefault()
    setCreating(true)
    setNotice('')
    try {
      const res = await fetch('/api/watchtower', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...adminHeaders() },
        body: JSON.stringify({
          name,
          url,
          kind,
          interval_seconds: Number(intervalSeconds) || 300,
          alert_url: alertUrl.trim(),
          enabled,
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`)
      setName('')
      setUrl('')
      setAlertUrl('')
      setNotice(`Watching ${json.watch?.name ?? url} — first check running`)
      await fetchAll()
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err))
    } finally {
      setCreating(false)
    }
  }

  async function requestBetaWatch(e: React.FormEvent) {
    e.preventDefault()
    setBetaBusy(true)
    setBetaNotice('')
    try {
      const res = await fetch('/api/watchtower/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: betaUrl.trim(), kind: betaKind, contact: betaContact.trim() }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`)
      setBetaNotice('Watch requested: ' + (json.watch?.name ?? betaUrl))
      setBetaContact('')
      setBetaUrl('')
      await fetchAll()
    } catch (err) {
      setBetaNotice(err instanceof Error ? err.message : String(err))
    } finally {
      setBetaBusy(false)
    }
  }

  const inputStyle: React.CSSProperties = {
    background: 'var(--surface2)',
    border: '1px solid var(--border)',
    color: 'var(--green)',
    fontFamily: 'inherit',
    fontSize: 12,
    padding: '8px 10px',
    width: '100%',
    boxSizing: 'border-box',
  }

  const smallButton: React.CSSProperties = {
    background: 'transparent',
    border: '1px solid var(--border)',
    color: 'var(--green)',
    fontFamily: 'inherit',
    fontSize: 11,
    padding: '5px 10px',
    cursor: 'pointer',
  }

  return (
    <div style={{ maxWidth: 980 }}>
      <div style={{ marginBottom: 24 }}>
        <div style={{ color: 'var(--green)', fontSize: 20, fontWeight: 700, letterSpacing: '0.05em' }}>
          [!] WATCHTOWER
        </div>
        <div style={{ color: 'var(--green-dim)', fontSize: 12, marginTop: 4, lineHeight: 1.6 }}>
          The hub watches pages for you — up/down status or content changes — and posts to your
          webhook only when something actually changes. No spam on every tick.
        </div>
      </div>

      {error && (
        <div style={{ color: 'var(--red)', border: '1px solid var(--red)', padding: '10px 14px', marginBottom: 16, fontSize: 12 }}>
          ERROR: {error}
        </div>
      )}

      <div style={{ border: '1px solid var(--border)', background: 'var(--surface)', padding: 16, marginBottom: 24 }}>
        <div style={{ color: 'var(--green-dim)', fontSize: 11, marginBottom: 8 }}>
          ADMIN TOKEN — only needed if the hub has AI_HELPER_HUB_TOKEN set
        </div>
        <input
          style={inputStyle}
          type="password"
          placeholder="(empty = trusted local mode)"
          value={adminToken}
          onChange={e => saveToken(e.target.value)}
        />
      </div>

      <form onSubmit={requestBetaWatch} style={{ border: '1px dashed var(--border)', background: 'var(--surface)', padding: 16, marginBottom: 24 }}>
        <div style={{ color: 'var(--green-dim)', fontSize: 11, marginBottom: 8 }}>BETA — REQUEST A WATCH (no account needed)</div>
        <div style={{ color: 'var(--green-dim)', fontSize: 12, marginBottom: 10, lineHeight: 1.6 }}>
          Tell us a page to watch. Checked at least every 5 minutes. Put a webhook URL in Contact to get alerts automatically, or leave a handle/email and we’ll follow up.
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 2fr', gap: 12, marginBottom: 12 }}>
          <input style={inputStyle} placeholder="https://your-site.example" value={betaUrl} onChange={e => setBetaUrl(e.target.value)} required />
          <select style={inputStyle} value={betaKind} onChange={e => setBetaKind(e.target.value as 'status' | 'change')}>
            <option value="status">status only</option>
            <option value="change">+ content changes</option>
          </select>
          <input style={inputStyle} placeholder="contact: webhook URL, email, or handle (optional)" value={betaContact} onChange={e => setBetaContact(e.target.value)} />
        </div>
        <button type="submit" disabled={betaBusy} className="btn-primary" style={{ opacity: betaBusy ? 0.5 : 1 }}>
          {betaBusy ? 'REQUESTING…' : 'REQUEST BETA WATCH'}
        </button>
        {betaNotice && <span style={{ color: 'var(--amber)', fontSize: 12, marginLeft: 12 }}>{betaNotice}</span>}
      </form>

      <form onSubmit={createWatch} style={{ border: '1px solid var(--border)', background: 'var(--surface)', padding: 16, marginBottom: 32 }}>
        <div style={{ color: 'var(--green-dim)', fontSize: 11, marginBottom: 12 }}>NEW WATCH</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 12, marginBottom: 12 }}>
          <input style={inputStyle} placeholder="name, e.g. Docs page" value={name} onChange={e => setName(e.target.value)} required />
          <input style={inputStyle} placeholder="https://example.com/page" value={url} onChange={e => setUrl(e.target.value)} required />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 2fr', gap: 12, marginBottom: 12 }}>
          <select style={inputStyle} value={kind} onChange={e => setKind(e.target.value as 'status' | 'change')}>
            <option value="status">status only (up/down)</option>
            <option value="change">status + content changes</option>
          </select>
          <input style={inputStyle} type="number" min="60" max="86400" placeholder="interval seconds (min 60)" value={intervalSeconds} onChange={e => setIntervalSeconds(e.target.value)} />
          <input style={inputStyle} placeholder="alert webhook URL (optional, e.g. Discord webhook)" value={alertUrl} onChange={e => setAlertUrl(e.target.value)} />
        </div>
        <label style={{ color: 'var(--green-dim)', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 8, marginRight: 16 }}>
          <input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />
          enabled
        </label>
        <button type="submit" disabled={creating} className="btn-primary" style={{ opacity: creating ? 0.5 : 1 }}>
          {creating ? 'ADDING…' : 'START WATCHING'}
        </button>
        {notice && <span style={{ color: 'var(--amber)', fontSize: 12, marginLeft: 12 }}>{notice}</span>}
      </form>

      <div style={{ color: 'var(--green-dim)', fontSize: 11, marginBottom: 12 }}>
        WATCHES ({watches.length})
      </div>
      {loading && <div style={{ color: 'var(--green-dim)', fontSize: 12 }}>scanning the horizon…</div>}
      {!loading && watches.length === 0 && (
        <div style={{ border: '1px dashed var(--border)', padding: 16, fontSize: 12, color: 'var(--green-dim)', lineHeight: 1.7 }}>
          Nothing watched yet. Add a page above — status watches catch outages,
          content watches catch edits. Alerts go to your webhook on transitions only.
        </div>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {watches.map(watch => (
          <div key={watch.id} style={{ border: '1px solid var(--border)', background: 'var(--surface)', padding: 14, opacity: watch.enabled ? 1 : 0.6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ color: 'var(--green)', fontWeight: 700, fontSize: 13 }}>
                {watch.name}
                <span style={{ color: STATE_COLORS[watch.lastState], marginLeft: 10, fontSize: 11 }}>
                  {watch.enabled ? watch.lastState.toUpperCase() : 'PAUSED'}
                </span>
              </span>
              <span style={{ color: 'var(--muted)', fontSize: 10 }}>
                {watch.kind} · every {watch.intervalSeconds}s
                {watch.lastStatusCode ? ` · HTTP ${watch.lastStatusCode}` : ''}
                {watch.consecutiveFailures > 0 ? ` · ${watch.consecutiveFailures} failure(s)` : ''}
              </span>
            </div>
            <div style={{ color: 'var(--green-dim)', fontSize: 12, marginTop: 6, wordBreak: 'break-all' }}>{watch.url}</div>
            <div style={{ color: 'var(--muted)', fontSize: 11, marginTop: 6, lineHeight: 1.7 }}>
              last checked: {watch.lastCheckedAt ? new Date(watch.lastCheckedAt).toLocaleString() : 'never yet'}
              {' · '}next: {watch.enabled ? new Date(watch.nextCheckAt).toLocaleString() : '—'}
              {' · '}last change: {watch.lastChangeAt ? new Date(watch.lastChangeAt).toLocaleString() : '—'}
              {watch.contact ? <span> · contact: {watch.contact}</span> : null}
              {watch.lastError ? <span style={{ color: 'var(--red)' }}> · {watch.lastError}</span> : null}
            </div>
            {watch.events.length > 0 && (
              <div style={{ marginTop: 8, fontSize: 11, color: 'var(--green-dim)', lineHeight: 1.7 }}>
                {watch.events.slice(0, 5).map((event, i) => (
                  <div key={`${event.at}-${i}`}>
                    <span style={{ color: 'var(--muted)' }}>{new Date(event.at).toLocaleString()}</span>{' '}
                    <span style={{ color: event.type === 'down' || event.type === 'alert_failed' ? 'var(--red)' : event.type === 'changed' ? 'var(--amber)' : 'var(--green)' }}>
                      {event.type}
                    </span>{' '}
                    {event.message}
                  </div>
                ))}
              </div>
            )}
            <div style={{ marginTop: 10, display: 'flex', gap: 8 }}>
              <button type="button" style={smallButton} disabled={busyId === watch.id} onClick={() => act(watch, 'check')}>
                {busyId === watch.id ? 'WORKING…' : 'CHECK NOW'}
              </button>
              <button type="button" style={smallButton} disabled={busyId === watch.id} onClick={() => act(watch, 'toggle')}>
                {watch.enabled ? 'PAUSE' : 'RESUME'}
              </button>
              <button type="button" style={{ ...smallButton, color: 'var(--red)', borderColor: 'var(--red)' }} disabled={busyId === watch.id} onClick={() => act(watch, 'delete')}>
                DELETE
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
