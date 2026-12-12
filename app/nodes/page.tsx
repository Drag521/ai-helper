'use client'

import { useCallback, useEffect, useState } from 'react'
import { PROJECTS } from '@/lib/projects'
import type { NodeRecord, TaskRecord } from '@/lib/hub-store'

type PublicNode = Omit<NodeRecord, 'tokenHash'> & { online: boolean }

const STATUS_COLORS: Record<TaskRecord['status'], string> = {
  queued: 'var(--amber)',
  running: 'var(--cyan)',
  success: 'var(--green)',
  fail: 'var(--red)',
}

function adminHeaders(): Record<string, string> {
  try {
    const token = localStorage.getItem('hubAdminToken')
    return token ? { 'x-hub-token': token } : {}
  } catch {
    return {}
  }
}

export default function NodesPage() {
  const [nodes, setNodes] = useState<PublicNode[]>([])
  const [tasks, setTasks] = useState<TaskRecord[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  const [adminToken, setAdminToken] = useState('')
  const [command, setCommand] = useState('')
  const [requires, setRequires] = useState('')
  const [timeoutSeconds, setTimeoutSeconds] = useState('30')
  const [targetNode, setTargetNode] = useState('')
  const [projectId, setProjectId] = useState('')
  const [stepId, setStepId] = useState('')
  const [creating, setCreating] = useState(false)
  const [notice, setNotice] = useState('')

  const selectedProject = PROJECTS.find(p => p.id === projectId)
  const selectedStep = selectedProject?.plan.steps.find(s => s.step_id === stepId)

  const fetchAll = useCallback(async () => {
    try {
      const headers = adminHeaders()
      const [nodesRes, tasksRes] = await Promise.all([
        fetch('/api/nodes', { headers }),
        fetch('/api/tasks', { headers }),
      ])
      const nodesJson = await nodesRes.json().catch(() => ({}))
      const tasksJson = await tasksRes.json().catch(() => ({}))
      if (!nodesRes.ok) throw new Error(nodesJson.error || `nodes HTTP ${nodesRes.status}`)
      if (!tasksRes.ok) throw new Error(tasksJson.error || `tasks HTTP ${tasksRes.status}`)
      setNodes(nodesJson.nodes ?? [])
      setTasks(tasksJson.tasks ?? [])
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

  async function createTask(e: React.FormEvent) {
    e.preventDefault()
    const finalCommand = command.trim() || selectedStep?.command || ''
    if (!finalCommand) {
      setNotice('Type a command or pick a project step first.')
      return
    }
    setCreating(true)
    setNotice('')
    try {
      const res = await fetch('/api/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...adminHeaders() },
        body: JSON.stringify({
          command: finalCommand,
          timeout_seconds: Number(timeoutSeconds) || 30,
          requires: requires.split(',').map(s => s.trim()).filter(Boolean),
          node_id: targetNode || null,
          project_id: projectId || undefined,
          step_id: selectedStep?.step_id,
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`)
      setNotice(`Task queued: ${json.task?.id ?? ''}`)
      setCommand('')
      await fetchAll()
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err))
    } finally {
      setCreating(false)
    }
  }

  const nodeName = (id?: string | null) =>
    id ? (nodes.find(n => n.id === id)?.name ?? id.slice(0, 14)) : 'any capable node'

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

  return (
    <div style={{ maxWidth: 980 }}>
      <div style={{ marginBottom: 24 }}>
        <div style={{ color: 'var(--green)', fontSize: 20, fontWeight: 700, letterSpacing: '0.05em' }}>
          [{'<>' }] NODES — CHAMELEON HUB
        </div>
        <div style={{ color: 'var(--green-dim)', fontSize: 12, marginTop: 4, lineHeight: 1.6 }}>
          Devices running the roaming agent register here, advertise what they can do,
          and pick up queued tasks. See <span style={{ color: 'var(--green)' }}>ARCHITECTURE.md</span> for the design.
        </div>
      </div>

      {error && (
        <div style={{ color: 'var(--red)', border: '1px solid var(--red)', padding: '10px 14px', marginBottom: 16, fontSize: 12 }}>
          ERROR: {error}
        </div>
      )}

      {/* Admin token (only needed if AI_HELPER_HUB_TOKEN is set on the hub) */}
      <div style={{ border: '1px solid var(--border)', background: 'var(--surface)', padding: 16, marginBottom: 24 }}>
        <div style={{ color: 'var(--green-dim)', fontSize: 11, marginBottom: 8 }}>
          ADMIN TOKEN — only needed if the hub has AI_HELPER_HUB_TOKEN set
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            style={inputStyle}
            type="password"
            placeholder="(empty = trusted local mode)"
            value={adminToken}
            onChange={e => saveToken(e.target.value)}
          />
        </div>
      </div>

      {/* Nodes */}
      <div style={{ color: 'var(--green-dim)', fontSize: 11, marginBottom: 12 }}>
        REGISTERED NODES ({nodes.length})
      </div>
      {loading && <div style={{ color: 'var(--green-dim)', fontSize: 12 }}>scanning for nodes…</div>}
      {!loading && nodes.length === 0 && (
        <div style={{ border: '1px dashed var(--border)', padding: 16, fontSize: 12, color: 'var(--green-dim)', lineHeight: 1.7, marginBottom: 24 }}>
          No nodes yet. On any device with Node.js ≥ 18, run:<br />
          <span style={{ color: 'var(--green)' }}>node agent/ai-helper-agent.mjs --hub http://THIS-HUB:13000 --name my-device</span><br />
          It registers itself, reports its capabilities, and starts working.
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 12, marginBottom: 32 }}>
        {nodes.map(node => (
          <div key={node.id} style={{ border: '1px solid var(--border)', background: 'var(--surface)', padding: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ color: 'var(--green)', fontWeight: 700, fontSize: 13 }}>{node.name}</span>
              <span style={{ color: node.online ? 'var(--green)' : 'var(--muted)', fontSize: 10 }}>
                {node.online ? '● ONLINE' : '○ OFFLINE'}
              </span>
            </div>
            <div style={{ color: 'var(--green-dim)', fontSize: 11, marginTop: 8, lineHeight: 1.7 }}>
              {node.capabilities ? (
                <>
                  <div>{node.capabilities.platform}/{node.capabilities.arch} · {node.capabilities.hostname} · {node.capabilities.nodeVersion}</div>
                  <div>shell: {node.capabilities.shell ?? '?'}</div>
                  <div style={{ marginTop: 6 }}>
                    {node.capabilities.commands.map(c => (
                      <span key={c} style={{ border: '1px solid var(--border)', padding: '1px 6px', marginRight: 4, marginBottom: 4, display: 'inline-block', color: 'var(--green)' }}>{c}</span>
                    ))}
                  </div>
                </>
              ) : (
                <div>no capabilities reported yet — node has not heartbeated</div>
              )}
              <div style={{ color: 'var(--muted)', marginTop: 6 }}>
                last seen: {node.lastSeenAt ? new Date(node.lastSeenAt).toLocaleString() : 'never'}
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Create task */}
      <form onSubmit={createTask} style={{ border: '1px solid var(--border)', background: 'var(--surface)', padding: 16, marginBottom: 32 }}>
        <div style={{ color: 'var(--green-dim)', fontSize: 11, marginBottom: 12 }}>QUEUE A TASK</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 12 }}>
          <select style={inputStyle} value={projectId} onChange={e => { setProjectId(e.target.value); setStepId('') }}>
            <option value="">— project (optional) —</option>
            {PROJECTS.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <select style={inputStyle} value={stepId} onChange={e => setStepId(e.target.value)} disabled={!selectedProject}>
            <option value="">— step (optional) —</option>
            {selectedProject?.plan.steps.map(s => (
              <option key={s.step_id} value={s.step_id}>{s.step_id}: {s.tool_name}</option>
            ))}
          </select>
        </div>
        <input
          style={{ ...inputStyle, marginBottom: 12 }}
          placeholder={selectedStep ? selectedStep.command : 'command, e.g. df -h  (overrides step command)'}
          value={command}
          onChange={e => setCommand(e.target.value)}
        />
        <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr', gap: 12, marginBottom: 12 }}>
          <input style={inputStyle} placeholder="requires (comma list, e.g. adb, docker)" value={requires} onChange={e => setRequires(e.target.value)} />
          <input style={inputStyle} type="number" min="1" max="600" placeholder="timeout s" value={timeoutSeconds} onChange={e => setTimeoutSeconds(e.target.value)} />
          <select style={inputStyle} value={targetNode} onChange={e => setTargetNode(e.target.value)}>
            <option value="">any capable node</option>
            {nodes.map(n => <option key={n.id} value={n.id}>{n.name}</option>)}
          </select>
        </div>
        <button type="submit" disabled={creating} className="btn-primary" style={{ opacity: creating ? 0.5 : 1 }}>
          {creating ? 'QUEUING…' : 'QUEUE TASK'}
        </button>
        {notice && <span style={{ color: 'var(--amber)', fontSize: 12, marginLeft: 12 }}>{notice}</span>}
      </form>

      {/* Tasks */}
      <div style={{ color: 'var(--green-dim)', fontSize: 11, marginBottom: 12 }}>
        TASK QUEUE ({tasks.length})
      </div>
      {tasks.length === 0 && (
        <div style={{ color: 'var(--muted)', fontSize: 12 }}>No tasks yet.</div>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {tasks.map(task => (
          <div key={task.id} style={{ border: '1px solid var(--border)', background: 'var(--surface)', padding: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <span style={{ color: STATUS_COLORS[task.status], fontSize: 11, fontWeight: 700 }}>
                {task.status.toUpperCase()}
              </span>
              <span style={{ color: 'var(--muted)', fontSize: 10 }}>
                {task.project_id ?? ''}{task.step_id ? `/${task.step_id}` : ''} · → {nodeName(task.assignedNodeId ?? task.node_id)} · {new Date(task.createdAt).toLocaleString()}
              </span>
            </div>
            <div style={{ color: 'var(--green)', fontSize: 12, marginTop: 6, wordBreak: 'break-all' }}>{task.command}</div>
            {task.requires.length > 0 && (
              <div style={{ color: 'var(--green-dim)', fontSize: 10, marginTop: 4 }}>requires: {task.requires.join(', ')}</div>
            )}
            {task.result && (
              <div style={{ marginTop: 8, fontSize: 11 }}>
                <span style={{ color: task.result.exit_code === 0 ? 'var(--green)' : 'var(--red)' }}>exit {task.result.exit_code}</span>
                <span style={{ color: 'var(--muted)' }}> · {task.result.duration_ms}ms</span>
                {task.result.stdout && (
                  <pre style={{ color: 'var(--white)', marginTop: 6, whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 160, overflowY: 'auto' }}>{task.result.stdout}</pre>
                )}
                {task.result.stderr && (
                  <pre style={{ color: 'var(--red)', marginTop: 6, whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 160, overflowY: 'auto' }}>{task.result.stderr}</pre>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
