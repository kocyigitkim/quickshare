// Prevents path traversal when writing files a peer sends us.
// The sender addresses files as "<topLevelName>/rest/of/path"; sanitize
// strips traversal segments, resolveDestination joins them under a fixed
// per-transfer receive root and rejects anything that escapes it.

import { resolve, sep } from 'node:path'

export function sanitizeRelativePath(relativePath: string): string | null {
  if (!relativePath || relativePath.includes('\0')) return null
  const normalized = relativePath.replace(/\\/g, '/')
  const segments = normalized.split('/').filter((s) => s.length > 0)
  if (segments.length === 0) return null
  if (segments.some((s) => s === '.' || s === '..')) return null
  return segments.join('/')
}

export function resolveDestination(receiveRoot: string, sanitizedRelativePath: string): string | null {
  const rootResolved = resolve(receiveRoot)
  const target = resolve(rootResolved, sanitizedRelativePath)
  if (target !== rootResolved && !target.startsWith(rootResolved + sep)) return null
  return target
}

/** True when the absolute `target` is `root` itself or contained inside it. */
export function isWithinRoot(root: string, target: string): boolean {
  const rootResolved = resolve(root)
  return target === rootResolved || target.startsWith(rootResolved + sep)
}
