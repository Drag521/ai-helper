import { existsSync } from 'fs'

const CANDIDATES = ['/bin/bash', '/system/bin/sh', '/bin/sh']

/**
 * Pick a shell that actually exists on this machine.
 * Hard-coding '/bin/bash' breaks on Android (no /bin/bash there)
 * and anywhere else bash lives elsewhere. Override with AI_HELPER_SHELL.
 * Returns undefined to let child_process fall back to its default.
 */
export function resolveShell(): string | undefined {
  const override = process.env.AI_HELPER_SHELL
  if (override && existsSync(override)) return override
  return CANDIDATES.find((p) => existsSync(p))
}
