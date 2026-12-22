export type ShortcutAction =
  | 'toggleStage'
  | 'discard'
  | 'nextFile'
  | 'prevFile'
  | 'nextPane'
  | 'prevPane'
  | 'commit'

export type Shortcuts = Record<ShortcutAction, string>

export const SHORTCUTS: { action: ShortcutAction; label: string; defaultCombo: string }[] = [
  { action: 'toggleStage', label: 'Stage / unstage selected files', defaultCombo: 'Space' },
  { action: 'discard', label: 'Discard selected unstaged files', defaultCombo: 'Delete' },
  { action: 'nextFile', label: 'Next file', defaultCombo: 'ArrowDown' },
  { action: 'prevFile', label: 'Previous file', defaultCombo: 'ArrowUp' },
  {
    action: 'nextPane',
    label: 'Next pane (staged → unstaged → commit message)',
    defaultCombo: 'Tab'
  },
  {
    action: 'prevPane',
    label: 'Previous pane (also leaves the commit message)',
    defaultCombo: 'Shift+Tab'
  },
  { action: 'commit', label: 'Commit (in the commit message)', defaultCombo: 'Ctrl+Enter' }
]

/** Defaults overlaid with the user's saved changes. */
export function resolveShortcuts(saved?: Record<string, string>): Shortcuts {
  const out = {} as Shortcuts
  for (const s of SHORTCUTS) {
    const v = saved?.[s.action]
    out[s.action] = typeof v === 'string' ? v : s.defaultCombo
  }
  return out
}

/** Only the bindings that differ from their default, for persisting. */
export function shortcutOverrides(map: Shortcuts): Record<string, string> {
  const out: Record<string, string> = {}
  for (const s of SHORTCUTS) if (map[s.action] !== s.defaultCombo) out[s.action] = map[s.action]
  return out
}

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock'])

/** Canonical "Ctrl+Alt+Shift+Key" for a keystroke; null for a bare modifier. Cmd counts as Ctrl. */
export function comboFromEvent(e: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null
  // From the physical key for letters/digits, so Shift+1 is "Shift+1" rather than "Shift+!".
  let key = e.key
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3)
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5)
  else if (key === ' ') key = 'Space'
  else if (key === '+') key = 'Plus'
  else if (key.length === 1) key = key.toUpperCase()
  const parts: string[] = []
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl')
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey) parts.push('Shift')
  parts.push(key)
  return parts.join('+')
}

export function matchesShortcut(e: KeyboardEvent, combo: string): boolean {
  return !!combo && comboFromEvent(e) === combo
}

const KEY_LABELS: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Delete: 'Del'
}

export function formatCombo(combo: string): string {
  if (!combo) return 'Unassigned'
  return combo
    .split('+')
    .map((k) => KEY_LABELS[k] ?? k)
    .join(' + ')
}
