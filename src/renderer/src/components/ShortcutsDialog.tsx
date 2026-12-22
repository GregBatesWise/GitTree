import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { Modal } from './Dialog'
import {
  comboFromEvent,
  formatCombo,
  resolveShortcuts,
  SHORTCUTS,
  type ShortcutAction
} from '../lib/shortcuts'

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const shortcuts = useStore((s) => s.shortcuts)
  const setShortcuts = useStore((s) => s.setShortcuts)
  const [recording, setRecording] = useState<ShortcutAction | null>(null)
  const [note, setNote] = useState<string | null>(null)

  // A combination drives one action only, so it is taken off any other holder.
  const assign = (action: ShortcutAction, combo: string): void => {
    const next = { ...shortcuts, [action]: combo }
    const clash = combo && SHORTCUTS.find((s) => s.action !== action && next[s.action] === combo)
    if (clash) next[clash.action] = ''
    setNote(clash ? `${formatCombo(combo)} was removed from "${clash.label}".` : null)
    setShortcuts(next)
  }

  useEffect(() => {
    if (!recording) return
    // Capture phase on window, so the keystroke never reaches the Modal's Escape
    // handler or the working-copy shortcuts behind the dialog.
    const onKey = (e: KeyboardEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') {
        setRecording(null)
        return
      }
      const combo = comboFromEvent(e)
      if (!combo) return
      assign(recording, combo)
      setRecording(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  return (
    <Modal
      title="Keyboard Shortcuts"
      onClose={onClose}
      footer={
        <>
          <button
            className="btn"
            onClick={() => {
              setNote(null)
              setShortcuts(resolveShortcuts())
            }}
          >
            Reset all
          </button>
          <button className="btn btn-primary" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      <p className="modal-note">
        Click a shortcut, then press the new key combination (Esc cancels). Shortcuts apply in the
        working copy view. Next file and Previous file also work in History's changed-file list.
      </p>
      <table className="shortcuts-table">
        <tbody>
          {SHORTCUTS.map((s) => {
            const combo = shortcuts[s.action]
            return (
              <tr key={s.action}>
                <td>{s.label}</td>
                <td>
                  <button
                    className={'shortcut-key' + (recording === s.action ? ' recording' : '')}
                    onClick={() => setRecording(recording === s.action ? null : s.action)}
                  >
                    {recording === s.action ? 'Press keys…' : formatCombo(combo)}
                  </button>
                </td>
                <td className="shortcut-actions">
                  <button
                    className="mini-btn"
                    disabled={combo === s.defaultCombo}
                    title={`Default: ${formatCombo(s.defaultCombo)}`}
                    onClick={() => assign(s.action, s.defaultCombo)}
                  >
                    Reset
                  </button>
                  <button
                    className="mini-btn"
                    disabled={!combo}
                    onClick={() => assign(s.action, '')}
                  >
                    Clear
                  </button>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {note && <p className="modal-note">{note}</p>}
    </Modal>
  )
}
