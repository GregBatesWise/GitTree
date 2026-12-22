// Path helpers usable from both main and renderer (no node:path in the renderer).

/** Git prints `C:/a/b`; bookmarks hold `C:\a\b`. Compare on one form. */
export function normalizePath(p: string): string {
  let n = p.replace(/\\/g, '/').replace(/\/+$/, '')
  // Windows paths are case-insensitive, and a drive letter's case varies by source.
  if (/^[a-zA-Z]:/.test(n)) n = n.toLowerCase()
  return n
}

export function samePath(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!a && !!b && normalizePath(a) === normalizePath(b)
}

/** Last path segment, for display. */
export function baseName(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() || p
}

/** `p` rewritten with the separator style of `like` (backslashes if it has any). */
export function withSeparatorsOf(p: string, like: string): string {
  return like.includes('\\') ? p.replace(/\//g, '\\') : p.replace(/\\/g, '/')
}

/**
 * One spelling per folder, so state and caches keyed by path don't split a
 * folder git reported as `C:/a/b` from the same one picked as `C:\a\b`.
 */
export function canonicalPath(p: string): string {
  if (!/^[a-zA-Z]:[\\/]/.test(p)) return p
  const n = p.replace(/\//g, '\\').replace(/\\+$/, '')
  return /^[a-zA-Z]:$/.test(n) ? n + '\\' : n
}
