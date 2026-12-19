'use client'
import { useEffect, useRef, useState, useCallback } from 'react'

interface ChatMessage {
  id: string
  conversationId: string
  timestamp: string
  user: string
  assistant: string
  model: string
  endpoint: string
}

export default function AssistantPage() {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [conversationId, setConversationId] = useState<string | null>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  const loadHistory = useCallback(async () => {
    try {
      const res = await fetch('/api/assistant/chat/history')
      if (res.ok) {
        const data = await res.json()
        if (data.messages?.length) {
          setMessages(data.messages)
          setConversationId(data.conversationId || null)
        }
      }
    } catch {
      // History load failure is non-fatal
    }
  }, [])

  useEffect(() => {
    loadHistory()
  }, [loadHistory])

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }

  const sendMessage = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!input.trim() || loading) return

    const userMessage = input.trim()
    setInput('')
    inputRef.current?.focus()

    // Optimistically add user message
    const tempId = 'temp-' + Date.now()
    setMessages(prev => [
      ...prev,
      { id: tempId, conversationId: conversationId || '', timestamp: new Date().toISOString(), user: userMessage, assistant: '', model: '', endpoint: '' },
    ])
    scrollToBottom()

    setLoading(true)
    try {
      const res = await fetch('/api/assistant/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: userMessage,
          conversationId: conversationId || undefined,
        }),
      })

      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        setMessages(prev =>
          prev.map(m =>
            m.id === tempId ? { ...m, assistant: `Error: ${err.error || 'Request failed'}` } : m,
          ),
        )
        return
      }

      const data = await res.json()
      if (data.conversationId && !conversationId) {
        setConversationId(data.conversationId)
      }

      setMessages(prev =>
        prev.map(m =>
          m.id === tempId
            ? { ...m, assistant: data.assistant, model: data.model, endpoint: data.endpoint, id: data.id }
            : m,
        ),
      )
    } catch (err) {
      setMessages(prev =>
        prev.map(m =>
          m.id === tempId
            ? { ...m, assistant: `Error: ${err instanceof Error ? err.message : 'Unknown error'}` }
            : m,
        ),
      )
    } finally {
      setLoading(false)
      scrollToBottom()
    }
  }

  const clearChat = () => {
    setMessages([])
    setConversationId(null)
    inputRef.current?.focus()
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', maxHeight: '100vh' }}>
      {/* Header */}
      <div
        style={{
          padding: '16px 24px',
          borderBottom: '1px solid var(--border)',
          background: 'var(--surface)',
          color: 'var(--green)',
          fontSize: 13,
          fontFamily: 'var(--font-jetbrains), monospace',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 6 }}>
          <span style={{ color: 'var(--green-dim)' }}>●</span>
          <strong>ASSISTANT</strong>
          <span
            style={{
              marginLeft: 'auto',
              fontSize: 11,
              color: 'var(--muted)',
            }}
          >
            {conversationId ? conversationId.slice(0, 8) : 'new'} · {messages.length} msgs
          </span>
        </div>
        <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
          Model: <span style={{ color: 'var(--green)' }}>{messages.length > 0 ? messages[0].model || '—' : 'meta/muse-ember-1.1:free'}</span>{' '}
          · Endpoint: <span style={{ color: 'var(--green-dim)' }}>{messages.length > 0 ? messages[0].endpoint : 'openrouter'}</span>
          <button
            onClick={clearChat}
            style={{
              marginLeft: 16,
              background: 'transparent',
              border: '1px solid var(--border)',
              color: 'var(--muted)',
              padding: '2px 8px',
              fontSize: 10,
              fontFamily: 'inherit',
              cursor: 'pointer',
            }}
          >
            CLEAR
          </button>
        </div>
      </div>

      {/* Messages */}
      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: '24px',
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
          background: '#0A0A0A',
        }}
      >
        {messages.length === 0 && (
          <div style={{ color: 'var(--muted)', fontSize: 12, fontStyle: 'italic', alignSelf: 'center' }}>
            Say something to get started…
          </div>
        )}
        {messages.map((msg) => (
          <div key={msg.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div
              style={{
                background: 'var(--surface-2)',
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: '10px 14px',
                maxWidth: '85%',
                color: 'var(--foreground)',
                fontSize: 13,
                lineHeight: 1.5,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
              }}
            >
              {msg.user}
            </div>
            <div style={{ fontSize: 10, color: 'var(--muted)', marginLeft: 4 }}>
              {new Date(msg.timestamp).toLocaleTimeString()}
            </div>
            {msg.assistant && (
              <div
                style={{
                  background: 'var(--accent-soft)',
                  border: '1px solid var(--accent)',
                  borderRadius: 6,
                  padding: '10px 14px',
                  maxWidth: '85%',
                  color: 'var(--accent-fg)',
                  fontSize: 13,
                  lineHeight: 1.5,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                }}
              >
                {msg.assistant}
              </div>
            )}
          </div>
        ))}
        {loading && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--muted)', fontSize: 12 }}>
            <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: 'var(--green)', animation: 'ping 1s infinite' }}></span>
            assistant typing…
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Input */}
      <div
        style={{
          padding: '16px 24px',
          borderTop: '1px solid var(--border)',
          background: 'var(--surface)',
        }}
      >
        <form
          onSubmit={sendMessage}
          style={{ display: 'flex', gap: 10, alignItems: 'center' }}
        >
          <input
            ref={inputRef}
            className="assistant-input"
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask the assistant…"
            disabled={loading}
            style={{
              flex: 1,
              padding: '10px 14px',
              border: '1px solid var(--border)',
              borderRadius: 6,
              background: '#0A0A0A',
              color: 'var(--foreground)',
              fontSize: 13,
              fontFamily: 'var(--font-jetbrains), monospace',
            }}
          />
          <button
            type="submit"
            disabled={loading || !input.trim()}
            style={{
              padding: '10px 20px',
              background: loading || !input.trim() ? 'var(--muted)' : 'var(--accent)',
              color: loading || !input.trim() ? 'var(--muted)' : 'var(--accent-fg)',
              border: 'none',
              borderRadius: 6,
              cursor: (loading || !input.trim()) ? 'not-allowed' : 'pointer',
              fontSize: 13,
              fontWeight: 600,
              fontFamily: 'inherit',
              whiteSpace: 'nowrap',
            }}
          >
            {loading ? '…' : 'SEND'}
          </button>
        </form>
      </div>

      <style>{`
        @keyframes ping {
          75%, 100% { transform: scale(2); opacity: 0; }
        }
        .assistant-input:focus {
          outline: none;
          border-color: var(--accent);
        }
      `}</style>
    </div>
  )
}
