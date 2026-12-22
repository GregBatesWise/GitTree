import { useEffect, useRef, useState, type MouseEvent } from 'react'
import type { FileChange, FileDiff, RepoGroup, ReviewDetail } from '@shared/types'
import { useStore } from '../store'
import { Modal } from './Dialog'
import { DiffViewer } from './DiffViewer'
import { useFileMenu } from './ContextMenu'

interface ReviewRow {
  id: string
  name: string
  path: string
  detail?: ReviewDetail
  error?: string
}

function ReviewDiff({ path, detail, file, onContextMenu }: {
  path: string
  detail: ReviewDetail
  file: FileChange
  onContextMenu: (e: MouseEvent) => void
}) {
  const [diff, setDiff] = useState<FileDiff | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    window.api.compareFileDiff(path, detail.base, detail.target, file.path, file.origPath)
      .then((res) => {
        if (!active) return
        if (res.ok && res.data) setDiff(res.data)
        else setError(res.error || 'Could not load diff')
      })
      .catch((e) => { if (active) setError(String(e)) })
    return () => { active = false }
  }, [path, detail, file])
  if (error) return <div className="modal-note modal-warn">{error}</div>
  return <DiffViewer review={{ path: file.path, diff, onContextMenu }} />
}

export function GroupReviewDialog({ group, onClose }: { group: RepoGroup; onClose: () => void }) {
  const repos = useStore((s) => s.repos)
  const [base, setBase] = useState(group.reviewBase ?? 'vnext')
  const [request, setRequest] = useState({ base })
  const [rows, setRows] = useState<ReviewRow[] | null>(null)
  const [index, setIndex] = useState(0)
  const selected = useRef<HTMLButtonElement>(null)
  const { openMenu, menu } = useFileMenu()
  const [feedback, setFeedback] = useState('')

  const fileMenu = (e: MouseEvent, path: string, file: FileChange): void => {
    const disabled = file.status === 'deleted'
    const run = async (action: 'openFile' | 'copyFileContents'): Promise<void> => {
      setFeedback('')
      try {
        const res = await window.api[action](path, file.path)
        if (!res.ok) setFeedback(res.error || `Could not ${action === 'openFile' ? 'open' : 'copy'} ${file.path}`)
        else if (action === 'copyFileContents') setFeedback(`Copied the contents of ${file.path} to the clipboard`)
      } catch (e) {
        setFeedback(String(e))
      }
    }
    openMenu(e, file.path, [
      { label: 'Open File', disabled, onClick: () => run('openFile') },
      { label: 'Copy File Contents', disabled, onClick: () => run('copyFileContents') }
    ])
  }

  useEffect(() => {
    let active = true
    setRows(null)
    setFeedback('')
    setIndex(0)
    const load = async (id: string): Promise<ReviewRow> => {
      const repo = repos.find((r) => r.id === id)
      if (!repo) return { id, name: id, path: '', error: 'Repository not found' }
      const path = group.worktrees?.[id] ?? repo.path
      const row = { id, name: repo.name, path }
      try {
        const res = await window.api.reviewFiles(path, request.base)
        return res.ok && res.data
          ? { ...row, detail: res.data }
          : { ...row, error: res.error || 'Could not compare branches' }
      } catch (e) {
        return { ...row, error: String(e) }
      }
    }
    void Promise.all(group.repoIds.map(load)).then((results) => {
      if (active) setRows(results)
    })
    return () => { active = false }
  }, [group, repos, request])

  const files = rows?.flatMap((row) => row.detail?.files.map((file) => ({ row, file })) ?? []) ?? []
  const current = files[index]
  useEffect(() => {
    selected.current?.scrollIntoView({ block: 'nearest' })
  }, [index, rows])
  const failed = rows?.filter((row) => row.error).length ?? 0

  return (
    <Modal title={`Review group: ${group.name}`} onClose={onClose} footer={
      <>
        <button className="btn" disabled={!index} onClick={() => setIndex(index - 1)}>Previous</button>
        <button className="btn" disabled={index + 1 >= files.length} onClick={() => setIndex(index + 1)}>Next</button>
        <button className="btn" onClick={onClose}>Close</button>
      </>
    }>
      <form className="review-controls" onSubmit={(e) => {
        e.preventDefault()
        if (base.trim()) setRequest({ base: base.trim() })
      }}>
        <label>Base branch
          <input type="text" value={base} onChange={(e) => setBase(e.target.value)} />
        </label>
        <button className="btn btn-primary" disabled={!base.trim()}>Compare</button>
        <div className="modal-note">
          Committed changes since branching from <b>{request.base}</b> (no fetch).
          {rows && ` ${files.length ? `File ${index + 1} of ${files.length}` : '0 files'} across ${rows.length} repositories.`}
          {!!failed && <div className="modal-note modal-warn">{failed} failed to load.</div>}
        </div>
      </form>
      {feedback && <div className="modal-note" role="status">{feedback}</div>}
      <div className="group-review">
        <div className="file-list">
          {rows?.map(({ id, name, path, detail, error }) => (
            <section key={id}>
              <strong title={path}>{name}</strong>
              {error && <div className="modal-note modal-warn">{error}</div>}
              {detail && (
                <div className="modal-note" title={`${detail.base}...${detail.target}`}>
                  {detail.branch} into {detail.baseRef.replace(/^refs\/(heads|remotes)\//, '')}
                  {' · '}{detail.files.length} {detail.files.length === 1 ? 'file' : 'files'}
                </div>
              )}
              {detail?.files.map((file) => (
                <button key={file.path} type="button"
                  ref={current?.file === file ? selected : undefined}
                  className={'file-row' + (current?.file === file ? ' selected' : '')}
                  onClick={() => setIndex(files.findIndex((entry) => entry.file === file))}
                  onContextMenu={(e) => fileMenu(e, path, file)}
                  title={file.origPath ? `${file.origPath} → ${file.path}` : file.path}
                >
                  <span className={'st ' + file.status}>{file.index}</span>
                  <span className="path">{file.path}</span>
                </button>
              ))}
            </section>
          ))}
        </div>
        {current?.row.detail ? (
          <ReviewDiff key={index} path={current.row.path} detail={current.row.detail} file={current.file}
            onContextMenu={(e) => fileMenu(e, current.row.path, current.file)} />
        ) : (
          <div className="placeholder">
            {!rows ? 'Loading repositories…' : !rows.length ? 'No repositories in this group'
              : failed ? 'Review incomplete — check repository errors' : 'No committed changes'}
          </div>
        )}
        {menu}
      </div>
    </Modal>
  )
}
