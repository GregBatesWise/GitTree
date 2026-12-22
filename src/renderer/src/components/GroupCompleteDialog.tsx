import { useRef, useState } from 'react'
import { useStore } from '../store'
import { Modal } from './Dialog'
import { toBranchName } from './GroupBranchDialog'
import type {
  GroupCompleteFix,
  GroupCompleteOverride,
  GroupRepoResult,
  RepoGroup
} from '@shared/types'

const FIX_LABEL: Record<GroupCompleteFix, { button: string; applied: string; title: string }> = {
  forceDelete: {
    button: 'Delete anyway',
    applied: 'deleting anyway',
    title: 'Delete the local branch with -D even though it does not look merged'
  },
  discardChanges: {
    button: 'Discard changes',
    applied: 'discarding changes',
    title: 'Permanently discard uncommitted changes in the feature worktree'
  }
}

type Overrides = Record<string, GroupCompleteOverride>

export function GroupCompleteDialog({ group, onClose }: { group: RepoGroup; onClose: () => void }) {
  const repos = useStore((s) => s.repos)
  const busy = useStore((s) => s.busy)
  const checkGroupComplete = useStore((s) => s.checkGroupComplete)
  const completeGroup = useStore((s) => s.completeGroup)
  const [base, setBase] = useState(group.reviewBase || 'vnext')
  const [branch, setBranch] = useState(toBranchName(group.name))
  const [overrides, setOverridesState] = useState<Overrides>({})
  // Fixes run concurrently; each reads the latest overrides, not a stale render's.
  const overridesRef = useRef<Overrides>({})
  const [removeGroup, setRemoveGroup] = useState(true)
  const [checks, setChecks] = useState<GroupRepoResult[] | null>(null)
  const [results, setResults] = useState<GroupRepoResult[] | null>(null)
  /** Rows whose fix is being re-checked. */
  const [pending, setPending] = useState<Record<string, true>>({})
  // Latest re-check per row, so an older answer can't overwrite a newer one.
  const seqs = useRef(new Map<string, number>())
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<Record<string, GroupRepoResult | 'working'>>({})

  const paths = group.repoIds
    .map((id) => repos.find((r) => r.id === id)?.path)
    .filter((p): p is string => !!p)

  const nameOf = (path: string): string => repos.find((r) => r.path === path)?.name ?? path

  const trimmedBase = base.trim()
  const trimmedBranch = branch.trim()
  const pendingCount = Object.keys(pending).length
  const ready =
    !!paths.length && !!trimmedBase && !!trimmedBranch && trimmedBase !== trimmedBranch && !busy && !running
  const canComplete = ready && !pendingCount && !!checks?.length && checks.every((c) => c.ok)
  const rows = results ?? checks
  const blocked = rows?.filter((r) => !r.ok).length ?? 0
  const fixable = !results ? (checks?.filter((r) => !r.ok && r.fix && !pending[r.path]) ?? []) : []
  const finished = Object.values(progress).filter((v) => typeof v === 'object').length

  const setOverrides = (next: Overrides): void => {
    overridesRef.current = next
    setOverridesState(next)
  }

  /** Forgets in-flight row re-checks; their answers no longer apply. */
  const dropPending = (): void => {
    seqs.current.clear()
    setPending({})
  }

  const editField = (setter: (v: string) => void, value: string): void => {
    // Any edit invalidates the check that produced the current rows.
    setChecks(null)
    setResults(null)
    setOverrides({})
    dropPending()
    setter(value)
  }

  const check = async (): Promise<void> => {
    setResults(null)
    dropPending()
    setChecks(await checkGroupComplete(paths, trimmedBase, trimmedBranch, overridesRef.current))
  }

  const recheckRow = async (path: string): Promise<void> => {
    const seq = (seqs.current.get(path) ?? 0) + 1
    seqs.current.set(path, seq)
    setPending((p) => ({ ...p, [path]: true }))
    const res = await checkGroupComplete([path], trimmedBase, trimmedBranch, overridesRef.current, true)
    if (seqs.current.get(path) !== seq) return
    setPending((p) => {
      const next = { ...p }
      delete next[path]
      return next
    })
    const row = res?.[0]
    if (row) setChecks((prev) => prev?.map((r) => (r.path === path ? row : r)) ?? null)
  }

  const applyFix = (r: GroupRepoResult): void => {
    if (!r.fix) return
    const cur = overridesRef.current
    setOverrides({ ...cur, [r.path]: { ...cur[r.path], [r.fix]: true } })
    void recheckRow(r.path)
  }

  const undoFix = (path: string, fix: GroupCompleteFix): void => {
    const cur = overridesRef.current
    const rest = { ...cur[path] }
    delete rest[fix]
    setOverrides({ ...cur, [path]: rest })
    void recheckRow(path)
  }

  const complete = async (): Promise<void> => {
    setRunning(true)
    setProgress({})
    const res = await completeGroup(
      group,
      trimmedBase,
      trimmedBranch,
      overridesRef.current,
      removeGroup,
      (path, result) => setProgress((p) => ({ ...p, [path]: result ?? 'working' }))
    )
    setRunning(false)
    if (!res) return
    if (res.every((r) => r.ok)) {
      onClose()
      return
    }
    setChecks(null)
    setResults(res)
  }

  return (
    <Modal
      title={`Complete "${group.name}"`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Close
          </button>
          <button className="btn" disabled={!ready} onClick={check}>
            Check repositories
          </button>
          <button className="btn btn-danger" disabled={!canComplete} onClick={complete}>
            {running ? 'Completing…' : 'Complete group'}
          </button>
        </>
      }
    >
      <div className="group-flow">
        <p className="group-flow-summary">
          Remove the linked worktrees for <code>{trimmedBranch || '…'}</code> and delete its local
          branch. Only folders checked out on that branch switch to the base. No fetch or pull.
        </p>

        <div className="group-flow-fields">
          <label>
            Base branch
            <input
              type="text"
              disabled={!!busy}
              value={base}
              onChange={(e) => editField(setBase, e.target.value)}
            />
          </label>
          <label>
            Feature branch
            <input
              type="text"
              autoFocus
              disabled={!!busy}
              value={branch}
              onChange={(e) => editField(setBranch, e.target.value)}
            />
          </label>
        </div>

        <label className="check">
          <input
            type="checkbox"
            checked={removeGroup}
            disabled={!!busy}
            onChange={(e) => setRemoveGroup(e.target.checked)}
          />
          Delete the group once every repository is done
        </label>

        {!paths.length && <div className="side-empty">No repositories in this group</div>}

        {running && (
          <>
            <div className="flow-progress" title={`${finished} of ${paths.length} done`}>
              <div
                className="flow-progress-bar"
                style={{ width: `${paths.length ? (finished / paths.length) * 100 : 0}%` }}
              />
            </div>
            <div className="group-flow-results">
              {paths.map((p) => {
                const st = progress[p]
                const done = typeof st === 'object' ? st : null
                return (
                  <div
                    key={p}
                    className={`flow-row ${done ? (done.ok ? 'flow-ok' : 'flow-bad') : st ? 'flow-working' : 'flow-waiting'}`}
                  >
                    <span className={`flow-icon${st === 'working' ? ' flow-spin' : ''}`}>
                      {done ? (done.ok ? '✓' : '✕') : st ? '⟳' : '·'}
                    </span>
                    <span className="flow-name" title={p}>
                      {nameOf(p)}
                    </span>
                    <span className="flow-msg">{done ? done.message : st ? 'Working…' : 'Waiting'}</span>
                  </div>
                )
              })}
            </div>
            <div className="group-flow-note">
              Completing {finished} of {paths.length} repositories…
            </div>
          </>
        )}

        {!running && rows && (
          <div className="group-flow-results">
            {rows.map((r) => {
              const applied = (Object.keys(FIX_LABEL) as GroupCompleteFix[]).filter(
                (f) => overrides[r.path]?.[f]
              )
              const waiting = !!pending[r.path]
              return (
                <div
                  key={r.path}
                  className={`flow-row ${waiting ? 'flow-working' : r.ok ? 'flow-ok' : 'flow-bad'}`}
                >
                  <span className={`flow-icon${waiting ? ' flow-spin' : ''}`}>
                    {waiting ? '⟳' : r.ok ? '✓' : '✕'}
                  </span>
                  <span className="flow-name" title={r.path}>
                    {nameOf(r.path)}
                  </span>
                  <span className="flow-msg">{waiting ? 'Re-checking…' : r.message}</span>
                  {!results && (applied.length > 0 || (!r.ok && r.fix)) && (
                    <span className="flow-actions">
                      {applied.map((f) => (
                        <button
                          key={f}
                          className="flow-chip"
                          disabled={!!busy || waiting}
                          title="Undo"
                          onClick={() => undoFix(r.path, f)}
                        >
                          {FIX_LABEL[f].applied} ✕
                        </button>
                      ))}
                      {!r.ok && r.fix && !waiting && (
                        <button
                          className="btn btn-sm"
                          disabled={!!busy}
                          title={FIX_LABEL[r.fix].title}
                          onClick={() => applyFix(r)}
                        >
                          {FIX_LABEL[r.fix].button}
                        </button>
                      )}
                    </span>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {!running && rows && (
          <div className="group-flow-note">
            {pendingCount
              ? `Re-checking ${pendingCount} repositor${pendingCount === 1 ? 'y' : 'ies'}…`
              : blocked
                ? results
                  ? `${blocked} of ${rows.length} repositories failed — the group has been kept. Check again to continue.`
                  : `${blocked} of ${rows.length} repositories blocked — nothing has been changed.`
                : results
                  ? `Completed all ${rows.length} repositories.`
                  : `All ${rows.length} repositories are ready.`}
            {fixable.length > 1 && (
              <button
                className="btn btn-sm flow-fix-all"
                disabled={!!busy}
                onClick={() => fixable.forEach(applyFix)}
              >
                Fix all {fixable.length}
              </button>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}
