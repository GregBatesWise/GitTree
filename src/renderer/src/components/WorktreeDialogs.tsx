import { useMemo, useState, type KeyboardEvent } from 'react'
import { useStore } from '../store'
import { Modal } from './Dialog'
import { baseName, canonicalPath } from '@shared/paths'
import type { WorktreeInfo } from '@shared/types'

export type NewWorktreeMode = 'existing' | 'new' | 'detach'

export interface NewWorktreeInitial {
  mode: NewWorktreeMode
  /** Existing branch to check out or suggested local name for a remote branch. */
  branch?: string
  /** Where a new branch or detached HEAD starts; defaults to HEAD. */
  startPoint?: string
}

/** Folder-safe form of a branch name: `feature/x` -> `feature-x`. */
function slug(name: string): string {
  return name
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/**
 * Suggested home for a new worktree: a `<repo>.worktrees` folder beside the
 * main working tree, so worktrees never sit inside the repository (where they
 * would show up as untracked files) and all of one repo's stay together.
 */
export function suggestWorktreePath(mainPath: string, name: string): string {
  const main = canonicalPath(mainPath).replace(/[\\/]+$/, '')
  const sep = main.includes('\\') ? '\\' : '/'
  const cut = Math.max(main.lastIndexOf('\\'), main.lastIndexOf('/'))
  const parent = cut > 0 ? main.slice(0, cut) : main
  return `${parent}${sep}${baseName(main)}.worktrees${sep}${slug(name) || 'worktree'}`
}

export function NewWorktreeDialog({
  initial,
  onClose
}: {
  initial: NewWorktreeInitial
  onClose: () => void
}) {
  const branches = useStore((s) => s.branches)
  const worktrees = useStore((s) => s.worktrees)
  const active = useStore((s) => s.activeRepoPath)
  const status = useStore((s) => s.status)
  const addWorktree = useStore((s) => s.addWorktree)
  const busy = useStore((s) => s.busy)

  // Only branches not already checked out somewhere can get a worktree of their own.
  const free = useMemo(
    () => branches.filter((b) => !b.isRemote && !b.worktreePath),
    [branches]
  )
  const [mode, setMode] = useState<NewWorktreeMode>(
    initial.mode === 'existing' && !free.length ? 'new' : initial.mode
  )
  const [existing, setExisting] = useState(
    free.find((b) => b.name === initial.branch)?.name ?? free[0]?.name ?? ''
  )
  const [newBranch, setNewBranch] = useState(initial.mode === 'new' ? initial.branch ?? '' : '')
  const [startPoint, setStartPoint] = useState(initial.startPoint ?? status?.branch ?? 'HEAD')
  const [folder, setFolder] = useState<string | null>(null)
  const [open, setOpen] = useState(true)

  const mainPath = worktrees.find((w) => w.main)?.path ?? active ?? ''
  const nameForFolder =
    mode === 'existing' ? existing : mode === 'new' ? newBranch : startPoint.slice(0, 12)
  // Follows the branch name until the user types a folder of their own.
  const path = folder ?? (mainPath && nameForFolder ? suggestWorktreePath(mainPath, nameForFolder) : '')

  const ref = mode === 'existing' ? existing : startPoint.trim()
  const valid =
    !!path.trim() && !!ref && (mode !== 'new' || !!newBranch.trim()) && !busy

  const submit = async (): Promise<void> => {
    if (!valid) return
    const ok = await addWorktree(
      {
        path: path.trim(),
        ref,
        newBranch: mode === 'new' ? newBranch.trim() : undefined,
        detach: mode === 'detach'
      },
      open
    )
    if (ok) onClose()
  }

  const onEnter = (e: KeyboardEvent): void => {
    if (e.key === 'Enter') void submit()
  }

  return (
    <Modal
      title="New Worktree"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!valid} onClick={submit}>
            Create Worktree
          </button>
        </>
      }
    >
      <p className="modal-note">
        A worktree is a second folder with its own checkout of this repository — work on another
        branch there without stashing or switching here. Commits, branches and stashes are shared.
      </p>
      <label className="radio">
        <input
          type="radio"
          checked={mode === 'existing'}
          disabled={!free.length}
          onChange={() => setMode('existing')}
        />
        <span>
          <b>Existing branch</b>
          {!free.length && ' — every local branch is already checked out somewhere'}
        </span>
      </label>
      {mode === 'existing' && (
        <label>
          Branch
          <select value={existing} onChange={(e) => setExisting(e.target.value)}>
            {free.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="radio">
        <input type="radio" checked={mode === 'new'} onChange={() => setMode('new')} />
        <span>
          <b>New branch</b>
        </span>
      </label>
      {mode === 'new' && (
        <label>
          New branch name
          <input
            type="text"
            autoFocus
            value={newBranch}
            placeholder="feature/my-change"
            onChange={(e) => setNewBranch(e.target.value)}
            onKeyDown={onEnter}
          />
        </label>
      )}
      <label className="radio">
        <input type="radio" checked={mode === 'detach'} onChange={() => setMode('detach')} />
        <span>
          <b>Detached HEAD</b> — just look at a commit, no branch
        </span>
      </label>
      {mode !== 'existing' && (
        <label>
          Start from (branch, tag or commit)
          <input
            type="text"
            value={startPoint}
            onChange={(e) => setStartPoint(e.target.value)}
            onKeyDown={onEnter}
          />
        </label>
      )}
      <label>
        Folder
        <input
          type="text"
          value={path}
          spellCheck={false}
          onChange={(e) => setFolder(e.target.value)}
          onKeyDown={onEnter}
        />
      </label>
      <label className="check">
        <input type="checkbox" checked={open} onChange={(e) => setOpen(e.target.checked)} />
        Open the worktree once it is created
      </label>
    </Modal>
  )
}

export function RemoveWorktreeDialog({
  worktree,
  onClose
}: {
  worktree: WorktreeInfo
  onClose: () => void
}) {
  const removeWorktree = useStore((s) => s.removeWorktree)
  const branches = useStore((s) => s.branches)
  const busy = useStore((s) => s.busy)

  const branch = branches.find((b) => !b.isRemote && b.name === worktree.branch)
  const dirty = (worktree.changes ?? 0) > 0
  // git refuses without --force in either case; make the user say so.
  const needsForce = dirty || worktree.locked
  const [force, setForce] = useState(false)
  const [deleteBranch, setDeleteBranch] = useState(false)
  const [forceBranch, setForceBranch] = useState(false)

  const submit = async (): Promise<void> => {
    const ok = await removeWorktree(
      worktree,
      force,
      deleteBranch && worktree.branch ? { name: worktree.branch, force: forceBranch } : undefined
    )
    if (ok) onClose()
  }

  return (
    <Modal
      title="Delete Worktree"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-danger"
            disabled={!!busy || (needsForce && !force)}
            onClick={submit}
          >
            {force ? 'Force Delete' : 'Delete Worktree'}
          </button>
        </>
      }
    >
      <div className="dialog-subject" title={worktree.path}>
        <span className="ico">⎇</span>
        <span className="dialog-subject-name">{worktree.branch ?? '(detached HEAD)'}</span>
      </div>
      <p className="modal-note">
        Deletes this folder and its contents:
        <br />
        <code style={{ overflowWrap: 'anywhere' }}>{worktree.path}</code>
      </p>
      <p className="modal-note">
        {worktree.current && 'GitTree will switch to another worktree first. '}
        {worktree.branch
          ? deleteBranch ? 'The local branch will also be deleted.' : 'The local branch will be kept.'
          : 'Commits made on detached HEAD may become unreachable.'}
      </p>
      {dirty && (
        <p className="modal-note modal-warn">
          It has {worktree.changes} uncommitted change{worktree.changes === 1 ? '' : 's'}, which
          will be lost.
        </p>
      )}
      {worktree.locked && (
        <p className="modal-note modal-warn">
          It is locked{worktree.lockReason ? `: ${worktree.lockReason}` : ''}.
        </p>
      )}
      {needsForce && (
        <label className="check">
          <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />
          Force delete — {dirty ? 'discard its changes' : ''}
          {dirty && worktree.locked ? ' and ' : ''}
          {worktree.locked ? 'ignore the lock' : ''}
        </label>
      )}
      {worktree.branch && (
        <label className="check">
          <input
            type="checkbox"
            checked={deleteBranch}
            onChange={(e) => setDeleteBranch(e.target.checked)}
          />
          Also delete branch <code>{worktree.branch}</code>
          {branch?.gone && <span className="gone-badge">gone</span>}
        </label>
      )}
      {worktree.branch && deleteBranch && (
        <label className="check indent">
          <input
            type="checkbox"
            checked={forceBranch}
            onChange={(e) => setForceBranch(e.target.checked)}
          />
          Even if it is not merged (<code>-D</code>)
        </label>
      )}
    </Modal>
  )
}
