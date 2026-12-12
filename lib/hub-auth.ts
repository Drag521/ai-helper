// Hub auth helpers. See ARCHITECTURE.md ("Security").
//
// - Nodes authenticate with their per-node bearer token (issued at
//   registration, stored hashed — see lib/hub-store.ts).
// - Admin endpoints (create tasks, list nodes) check env
//   AI_HELPER_HUB_TOKEN when it is set; when unset they allow requests
//   (local/trusted-network mode). Set the env var before exposing the hub.
import type { NextRequest } from 'next/server'
import { findNodeByToken, type NodeRecord } from './hub-store'

export function getBearerToken(req: NextRequest): string {
  const auth = req.headers.get('authorization') ?? ''
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim()
  return req.headers.get('x-hub-token')?.trim() ?? ''
}

export function isAdminRequest(req: NextRequest): boolean {
  const expected = process.env.AI_HELPER_HUB_TOKEN
  if (!expected) return true // local/trusted mode
  return getBearerToken(req) === expected
}

export async function authenticateNode(req: NextRequest): Promise<NodeRecord | null> {
  return findNodeByToken(getBearerToken(req))
}
