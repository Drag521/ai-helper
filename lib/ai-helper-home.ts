// Shared-home resolution — the one place that decides where ai-helper
// runtime state lives (hub.json, watchtower.json, config.json, logs/,
// scripts/).
//
// Why this exists: inside proot-Debian, os.homedir() is /root, but the
// repo (and on the phone, the runtime state) lives in the shared Termux
// home at /data/data/com.termux/files/home/ai-helper. Pointing state at
// /root/ai-helper splits the brain: the hub can't find its scripts and
// writes nodes/tasks to a throwaway rootfs dir.
//
// Resolution order:
//   1. $AI_HELPER_HOME (inner starter exports the resolved repo dir)
//   2. /data/data/com.termux/files/home/ai-helper when it exists (proot)
//   3. ~/ai-helper (desktop / Chromebook / VPS layout, unchanged)
import { homedir } from 'os'
import { existsSync } from 'fs'
import path from 'path'

const TERMUX_SHARED_REPO = '/data/data/com.termux/files/home/ai-helper'

export function aiHelperHome(): string {
  const fromEnv = process.env.AI_HELPER_HOME?.trim()
  if (fromEnv) return fromEnv
  if (existsSync(TERMUX_SHARED_REPO)) return TERMUX_SHARED_REPO
  return path.join(homedir(), 'ai-helper')
}

/** Home dir to expose as $HOME to shells we spawn, so `~/ai-helper/...`
 *  in typed/dispatch commands expands to the real repo inside proot. */
export function shellHomeDir(): string {
  const fromEnv = process.env.AI_HELPER_SHARED_HOME?.trim()
  if (fromEnv) return fromEnv
  if (existsSync(TERMUX_SHARED_REPO)) return '/data/data/com.termux/files/home'
  return homedir()
}
