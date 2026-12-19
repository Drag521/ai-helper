export const runtime = 'nodejs'
// Assistant chat endpoint — one consistent model, persona + memory injected.
// Supports OpenRouter free tier (default) or a local OpenAI-compatible endpoint (Ollama).
import { NextRequest, NextResponse } from 'next/server'
import { readFile, appendFile, mkdir } from 'fs/promises'
import path from 'path'
import { aiHelperHome } from '@/lib/ai-helper-home'

const DEFAULT_MODEL = 'meta/muse-ember-1.1:free'
const DEFAULT_ENDPOINT = 'https://openrouter.ai/api/v1'

const ASSISTANT_DIR = path.join(aiHelperHome(), 'assistant')
const PERSONA_DIR = path.join(ASSISTANT_DIR, 'persona')
const MEMORY_DIR = path.join(ASSISTANT_DIR, 'memory')
const CHAT_HISTORY_FILE = path.join(MEMORY_DIR, 'chat-history.jsonl')

async function readText(filePath: string): Promise<string> {
  try {
    return await readFile(filePath, 'utf-8')
  } catch {
    return ''
  }
}

async function loadPersona(): Promise<string> {
  const [core, goals] = await Promise.all([
    readText(path.join(PERSONA_DIR, 'core.md')),
    readText(path.join(PERSONA_DIR, 'goals.md')),
  ])
  return [core, goals].filter(Boolean).join('\n\n')
}

async function loadMemory(): Promise<string> {
  const log = await readText(path.join(MEMORY_DIR, 'log.md'))
  // Last ~20 KB of memory as context
  return log.length > 20_000 ? log.slice(-20_000) : log
}

function modelConfig() {
  const endpoint = (process.env.AI_HELPER_MODEL_ENDPOINT || DEFAULT_ENDPOINT).replace(/\/+$/, '')
  const modelName = process.env.AI_HELPER_MODEL_NAME || DEFAULT_MODEL
  const apiKey = process.env.AI_HELPER_OPENROUTER_KEY || ''
  const isLocal = endpoint.includes('localhost') || endpoint.includes('127.0.0.1')
  return { endpoint, modelName, apiKey, isLocal }
}

export async function POST(req: NextRequest) {
  let body: { message?: string; conversationId?: string }
  try {
    body = (await req.json()) as { message?: string; conversationId?: string }
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const { message, conversationId } = body
  if (!message || typeof message !== 'string') {
    return NextResponse.json({ error: 'Message is required' }, { status: 400 })
  }

  const [persona, memory] = await Promise.all([loadPersona(), loadMemory()])
  const { endpoint, modelName, apiKey, isLocal } = modelConfig()

  const systemPrompt = `You are a personal AI assistant running on the user's own hardware.

${persona}

## Memory (recent context from your assistant log)
${memory ? `---BEGIN MEMORY---\n${memory}\n---END MEMORY---` : '(No memory yet — this is a fresh start.)'}

## Instructions
- Answer directly and concisely. One line when one line will do. Bullet lists over walls of prose.
- If you need to run a command or edit a file, say so clearly — the user will execute it through the hub.
- Be honest about limitations. Say "don't know" when you don't know. Never confabulate.
- Tone: direct, friendly, a little wry. No corporate filler. No "I'd be happy to help!"`

  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: message },
  ]

  let responseText: string

  try {
    if (isLocal && !apiKey) {
      // Local Ollama / llama.cpp / LM Studio — OpenAI-compatible, no API key
      const res = await fetch(`${endpoint}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: modelName,
          messages,
          temperature: 0.7,
          max_tokens: 1024,
          stream: false,
        }),
      })

      if (!res.ok) {
        throw new Error(`Model endpoint returned ${res.status}: ${await res.text()}`)
      }

      const data = await res.json()
      responseText = data.choices?.[0]?.message?.content || 'No response from model.'
    } else {
      // OpenRouter or other OpenAI-compatible cloud endpoint
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'HTTP-Referer': 'http://localhost:13000',
        'X-Title': 'AI Helper Assistant',
      }
      if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`

      const res = await fetch(`${endpoint}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: modelName,
          messages,
          temperature: 0.7,
          max_tokens: 1024,
        }),
      })

      if (!res.ok) {
        const errorText = await res.text()
        throw new Error(`Model API returned ${res.status}: ${errorText}`)
      }

      const data = await res.json()
      responseText = data.choices?.[0]?.message?.content || 'No response from model.'
    }
  } catch (err) {
    console.error('[assistant/chat] model error:', err)
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : 'Unknown model error',
        status: 'error',
      },
      { status: 502 },
    )
  }

  // Persist conversation to chat history (JSONL)
  const chatEntry = {
    id: crypto.randomUUID(),
    conversationId: conversationId || crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    user: message,
    assistant: responseText,
    model: modelName,
    endpoint: isLocal ? 'local' : 'openrouter',
  }

  try {
    await mkdir(MEMORY_DIR, { recursive: true })
    await appendFile(CHAT_HISTORY_FILE, JSON.stringify(chatEntry) + '\n')

    // Also append a compact summary to the memory log for the training corpus
    await appendFile(
      path.join(MEMORY_DIR, 'log.md'),
      `\n## [chat] ${new Date().toISOString()}\n- User: ${message.slice(0, 300)}\n- Assistant: ${responseText.slice(0, 300)}\n`,
    )
  } catch (err) {
    // Non-fatal: don't fail the whole request if persistence hiccups
    console.error('[assistant/chat] persistence warning:', err)
  }

  return NextResponse.json({ ...chatEntry, status: 'success' })
}

export async function GET() {
  try {
    const history = await readText(CHAT_HISTORY_FILE)
    if (!history.trim()) {
      return NextResponse.json({ messages: [], conversationId: null })
    }

    const lines = history.trim().split('\n')
    const messages: ChatMessage[] = lines
      .map((line) => {
        try {
          return JSON.parse(line) as ChatMessage
        } catch {
          return null
        }
      })
      .filter(Boolean) as ChatMessage[]

    // Group by conversationId, return the most recent conversation
    const byConv = new Map<string, ChatMessage[]>()
    for (const m of messages) {
      const arr = byConv.get(m.conversationId) ?? []
      arr.push(m)
      byConv.set(m.conversationId, arr)
    }

    const sortedConvs = Array.from(byConv.entries()).sort(
      ([, a], [, b]) =>
        new Date(b[b.length - 1].timestamp).getTime() -
        new Date(a[a.length - 1].timestamp).getTime(),
    )

    const [latestConvId, latestMsgs] = sortedConvs[0]

    return NextResponse.json({
      messages: latestMsgs.sort(
        (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
      ),
      conversationId: latestConvId ?? null,
    })
  } catch {
    return NextResponse.json({ messages: [], conversationId: null })
  }
}

// Type for chat history entries
interface ChatMessage {
  id: string
  conversationId: string
  timestamp: string
  user: string
  assistant: string
  model: string
  endpoint: string
}
