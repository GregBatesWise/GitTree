import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type UIEvent
} from 'react'
import { useStore } from '../store'
import { buildGraph, LANE_COLORS, type GraphRow } from '../lib/graph'
import { fullDate, relativeTime, shortDateTime } from '../lib/format'
import { DiffViewer } from './DiffViewer'
import { ContextMenu, useFileMenu, type MenuItem } from './ContextMenu'
import { Modal } from './Dialog'
import { useResizable } from '../lib/useResizable'
import { matchesShortcut } from '../lib/shortcuts'
import { nextRowIndex } from '../lib/keys'
import type { CommitDetail, CommitInfo, CompareDetail, FileChange, ResetMode } from '@shared/types'

const ROW_H = 32
const LANE_W = 14
const NODE_R = 4.5
// Rows rendered beyond the visible ones, and how far scrolling goes before re-rendering.
const OVERSCAN = 20
const SCROLL_STEP_ROWS = 5

function GraphCell({ row, width }: { row: GraphRow; width: number }) {
  const cx = (c: number): number => c * LANE_W + LANE_W / 2
  const mid = ROW_H / 2
  const col = row.col
  return (
    <svg width={width} height={ROW_H} style={{ display: 'block' }}>
      {row.throughs.map((t, i) => (
        <line
          key={'t' + i}
          x1={cx(t.col)}
          y1={0}
          x2={cx(t.col)}
          y2={ROW_H}
          stroke={LANE_COLORS[t.color]}
          strokeWidth={1.6}
        />
      ))}
      {row.entries.map((e, i) => (
        <line
          key={'e' + i}
          x1={cx(e.col)}
          y1={0}
          x2={cx(col)}
          y2={mid}
          stroke={LANE_COLORS[e.color]}
          strokeWidth={1.6}
        />
      ))}
      {row.exits.map((e, i) => (
        <line
          key={'x' + i}
          x1={cx(col)}
          y1={mid}
          x2={cx(e.col)}
          y2={ROW_H}
          stroke={LANE_COLORS[e.color]}
          strokeWidth={1.6}
        />
      ))}
      <circle
        cx={cx(col)}
        cy={mid}
        r={NODE_R}
        fill={LANE_COLORS[row.color]}
        stroke="#1b1e24"
        strokeWidth={1.5}
      />
    </svg>
  )
}

type Badge = { type: 'head' | 'local' | 'remote' | 'tag'; name: string }

function refBadges(refs: string[]): Badge[] {
  const out: Badge[] = []
  for (const ref of refs) {
    if (ref.startsWith('HEAD -> ')) out.push({ type: 'head', name: ref.slice(8) })
    else if (ref === 'HEAD') out.push({ type: 'head', name: 'HEAD' })
    else if (ref.startsWith('tag: ')) out.push({ type: 'tag', name: ref.slice(5) })
    else if (ref.includes('/')) out.push({ type: 'remote', name: ref })
    else out.push({ type: 'local', name: ref })
  }
  return out
}

/**
 * One history row. Memoised so that selecting a commit only re-renders the
 * rows whose highlight changed, and a refresh that returned identical commits
 * (kept by reference in the store) re-renders none of them.
 */
const CommitRow = memo(function CommitRow({
  c,
  row,
  graphWidth,
  selected,
  compare,
  onRowClick,
  onRowMenu
}: {
  c: CommitInfo
  row: GraphRow
  graphWidth: number
  selected: boolean
  compare: boolean
  onRowClick: (e: MouseEvent, hash: string) => void
  onRowMenu: (e: MouseEvent, hash: string) => void
}) {
  return (
    <tr
      className={'commit-row' + (selected ? ' selected' : '') + (compare ? ' compare' : '')}
      onClick={(e) => onRowClick(e, c.hash)}
      onContextMenu={(e) => onRowMenu(e, c.hash)}
    >
      <td className="col-graph" style={{ width: graphWidth }}>
        <GraphCell row={row} width={graphWidth} />
      </td>
      <td className="col-msg">
        <div className="msg-wrap">
          {refBadges(c.refs).map((b, bi) => (
            <span key={bi} className={'ref-badge ' + b.type}>
              {b.name}
            </span>
          ))}
          <span className="msg-text">{c.subject}</span>
        </div>
      </td>
      <td className="col-author">{c.author}</td>
      {/* Absolute time, with the relative reading kept in the tooltip:
          ordering commits made minutes apart needs the clock time. The
          tooltip is built on hover so "x minutes ago" is never stale. */}
      <td
        className="col-date"
        onMouseEnter={(e) => {
          e.currentTarget.title = `${fullDate(c.date)} (${relativeTime(c.date)})`
        }}
      >
        {shortDateTime(c.date)}
      </td>
      <td className="col-hash">{c.shortHash}</td>
    </tr>
  )
})

function statusLetter(status: FileChange['status']): string {
  switch (status) {
    case 'modified':
      return 'M'
    case 'added':
      return 'A'
    case 'deleted':
      return 'D'
    case 'renamed':
      return 'R'
    case 'copied':
      return 'C'
    case 'untracked':
      return '?'
    case 'conflicted':
      return '!'
    default:
      return '•'
  }
}

function HistoryFiles({ files, kind, fileMenu }: {
  files: FileChange[]
  kind: 'commit' | 'compare'
  fileMenu?: (path: string) => MenuItem[]
}) {
  const { openMenu, menu } = useFileMenu()
  const selectedFile = useStore((s) => s.selectedFile)
  const select = useStore((s) => kind === 'commit' ? s.selectCommitFile : s.selectCompareFile)
  const shortcuts = useStore((s) => s.shortcuts)
  const index = files.findIndex((f) => selectedFile?.kind === kind && selectedFile.path === f.path)
  return (
    <div
      className="file-list"
      tabIndex={files.length ? 0 : -1}
      role="listbox"
      aria-label="Changed files"
      aria-activedescendant={index >= 0 ? `history-file-${index}` : undefined}
      onKeyDown={(e) => {
        const next = matchesShortcut(e.nativeEvent, shortcuts.nextFile)
        if (!files.length || (!next && !matchesShortcut(e.nativeEvent, shortcuts.prevFile))) return
        e.preventDefault()
        const i = nextRowIndex(files.length, index, next)
        if (i !== index) {
          select(files[i].path)
          e.currentTarget.children[i].scrollIntoView({ block: 'nearest' })
        }
      }}
    >
      {files.map((f, i) => (
        <div
          key={f.path}
          id={`history-file-${i}`}
          role="option"
          aria-selected={i === index}
          className={'file-row' + (i === index ? ' selected' : '')}
          onClick={() => select(f.path)}
          onContextMenu={(e) => openMenu(e, f.path, fileMenu?.(f.path))}
          title={f.origPath ? `${f.origPath} → ${f.path}` : f.path}
        >
          <span className={'st ' + f.status}>{statusLetter(f.status)}</span>
          <span className="path">{f.path}</span>
        </div>
      ))}
      {menu}
      {!files.length && <div className="side-empty">
        {kind === 'commit' ? 'No file changes' : 'No differences between these commits'}
      </div>}
    </div>
  )
}

function CommitMeta({ detail }: { detail: CommitDetail }) {
  const restoreFile = useStore((s) => s.restoreFileFromCommit)
  const externalDiff = useStore((s) => s.externalDiffCommit)
  const openFile = useStore((s) => s.openFile)
  const c = detail.commit

  const fileMenu = (path: string): MenuItem[] => [
    { label: 'Open', onClick: () => openFile(path) },
    {
      label: 'Reset to Commit',
      onClick: () => {
        if (
          confirm(
            `Reset "${path}" to its version in ${c.shortHash}? This overwrites your working copy of the file.`
          )
        )
          restoreFile(c.hash, path)
      }
    },
    { label: 'External Diff', onClick: () => externalDiff(c.hash, path) }
  ]

  return (
    <>
      <div className="detail-meta">
        <div className="subject">{c.subject}</div>
        <div className="row">
          <span className="k">Commit</span>
          <span className="v hash">{c.hash}</span>
        </div>
        <div className="row">
          <span className="k">Author</span>
          <span className="v">
            {c.author} &lt;{c.authorEmail}&gt;
          </span>
        </div>
        <div className="row">
          <span className="k">Date</span>
          <span className="v" title={fullDate(c.date)}>
            {fullDate(c.date)}
          </span>
        </div>
        {c.parents.length > 0 && (
          <div className="row">
            <span className="k">Parents</span>
            <span className="v hash">{c.parents.map((p) => p.slice(0, 7)).join(' ')}</span>
          </div>
        )}
        {c.body && <div className="detail-body">{c.body}</div>}
      </div>
      <HistoryFiles files={detail.files} kind="commit" fileMenu={fileMenu} />
    </>
  )
}

function CompareMeta({ detail }: { detail: CompareDetail }) {
  const commits = useStore((s) => s.commits)
  const base = commits.find((c) => c.hash === detail.base)
  const target = commits.find((c) => c.hash === detail.target)

  return (
    <>
      <div className="detail-meta compare-meta">
        <div className="compare-title">Comparing commits</div>
        <div className="compare-row">
          <span className="ref-badge tag">{detail.base.slice(0, 7)}</span>
          <span className="compare-subject">{base?.subject ?? ''}</span>
        </div>
        <div className="compare-arrow">↓ changes ↓</div>
        <div className="compare-row">
          <span className="ref-badge head">{detail.target.slice(0, 7)}</span>
          <span className="compare-subject">{target?.subject ?? ''}</span>
        </div>
        <div className="compare-count">
          {detail.files.length} file{detail.files.length === 1 ? '' : 's'} changed
        </div>
      </div>
      <HistoryFiles files={detail.files} kind="compare" />
    </>
  )
}

export function HistoryView() {
  const commits = useStore((s) => s.commits)
  const branches = useStore((s) => s.branches)
  const selected = useStore((s) => s.selectedCommit)
  const compareCommit = useStore((s) => s.compareCommit)
  const compareDetail = useStore((s) => s.compareDetail)
  const selectCommit = useStore((s) => s.selectCommit)
  const toggleCompareCommit = useStore((s) => s.toggleCompareCommit)
  const detail = useStore((s) => s.commitDetail)
  const historyQuery = useStore((s) => s.historyQuery)
  const searchResults = useStore((s) => s.searchResults)
  const setHistoryQuery = useStore((s) => s.setHistoryQuery)
  const historyBranch = useStore((s) => s.historyBranch)
  const setHistoryBranch = useStore((s) => s.setHistoryBranch)
  const checkout = useStore((s) => s.checkoutBranch)
  const merge = useStore((s) => s.mergeBranch)
  const rebaseOnto = useStore((s) => s.rebaseOnto)
  const revert = useStore((s) => s.revertCommit)
  const cherryPick = useStore((s) => s.cherryPick)
  const copySha = useStore((s) => s.copySha)
  const copyText = useStore((s) => s.copyText)

  const [menu, setMenu] = useState<{ x: number; y: number; hash: string } | null>(null)
  const [branchAt, setBranchAt] = useState<string | null>(null)
  const [resetAt, setResetAt] = useState<string | null>(null)
  const { size: detailWidth, onResizeStart: onDetailResize } = useResizable(
    'histDetailWidth',
    380,
    240,
    1000
  )
  const { size: listHeight, onResizeStart: onListResize } = useResizable(
    'histListHeight',
    320,
    140,
    900,
    'y'
  )
  // Message takes whatever the three fixed columns leave.
  const { size: authorW, onResizeStart: onAuthorResize } = useResizable('histColAuthor', 150, 60, 400)
  const { size: dateW, onResizeStart: onDateResize } = useResizable('histColDate', 150, 80, 400)
  const { size: hashW, onResizeStart: onHashResize } = useResizable('histColHash', 90, 60, 300)

  const locals = branches.filter((b) => !b.isRemote)
  const remoteBranches = branches.filter((b) => b.isRemote)

  const onRowClick = useCallback(
    (e: MouseEvent, hash: string): void => {
      if (e.ctrlKey || e.metaKey) toggleCompareCommit(hash)
      else selectCommit(hash)
    },
    [toggleCompareCommit, selectCommit]
  )

  const onRowMenu = useCallback(
    (e: MouseEvent, hash: string): void => {
      e.preventDefault()
      // The menu acts on the row under the mouse, so show that commit too —
      // unless it is already part of the selection or comparison.
      if (hash !== selected && hash !== compareCommit) void selectCommit(hash)
      setMenu({ x: e.clientX, y: e.clientY, hash })
    },
    [selected, compareCommit, selectCommit]
  )

  const filtered = useMemo(() => {
    const q = historyQuery.trim().toLowerCase()
    if (!q) return commits
    if (searchResults) return searchResults
    return commits.filter(
      (c) =>
        c.hash.toLowerCase().includes(q) ||
        c.subject.toLowerCase().includes(q) ||
        c.author.toLowerCase().includes(q)
    )
  }, [commits, historyQuery, searchResults])

  const rows = useMemo(() => buildGraph(filtered), [filtered])
  const graphWidth = useMemo(
    () => rows.reduce((m, r) => Math.max(m, r.maxLane), 1) * LANE_W + 6,
    [rows]
  )

  // Only rows near the viewport are rendered; spacers stand in for the rest.
  const tbodyRef = useRef<HTMLTableSectionElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  // Row pitch including the collapsed border, measured once rows exist.
  const [rowH, setRowH] = useState(ROW_H + 1)
  useLayoutEffect(() => {
    const a = tbodyRef.current?.querySelector<HTMLElement>('tr.commit-row')
    const b = a?.nextElementSibling as HTMLElement | null
    if (!a || !b?.classList.contains('commit-row')) return
    const h = b.offsetTop - a.offsetTop
    if (h > 0 && h !== rowH) setRowH(h)
  })
  const onListScroll = useCallback(
    (e: UIEvent<HTMLDivElement>) => {
      const step = rowH * SCROLL_STEP_ROWS
      setScrollTop(Math.floor(e.currentTarget.scrollTop / step) * step)
    },
    [rowH]
  )
  const first = Math.max(0, Math.floor(scrollTop / rowH) - OVERSCAN)
  const last = Math.min(
    filtered.length,
    Math.ceil((scrollTop + listHeight) / rowH) + SCROLL_STEP_ROWS + OVERSCAN
  )

  const commitMenu = (hash: string): MenuItem[] => {
    const short = hash.slice(0, 7)
    return [
      {
        label: 'Checkout…',
        onClick: () => {
          if (confirm(`Check out ${short}? This leaves HEAD detached.`)) checkout(hash)
        }
      },
      { label: 'Merge into Current Branch', onClick: () => merge(hash) },
      {
        label: 'Rebase Current Branch onto…',
        onClick: () => {
          if (confirm(`Rebase the current branch onto ${short}?`)) rebaseOnto(hash)
        }
      },
      { label: 'Branch…', onClick: () => setBranchAt(hash) },
      { separator: true },
      {
        label: 'Cherry Pick',
        onClick: () => {
          const isMerge = (commits.find((c) => c.hash === hash)?.parents.length ?? 0) > 1
          if (!isMerge) {
            if (confirm(`Cherry-pick ${short} onto the current branch?`)) cherryPick(hash)
            return
          }
          // Parent 1 is the branch that was merged into, so this applies the merged-in changes.
          if (
            confirm(
              `${short} is a merge commit. Cherry-pick the changes it brought in (relative to its first parent) onto the current branch?`
            )
          )
            cherryPick(hash, 1)
        }
      },
      {
        label: 'Revert Commit',
        onClick: () => {
          if (confirm(`Revert ${short}? This adds a new commit undoing its changes.`)) revert(hash)
        }
      },
      {
        label: 'Reset Current Branch to This Commit…',
        danger: true,
        onClick: () => setResetAt(hash)
      },
      { separator: true },
      { label: 'Copy SHA to Clipboard', onClick: () => copySha(hash) },
      ...refBadges(commits.find((c) => c.hash === hash)?.refs ?? [])
        .filter((b) => b.type === 'tag')
        .map((b) => ({ label: `Copy Tag Name "${b.name}"`, onClick: () => copyText(b.name) }))
    ]
  }

  return (
    <div className="history">
      <div className="history-bar">
        <div className="history-search-wrap">
          <input
            className="history-search"
            type="text"
            placeholder="Search by SHA, message, or author…"
            value={historyQuery}
            onChange={(e) => setHistoryQuery(e.target.value)}
          />
          {historyQuery && (
            <button
              className="history-clear"
              title="Clear search"
              onClick={() => setHistoryQuery('')}
            >
              ✕
            </button>
          )}
        </div>
        <select
          className="branch-filter"
          value={historyBranch}
          onChange={(e) => setHistoryBranch(e.target.value)}
          title="Show history for a specific branch"
        >
          <option value="">All branches</option>
          {locals.length > 0 && (
            <optgroup label="Local">
              {locals.map((b) => (
                <option key={b.name} value={b.name}>
                  {b.name}
                </option>
              ))}
            </optgroup>
          )}
          {remoteBranches.length > 0 && (
            <optgroup label="Remote">
              {remoteBranches.map((b) => (
                <option key={b.name} value={b.name}>
                  {b.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </div>
      <div
        className="commit-scroll"
        style={{ flex: 'none', height: listHeight }}
        onScroll={onListScroll}
      >
        {filtered.length ? (
          <table className="commit-table">
            <colgroup>
              <col style={{ width: graphWidth }} />
              <col />
              <col style={{ width: authorW }} />
              <col style={{ width: dateW }} />
              <col style={{ width: hashW }} />
            </colgroup>
            <thead>
              <tr className="commit-head">
                <th className="col-graph" />
                <th className="col-msg">Message</th>
                <th className="col-author">
                  Author
                  <span
                    className="col-resizer"
                    onMouseDown={onAuthorResize}
                    role="separator"
                    aria-orientation="vertical"
                    title="Drag to resize"
                  />
                </th>
                <th className="col-date">
                  Date
                  <span
                    className="col-resizer"
                    onMouseDown={onDateResize}
                    role="separator"
                    aria-orientation="vertical"
                    title="Drag to resize"
                  />
                </th>
                <th className="col-hash">
                  SHA
                  <span
                    className="col-resizer"
                    onMouseDown={onHashResize}
                    role="separator"
                    aria-orientation="vertical"
                    title="Drag to resize"
                  />
                </th>
              </tr>
            </thead>
            <tbody ref={tbodyRef}>
              {first > 0 && <tr aria-hidden style={{ height: first * rowH }} />}
              {filtered.slice(first, last).map((c, j) => (
                <CommitRow
                  key={c.hash}
                  c={c}
                  row={rows[first + j]}
                  graphWidth={graphWidth}
                  selected={c.hash === selected}
                  compare={c.hash === compareCommit}
                  onRowClick={onRowClick}
                  onRowMenu={onRowMenu}
                />
              ))}
              {last < filtered.length && (
                <tr aria-hidden style={{ height: (filtered.length - last) * rowH }} />
              )}
            </tbody>
          </table>
        ) : (
          <div className="placeholder">
            {commits.length ? 'No commits match your search' : 'No commits to display'}
          </div>
        )}
      </div>
      <div
        className="resizer-v"
        onMouseDown={onListResize}
        role="separator"
        aria-orientation="horizontal"
        title="Drag to resize"
      />
      <div className="detail-split">
        <div className="detail-left" style={{ width: detailWidth, flexShrink: 0 }}>
          {compareDetail ? (
            <CompareMeta detail={compareDetail} />
          ) : detail ? (
            <CommitMeta detail={detail} />
          ) : (
            <div className="placeholder">
              Select a commit to see details. Ctrl+click a second commit to compare.
            </div>
          )}
        </div>
        <div
          className="resizer"
          onMouseDown={onDetailResize}
          role="separator"
          aria-orientation="vertical"
          title="Drag to resize"
        />
        <DiffViewer />
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={commitMenu(menu.hash)}
          onClose={() => setMenu(null)}
        />
      )}
      {branchAt && <BranchAtDialog hash={branchAt} onClose={() => setBranchAt(null)} />}
      {resetAt && <ResetDialog hash={resetAt} onClose={() => setResetAt(null)} />}
    </div>
  )
}

function BranchAtDialog({ hash, onClose }: { hash: string; onClose: () => void }) {
  const [name, setName] = useState('')
  const [checkoutNew, setCheckoutNew] = useState(true)
  const createBranch = useStore((s) => s.createBranch)
  const busy = useStore((s) => s.busy)

  const submit = async (): Promise<void> => {
    if (!name.trim()) return
    const ok = await createBranch(name.trim(), checkoutNew, hash)
    if (ok) onClose()
  }

  return (
    <Modal
      title={`New Branch at ${hash.slice(0, 7)}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!name.trim() || !!busy} onClick={submit}>
            Create Branch
          </button>
        </>
      }
    >
      <label>
        Branch name
        <input
          type="text"
          autoFocus
          value={name}
          placeholder="feature/my-change"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit()
          }}
        />
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={checkoutNew}
          onChange={(e) => setCheckoutNew(e.target.checked)}
        />
        Check out new branch
      </label>
    </Modal>
  )
}

function ResetDialog({ hash, onClose }: { hash: string; onClose: () => void }) {
  const [mode, setMode] = useState<ResetMode>('mixed')
  const resetTo = useStore((s) => s.resetTo)
  const busy = useStore((s) => s.busy)

  const submit = async (): Promise<void> => {
    await resetTo(hash, mode)
    onClose()
  }

  return (
    <Modal
      title={`Reset Current Branch to ${hash.slice(0, 7)}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-danger" disabled={!!busy} onClick={submit}>
            Reset
          </button>
        </>
      }
    >
      <p className="modal-note">Moves the current branch tip to this commit.</p>
      <label className="radio">
        <input
          type="radio"
          name="reset-mode"
          checked={mode === 'soft'}
          onChange={() => setMode('soft')}
        />
        <span>
          <b>Soft</b> — keep working tree and index (changes stay staged)
        </span>
      </label>
      <label className="radio">
        <input
          type="radio"
          name="reset-mode"
          checked={mode === 'mixed'}
          onChange={() => setMode('mixed')}
        />
        <span>
          <b>Mixed</b> — keep working tree, reset index (changes unstaged)
        </span>
      </label>
      <label className="radio">
        <input
          type="radio"
          name="reset-mode"
          checked={mode === 'hard'}
          onChange={() => setMode('hard')}
        />
        <span>
          <b>Hard</b> — discard all working tree changes
        </span>
      </label>
    </Modal>
  )
}
