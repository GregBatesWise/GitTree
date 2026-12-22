import { useState } from 'react'
import { useStore } from '../store'
import { Modal } from './Dialog'
import { ContextMenu, type MenuItem } from './ContextMenu'
import { DeleteBranchDialog } from './DeleteBranchDialog'
import { DropStashDialog } from './DropStashDialog'
import {
  NewWorktreeDialog,
  RemoveWorktreeDialog,
  type NewWorktreeInitial
} from './WorktreeDialogs'
import { baseName, samePath } from '@shared/paths'
import type { BranchInfo, StashInfo, SubmoduleInfo, WorktreeInfo } from '@shared/types'

function subStateLabel(state: SubmoduleInfo['state']): string {
  switch (state) {
    case 'uninitialized':
      return 'uninit'
    case 'modified':
      return 'modified'
    case 'conflict':
      return 'conflict'
    default:
      return ''
  }
}

function AddRemoteDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('origin')
  const [url, setUrl] = useState('')
  const addRemote = useStore((s) => s.addRemote)
  const busy = useStore((s) => s.busy)

  const submit = async (): Promise<void> => {
    if (!name.trim() || !url.trim()) return
    const ok = await addRemote(name.trim(), url.trim())
    if (ok) onClose()
  }

  return (
    <Modal
      title="Add Remote"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={!name.trim() || !url.trim() || !!busy}
            onClick={submit}
          >
            Add Remote
          </button>
        </>
      }
    >
      <label>
        Name
        <input type="text" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        URL
        <input
          type="text"
          autoFocus
          value={url}
          placeholder="https://github.com/user/repo.git"
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit()
          }}
        />
      </label>
    </Modal>
  )
}

function RenameBranchDialog({ name, onClose }: { name: string; onClose: () => void }) {
  const [newName, setNewName] = useState(name)
  const rename = useStore((s) => s.renameBranch)
  const busy = useStore((s) => s.busy)

  const submit = async (): Promise<void> => {
    const trimmed = newName.trim()
    if (!trimmed || trimmed === name) {
      onClose()
      return
    }
    const ok = await rename(name, trimmed)
    if (ok) onClose()
  }

  return (
    <Modal
      title={`Rename "${name}"`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={!newName.trim() || newName.trim() === name || !!busy}
            onClick={submit}
          >
            Rename
          </button>
        </>
      }
    >
      <label>
        New branch name
        <input
          type="text"
          autoFocus
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit()
          }}
        />
      </label>
    </Modal>
  )
}

export function Sidebar({ width }: { width?: number }) {
  const view = useStore((s) => s.view)
  const setView = useStore((s) => s.setView)
  const status = useStore((s) => s.status)
  const branches = useStore((s) => s.branches)
  const stashes = useStore((s) => s.stashes)
  const remotes = useStore((s) => s.remotes)
  const tags = useStore((s) => s.tags)
  const remoteTags = useStore((s) => s.remoteTags)
  const submodules = useStore((s) => s.submodules)
  const active = useStore((s) => s.activeRepoPath)
  const checkout = useStore((s) => s.checkoutBranch)
  const merge = useStore((s) => s.mergeBranch)
  const stashApply = useStore((s) => s.stashApply)
  const selectStash = useStore((s) => s.selectStash)
  const selectedStash = useStore((s) => s.selectedStash)
  const deleteTag = useStore((s) => s.deleteTag)
  const pushTag = useStore((s) => s.pushTag)
  const copyText = useStore((s) => s.copyText)
  const updateSubmodules = useStore((s) => s.updateSubmodules)
  const updateSubmodule = useStore((s) => s.updateSubmodule)
  const worktrees = useStore((s) => s.worktrees)
  const openWorktree = useStore((s) => s.openWorktree)
  const pruneWorktrees = useStore((s) => s.pruneWorktrees)
  const setWorktreeLocked = useStore((s) => s.setWorktreeLocked)
  const revealPath = useStore((s) => s.revealPath)
  const openTerminalAt = useStore((s) => s.openTerminalAt)

  const [remoteDlg, setRemoteDlg] = useState(false)
  const tagRemote = remotes.find((r) => r.name === 'origin')?.name ?? remotes[0]?.name
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({
    remotes: true,
    tags: true,
    submodules: true,
    stashes: true
  })
  const toggle = (k: string): void => setCollapsed((c) => ({ ...c, [k]: !c[k] }))
  const [branchMenu, setBranchMenu] = useState<{
    x: number
    y: number
    branch: BranchInfo
  } | null>(null)
  const [tagMenu, setTagMenu] = useState<{ x: number; y: number; name: string } | null>(null)
  const [renameTarget, setRenameTarget] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<BranchInfo | null>(null)
  const [dropStash, setDropStash] = useState<StashInfo | null>(null)
  const [newWorktree, setNewWorktree] = useState<NewWorktreeInitial | null>(null)
  const [removeWt, setRemoveWt] = useState<WorktreeInfo | null>(null)
  const [wtMenu, setWtMenu] = useState<{ x: number; y: number; wt: WorktreeInfo } | null>(null)

  if (!active) return <div className="sidebar" style={{ width }} />

  const locals = branches.filter((b) => !b.isRemote)
  const remoteBranches = branches.filter((b) => b.isRemote)
  const changes = (status?.staged.length ?? 0) + (status?.unstaged.length ?? 0)
  // Open by default once there is more than the main working tree to show.
  const wtCollapsed = collapsed.worktrees ?? worktrees.length <= 1
  const prunable = worktrees.some((w) => w.prunable)

  /** The other worktree a local branch is checked out in, if any. */
  const elsewhere = (b: BranchInfo): WorktreeInfo | null => {
    if (b.current || !b.worktreePath) return null
    return (
      worktrees.find((w) => samePath(w.path, b.worktreePath)) ?? {
        // Not in the list yet (it loads separately): enough to open it.
        path: b.worktreePath,
        head: null,
        branch: b.name,
        detached: false,
        bare: false,
        main: false,
        current: false,
        locked: false,
        lockReason: null,
        prunable: false,
        changes: null
      }
    )
  }

  // The remote counterpart of a local branch: its upstream when one is
  // configured, otherwise a same-named branch that exists on a remote.
  const remoteFor = (b: BranchInfo): string | null => {
    if (b.upstream) return b.upstream
    return remoteBranches.find((r) => r.name.replace(/^[^/]+\//, '') === b.name)?.name ?? null
  }

  const buildBranchMenu = (b: BranchInfo): MenuItem[] => {
    const items: MenuItem[] = []
    if (b.isRemote) {
      const name = b.name.replace(/^[^/]+\//, '')
      const local = locals.find((l) => l.upstream === b.name) ??
        locals.find((l) => !l.upstream && l.name === name)
      return [{
        label: 'Open Branch in Worktree\u2026',
        disabled: local?.current,
        onClick: () => {
          if (local?.worktreePath) openWorktree(local.worktreePath)
          else if (local) setNewWorktree({ mode: 'existing', branch: local.name })
          else setNewWorktree({
            mode: 'new',
            branch: locals.some((l) => l.name === name) ? '' : name,
            startPoint: b.name
          })
        }
      }]
    }
    const wt = elsewhere(b)
    if (wt) items.push({ label: 'Open Branch in Worktree', onClick: () => openWorktree(wt.path) })
    else if (!b.current) items.push({ label: 'Checkout', onClick: () => checkout(b.name) })
    items.push({
      label: b.worktreePath || b.current ? 'New Worktree from Branch\u2026' : 'Open Branch in Worktree\u2026',
      // A branch can only be checked out once, so one already in use is branched from.
      onClick: () =>
        setNewWorktree(
          b.worktreePath || b.current
            ? { mode: 'new', startPoint: b.name }
            : { mode: 'existing', branch: b.name }
        )
    })
    items.push({ label: 'Rename\u2026', onClick: () => setRenameTarget(b.name) })
    if (!b.current) {
      items.push({ label: 'Merge into Current Branch', onClick: () => merge(b.name) })
      items.push({ separator: true })
      if (!wt) {
        items.push({
          label: 'Delete Branch…',
          danger: true,
          onClick: () => setDeleteTarget(b)
        })
      }
    }
    const linked = worktrees.find((w) => !w.main && !w.prunable && w.branch === b.name)
    if (linked) {
      if (b.current) items.push({ separator: true })
      items.push({ label: 'Delete Worktree\u2026', danger: true, onClick: () => setRemoveWt(linked) })
    }
    items.push({ separator: true })
    items.push({ label: 'Copy Branch Name', onClick: () => copyText(b.name) })
    return items
  }

  const buildWorktreeMenu = (w: WorktreeInfo): MenuItem[] => {
    const items: MenuItem[] = []
    if (!w.current && !w.prunable) {
      items.push({ label: 'Open', onClick: () => openWorktree(w.path) })
    }
    if (!w.prunable) {
      items.push({ label: 'Show in Explorer', onClick: () => revealPath(w.path) })
      items.push({ label: 'Open Terminal Here', onClick: () => openTerminalAt(w.path) })
    }
    items.push({ label: 'Copy Path', onClick: () => copyText(w.path) })
    if (!w.main) {
      items.push({ separator: true })
      items.push({
        label: w.locked ? 'Unlock' : 'Lock',
        onClick: () => setWorktreeLocked(w, !w.locked)
      })
      if (w.prunable) items.push({ label: 'Prune Stale Worktrees', onClick: () => pruneWorktrees() })
      else items.push({ label: 'Delete Worktree\u2026', danger: true, onClick: () => setRemoveWt(w) })
    }
    return items
  }

  const worktreeLabel = (w: WorktreeInfo): string =>
    w.bare ? '(bare)' : (w.branch ?? `(detached ${w.head?.slice(0, 7) ?? ''})`)

  return (
    <div className="sidebar" style={{ width }}>
      <div className="side-section">
        <div className="side-head">Workspace</div>
        <div
          className={'side-item' + (view === 'working' ? ' active' : '')}
          onClick={() => setView('working')}
        >
          <span className="ico">◧</span>
          <span className="label">File Status</span>
          {changes > 0 && <span className="track">{changes}</span>}
        </div>
        <div
          className={'side-item' + (view === 'history' ? ' active' : '')}
          onClick={() => setView('history')}
        >
          <span className="ico">☰</span>
          <span className="label">History</span>
        </div>
      </div>

      <div className="side-section">
        <div className="side-head">
          <span className="side-title" onClick={() => toggle('branches')}>
            <span className="chevron">{collapsed.branches ? '▸' : '▾'}</span>
            Branches
          </span>
        </div>
        {!collapsed.branches && (
          <>
            {locals.map((b) => {
              const wt = elsewhere(b)
              return (
              <div
                key={b.name}
                className={
                  'side-item' +
                  (b.current ? ' current' : '') +
                  (b.gone ? ' gone' : '') +
                  (wt ? ' in-worktree' : '')
                }
                title={
                  b.current
                    ? b.name + ' (current)'
                    : wt
                      ? `${b.name} is checked out in the worktree at ${wt.path}\nDouble-click to open that worktree`
                      : 'Double-click to check out ' + b.name
                }
                onDoubleClick={() => {
                  if (wt) openWorktree(wt.path)
                  else if (!b.current) checkout(b.name)
                }}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setBranchMenu({ x: e.clientX, y: e.clientY, branch: b })
                }}
              >
                <span className="ico">{b.current ? '●' : wt ? '◐' : '○'}</span>
                <span className="label">{b.name}</span>
                {wt && (
                  <span className="wt-badge" title={`Checked out in ${wt.path}`}>
                    {wt.main ? 'main' : baseName(wt.path)}
                  </span>
                )}
                {!b.gone && remoteFor(b) && (
                  <span className="remote-badge" title={`Remote branch: ${remoteFor(b)}`}>
                    ⇅
                  </span>
                )}
                {b.ahead || b.behind ? (
                  <span className="track">
                    {b.ahead ? `↑${b.ahead}` : ''}
                    {b.behind ? `↓${b.behind}` : ''}
                  </span>
                ) : null}
                {b.gone && (
                  <span
                    className="gone-badge"
                    title={`Upstream ${b.upstream} no longer exists on the remote — safe to delete locally`}
                  >
                    gone
                  </span>
                )}
                {!b.current && (
                  <span className="hover-actions" onClick={(e) => e.stopPropagation()}>
                    {wt && (
                      <button className="mini-btn" onClick={() => openWorktree(wt.path)}>
                        Open
                      </button>
                    )}
                    <button className="mini-btn" onClick={() => merge(b.name)}>
                      Merge
                    </button>
                    {!wt && (
                      <button
                        className="mini-btn danger"
                        title="Delete branch"
                        onClick={() => setDeleteTarget(b)}
                      >
                        ✕
                      </button>
                    )}
                  </span>
                )}
              </div>
              )
            })}
            {!locals.length && <div className="side-empty">No local branches</div>}
          </>
        )}
      </div>

      <div className="side-section">
        <div className="side-head">
          <span
            className="side-title"
            onClick={() => setCollapsed((c) => ({ ...c, worktrees: !wtCollapsed }))}
          >
            <span className="chevron">{wtCollapsed ? '▸' : '▾'}</span>
            Worktrees
            {worktrees.length > 1 && <span className="side-count">{worktrees.length}</span>}
          </span>
          {prunable && (
            <button
              title="Prune stale worktrees (their folders no longer exist)"
              onClick={() => pruneWorktrees()}
            >
              ⌫
            </button>
          )}
          <button title="New worktree" onClick={() => setNewWorktree({ mode: 'new' })}>
            ＋
          </button>
        </div>
        {!wtCollapsed && (
          <>
            {worktrees.map((w) => (
              <div
                key={w.path}
                className={
                  'side-item wt-item' +
                  (w.current ? ' current' : '') +
                  (w.prunable ? ' gone' : '')
                }
                title={
                  w.path +
                  (w.main ? '\nMain working tree' : '') +
                  (w.locked ? `\nLocked${w.lockReason ? `: ${w.lockReason}` : ''}` : '') +
                  (w.prunable ? '\nFolder is missing — prune to forget it' : '') +
                  (w.current ? '' : w.prunable ? '' : '\nDouble-click to open')
                }
                onDoubleClick={() => {
                  if (!w.current && !w.prunable) openWorktree(w.path)
                }}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setWtMenu({ x: e.clientX, y: e.clientY, wt: w })
                }}
              >
                <span className="ico">{w.current ? '●' : w.main ? '⌂' : '○'}</span>
                <span className="label">{worktreeLabel(w)}</span>
                <span className="wt-path">{w.main ? 'main' : baseName(w.path)}</span>
                {w.locked && (
                  <span className="track" title="Locked">
                    🔒
                  </span>
                )}
                {w.prunable && <span className="gone-badge">missing</span>}
                {!!w.changes && (
                  <span className="track" title={`${w.changes} uncommitted change(s)`}>
                    ✎{w.changes}
                  </span>
                )}
                {!w.current && !w.prunable && (
                  <span className="hover-actions" onDoubleClick={(e) => e.stopPropagation()}>
                    <button className="mini-btn" onClick={() => openWorktree(w.path)}>
                      Open
                    </button>
                  </span>
                )}
                {!w.main && !w.prunable && (
                  <button
                    className="mini-btn danger"
                    title={`Delete worktree: ${w.path}`}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onClick={() => setRemoveWt(w)}
                  >
                    Delete
                  </button>
                )}
              </div>
            ))}
            {worktrees.length <= 1 && (
              <div className="side-empty">
                Only the main working tree — use ＋ to check a branch out in a second folder
              </div>
            )}
          </>
        )}
      </div>

      <div className="side-section">
        <div className="side-head">
          <span className="side-title" onClick={() => toggle('remotes')}>
            <span className="chevron">{collapsed.remotes ? '▸' : '▾'}</span>
            Remotes
          </span>
          <button title="Add remote" onClick={() => setRemoteDlg(true)}>
            ＋
          </button>
        </div>
        {!collapsed.remotes && (
          <>
            {remotes.length === 0 && <div className="side-empty">No remotes configured</div>}
            {remoteBranches.map((b) => (
              <div
                key={b.name}
                className="side-item"
                title={'Check out ' + b.name}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setBranchMenu({ x: e.clientX, y: e.clientY, branch: b })
                }}
                onClick={() => checkout(b.name.replace(/^[^/]+\//, ''))}
              >
                <span className="ico">⤓</span>
                <span className="label">{b.name}</span>
              </div>
            ))}
          </>
        )}
      </div>

      <div className="side-section">
        <div className="side-head">
          <span className="side-title" onClick={() => toggle('tags')}>
            <span className="chevron">{collapsed.tags ? '▸' : '▾'}</span>
            Tags
          </span>
        </div>
        {!collapsed.tags && (
          <>
            {tags.map((t) => (
              <div
                key={t.name}
                className="side-item"
                title={
                  (t.annotated ? 'Annotated tag' : 'Lightweight tag') +
                  ` \u2014 ${t.hash.slice(0, 8)}` +
                  (t.subject ? `\n${t.subject}` : '')
                }
                onClick={() => checkout(t.name)}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setTagMenu({ x: e.clientX, y: e.clientY, name: t.name })
                }}
              >
                <span className="ico">🏷</span>
                <span className="label">{t.name}</span>
                {remotes.length === 0 || (remoteTags && !remoteTags.includes(t.name)) ? (
                  <span className="tag-where local" title="Only in this local repository">
                    local
                  </span>
                ) : remoteTags ? (
                  <span className="tag-where remote" title={`Also on ${tagRemote}`}>
                    {tagRemote}
                  </span>
                ) : null}
                <span className="hover-actions" onClick={(e) => e.stopPropagation()}>
                  {remotes.length > 0 && (
                    <button className="mini-btn" title="Push tag to remote" onClick={() => pushTag(t.name)}>
                      Push
                    </button>
                  )}
                  <button
                    className="mini-btn danger"
                    title="Delete tag"
                    onClick={() => {
                      if (confirm(`Delete tag "${t.name}"?`)) deleteTag(t.name)
                    }}
                  >
                    ✕
                  </button>
                </span>
              </div>
            ))}
            {!tags.length && <div className="side-empty">No tags</div>}
          </>
        )}
      </div>

      <div className="side-section">
        <div className="side-head">
          <span className="side-title" onClick={() => toggle('submodules')}>
            <span className="chevron">{collapsed.submodules ? '▸' : '▾'}</span>
            Submodules
          </span>
          {submodules.length > 0 && (
            <button title="Initialize / update all submodules" onClick={() => updateSubmodules()}>
              ⟳
            </button>
          )}
        </div>
        {!collapsed.submodules && (
          <>
            {submodules.map((s) => (
              <div
                key={s.path}
                className="side-item"
                title={s.path + ' \u2014 ' + s.hash.slice(0, 8) + (s.describe ? ` (${s.describe})` : '')}
              >
                <span className="ico">❏</span>
                <span className="label">{s.name}</span>
                {s.state !== 'initialized' && <span className="track">{subStateLabel(s.state)}</span>}
                <span className="hover-actions" onClick={(e) => e.stopPropagation()}>
                  <button
                    className="mini-btn"
                    title="Initialize / update this submodule"
                    onClick={() => updateSubmodule(s.path)}
                  >
                    Update
                  </button>
                </span>
              </div>
            ))}
            {!submodules.length && <div className="side-empty">No submodules</div>}
          </>
        )}
      </div>

      <div className="side-section">
        <div className="side-head">
          <span className="side-title" onClick={() => toggle('stashes')}>
            <span className="chevron">{collapsed.stashes ? '▸' : '▾'}</span>
            Stashes
          </span>
        </div>
        {!collapsed.stashes && (
          <>
            {stashes.map((s) => (
              <div
                key={s.ref}
                className={'side-item stash-item' + (selectedStash?.ref === s.ref ? ' active' : '')}
                title={s.message + '\nClick to preview — double-click to apply (keep stash)'}
                onClick={() => selectStash(s)}
                onDoubleClick={() => stashApply(s.ref, false)}
              >
                <span className="ico">⚑</span>
                <span className="label">{s.name}</span>
                {s.branch && (
                  <span className="stash-branch" title={s.branch}>
                    {s.branch}
                  </span>
                )}
                <span className="hover-actions" onClick={(e) => e.stopPropagation()}>
                  <button className="mini-btn" title="Apply and drop" onClick={() => stashApply(s.ref, true)}>
                    Pop
                  </button>
                  <button className="mini-btn" title="Apply, keep stash" onClick={() => stashApply(s.ref, false)}>
                    Apply
                  </button>
                  <button className="mini-btn danger" title="Drop stash" onClick={() => setDropStash(s)}>
                    ✕
                  </button>
                </span>
              </div>
            ))}
            {!stashes.length && <div className="side-empty">No stashes</div>}
          </>
        )}
      </div>

      {remoteDlg && <AddRemoteDialog onClose={() => setRemoteDlg(false)} />}
      {branchMenu && (
        <ContextMenu
          x={branchMenu.x}
          y={branchMenu.y}
          items={buildBranchMenu(branchMenu.branch)}
          onClose={() => setBranchMenu(null)}
        />
      )}
      {tagMenu && (
        <ContextMenu
          x={tagMenu.x}
          y={tagMenu.y}
          items={[{ label: 'Copy Tag Name', onClick: () => copyText(tagMenu.name) }]}
          onClose={() => setTagMenu(null)}
        />
      )}
      {renameTarget && (
        <RenameBranchDialog name={renameTarget} onClose={() => setRenameTarget(null)} />
      )}
      {deleteTarget && (
        <DeleteBranchDialog branch={deleteTarget} onClose={() => setDeleteTarget(null)} />
      )}
      {dropStash && <DropStashDialog stash={dropStash} onClose={() => setDropStash(null)} />}
      {wtMenu && (
        <ContextMenu
          x={wtMenu.x}
          y={wtMenu.y}
          items={buildWorktreeMenu(wtMenu.wt)}
          onClose={() => setWtMenu(null)}
        />
      )}
      {newWorktree && (
        <NewWorktreeDialog initial={newWorktree} onClose={() => setNewWorktree(null)} />
      )}
      {removeWt && <RemoveWorktreeDialog worktree={removeWt} onClose={() => setRemoveWt(null)} />}
    </div>
  )
}
