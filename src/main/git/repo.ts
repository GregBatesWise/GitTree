import { promises as fs, watch, type FSWatcher } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { basename, dirname, join, isAbsolute, resolve } from 'node:path'
import { runGit, gitOk, onRepoWrite } from './run'
import * as P from './parsers'
import type {
  ApplyPatchOptions,
  BranchInfo,
  CommitDetail,
  CommitInfo,
  CompareDetail,
  ReviewDetail,
  FetchOptions,
  FileDiff,
  GroupCompleteFix,
  GroupCompleteOverride,
  GroupRepoResult,
  PullOptions,
  PushOptions,
  RemoteInfo,
  RepoSnapshot,
  ResetMode,
  StashDetail,
  StashInfo,
  StatusResult,
  SubmoduleInfo,
  TagInfo,
  AddWorktreeOptions,
  WorktreeInfo
} from '../../shared/types'
import { samePath } from '../../shared/paths'

export async function isGitRepo(path: string): Promise<boolean> {
  const res = await runGit(path, ['rev-parse', '--is-inside-work-tree'])
  return res.code === 0 && res.stdout.trim() === 'true'
}

export async function repoName(path: string): Promise<string> {
  const res = await runGit(path, ['rev-parse', '--show-toplevel'])
  const top = res.stdout.trim() || path
  return top.split(/[\\/]/).filter(Boolean).pop() || top
}

export async function status(path: string): Promise<StatusResult> {
  // --untracked-files=all lists new files individually instead of collapsing a
  // brand-new directory to a single entry, so added files always show up.
  const [res, mergeMessage] = await Promise.all([
    gitOk(path, ['status', '--porcelain=v2', '--branch', '--untracked-files=all']),
    readMergeMessage(path)
  ])
  return { ...P.parseStatus(res.stdout), mergeMessage }
}

async function readMergeMessage(path: string): Promise<string | null> {
  const dir = await gitDir(path)
  if (!dir) return null
  try {
    const text = await fs.readFile(join(dir, 'MERGE_MSG'), 'utf8')
    // `commit -m` keeps '#' lines, so drop git's "# Conflicts:" hints here.
    const msg = text
      .split(/\r?\n/)
      .filter((l) => !l.startsWith('#'))
      .join('\n')
      .trim()
    return msg || null
  } catch {
    return null
  }
}

// --- Caching --------------------------------------------------------------
//
// Spawning git is the dominant cost of a refresh (tens of ms per process on
// Windows before git does any work), and `log --all --topo-order` gets slow on
// large histories. One for-each-ref pass yields branches, tags and the exact
// tip of every ref; history is then logged from those tips, so it is a pure
// function of them and can be cached under a key built from them. A watcher
// on the git directory lets an unchanged repository skip even that pass.

interface Refs {
  /** Short name of the checked-out branch; null when detached. */
  headBranch: string | null
  /** What `log --all` would start from: a detached HEAD, then every ref tip. */
  tips: string[]
  /** Every ref name and target plus HEAD: what the log's decorations show. */
  names: string
  /** Object id by full refname and by short name (branches win over tags). */
  byName: Map<string, string>
  stashOid: string | null
  branches: BranchInfo[]
  tags: TagInfo[]
  readAt: number
}

interface GitDirs {
  /** This working tree's own git dir: HEAD, index, MERGE_MSG. */
  dir: string
  /** Shared by every worktree of the repository: refs, packed-refs, config, stash. */
  common: string
}

const gitDirCache = new Map<string, Promise<GitDirs | null>>()

/**
 * The git directories for `path`, found without spawning git. In a linked
 * worktree `.git` is a file pointing at `<common>/worktrees/<name>`, which in
 * turn names the common dir in its `commondir` file.
 */
function gitDirs(path: string): Promise<GitDirs | null> {
  let found = gitDirCache.get(path)
  if (!found) {
    found = (async () => {
      const top = await topLevel(path)
      if (!top) return null
      try {
        const dotGit = join(top, '.git')
        if ((await fs.stat(dotGit)).isDirectory()) return { dir: dotGit, common: dotGit }
        const m = /^gitdir:\s*(.+?)\s*$/m.exec(await fs.readFile(dotGit, 'utf8'))
        if (!m) return null
        const dir = resolve(top, m[1])
        let common = dir
        try {
          common = resolve(dir, (await fs.readFile(join(dir, 'commondir'), 'utf8')).trim())
        } catch {
          // No commondir: a submodule's gitfile, whose dir holds everything.
        }
        return { dir, common }
      } catch {
        return null
      }
    })()
    gitDirCache.set(path, found)
    void found.then((dirs) => {
      if (!dirs) gitDirCache.delete(path)
    })
  }
  return found
}

/** The working tree's own git dir (where HEAD and MERGE_MSG live), or null. */
async function gitDir(path: string): Promise<string | null> {
  return (await gitDirs(path))?.dir ?? null
}

/** HEAD's symbolic ref (null when detached) and, when detached, its commit. */
async function readHead(
  path: string,
  dir: string | null
): Promise<{ symref: string | null; detached: string | null }> {
  if (dir) {
    try {
      const text = (await fs.readFile(join(dir, 'HEAD'), 'utf8')).trim()
      // Reftable repositories park a placeholder here; ask git instead.
      if (text.startsWith('ref: ') && text !== 'ref: refs/heads/.invalid') {
        return { symref: text.slice(5).trim(), detached: null }
      }
      if (/^[0-9a-f]{40,64}$/i.test(text)) return { symref: null, detached: text }
    } catch {
      // Fall through to git.
    }
  }
  const [sym, rev] = await Promise.all([
    // Exits 1 on a detached HEAD; works on an unborn branch, unlike rev-parse.
    runGit(path, ['symbolic-ref', '-q', 'HEAD']),
    runGit(path, ['rev-parse', '-q', '--verify', 'HEAD'])
  ])
  if (sym.code === 0) return { symref: sym.stdout.trim(), detached: null }
  return { symref: null, detached: rev.code === 0 ? rev.stdout.trim() : null }
}

async function readRefs(path: string, dir: string | null): Promise<Refs> {
  const [head, res] = await Promise.all([
    readHead(path, dir),
    runGit(path, ['for-each-ref', `--format=${P.REFS_FORMAT}`])
  ])
  if (res.code !== 0) throw new Error(res.stderr.trim() || 'git for-each-ref failed')
  const parsed = P.parseRefs(res.stdout)
  const tips = new Set<string>()
  if (head.detached) tips.add(head.detached)
  const byName = new Map<string, string>()
  let stashOid: string | null = null
  for (const r of parsed.refs) {
    tips.add(r.objectname)
    byName.set(r.refname, r.objectname)
    // Sorted by refname, so heads precede remotes precede tags — git's own precedence.
    if (!byName.has(r.short)) byName.set(r.short, r.objectname)
    if (r.refname === 'refs/stash') stashOid = r.objectname
  }
  const symref = head.symref
  return {
    headBranch: symref?.startsWith('refs/heads/') ? symref.slice('refs/heads/'.length) : null,
    tips: [...tips],
    names: [
      `HEAD ${symref ?? head.detached ?? ''}`,
      ...parsed.refs.map((r) => `${r.refname} ${r.objectname}`)
    ].join('\n'),
    byName,
    stashOid,
    branches: parsed.branches,
    tags: parsed.tags,
    readAt: Date.now()
  }
}

interface Watch {
  watcher: FSWatcher
  /** Set when anything ref-related changed since the refs were last read. */
  dirty: boolean
}

const MAX_WATCHED = 30
// A safety net in case a change notification is ever missed.
const REFS_MAX_AGE_MS = 2 * 60 * 1000
const watches = new Map<string, Watch>()
const lastRefs = new Map<string, Refs>()

function isRefFile(name: string): boolean {
  const n = name.replace(/\\/g, '/')
  if (n.startsWith('worktrees/')) {
    // A worktree's HEAD decides which branches show as checked out elsewhere
    // (and, for a linked worktree, is its own HEAD); adding, removing or
    // locking one changes the worktree list. Its index churns constantly, so
    // nothing else under it counts.
    const rest = n.slice('worktrees/'.length)
    return !rest.includes('/') || /^[^/]+\/(HEAD|locked|gitdir)$/.test(rest)
  }
  return (
    n === 'HEAD' ||
    n === 'packed-refs' ||
    n === 'config' ||
    n.startsWith('refs/') ||
    n.startsWith('reftable/') ||
    n.startsWith('logs/refs/stash')
  )
}

function forgetWatch(path: string): void {
  watches.get(path)?.watcher.close()
  watches.delete(path)
  lastRefs.delete(path)
}

function watchRefs(path: string, dir: string): Watch | null {
  const existing = watches.get(path)
  if (existing) {
    watches.delete(path)
    watches.set(path, existing)
    return existing
  }
  try {
    const entry: Watch = { watcher: null as unknown as FSWatcher, dirty: true }
    entry.watcher = watch(dir, { recursive: true }, (_event, name) => {
      if (!name || isRefFile(String(name))) entry.dirty = true
    })
    entry.watcher.on('error', () => forgetWatch(path))
    watches.set(path, entry)
    if (watches.size > MAX_WATCHED) forgetWatch(watches.keys().next().value as string)
    return entry
  } catch {
    return null
  }
}

// Commands the app runs itself can finish before their change notification
// arrives, so a refresh straight after must not trust the watcher.
onRepoWrite((cwd) => {
  const w = watches.get(cwd)
  if (w) w.dirty = true
})

/** The repository's refs, re-read only when the watcher saw something change. */
async function currentRefs(path: string): Promise<Refs> {
  const dirs = await gitDirs(path)
  // Watching the common dir sees every worktree's HEAD as well as the shared refs.
  const w = dirs ? watchRefs(path, dirs.common) : null
  const last = lastRefs.get(path)
  if (w && !w.dirty && last && Date.now() - last.readAt < REFS_MAX_AGE_MS) return last
  if (w) w.dirty = false
  try {
    const refs = await readRefs(path, dirs?.dir ?? null)
    if (w && watches.get(path) === w) lastRefs.set(path, refs)
    return refs
  } catch (e) {
    if (w) w.dirty = true
    throw e
  }
}

const topLevels = new Map<string, Promise<string | null>>()

/** Working-tree root containing `path`, found by looking for `.git` rather than spawning git. */
function topLevel(path: string): Promise<string | null> {
  let found = topLevels.get(path)
  if (!found) {
    found = (async () => {
      let dir = resolve(path)
      for (;;) {
        try {
          await fs.stat(join(dir, '.git'))
          return dir
        } catch {
          const up = dirname(dir)
          if (up === dir) return null
          dir = up
        }
      }
    })()
    topLevels.set(path, found)
    // Don't remember a miss: the folder may simply not exist yet.
    void found.then((top) => {
      if (!top) topLevels.delete(path)
    })
  }
  return found
}

/**
 * Identifies the current contents of the repository's config file, or null
 * when it can't be located cheaply. Remotes live there, so it versions the
 * remote list. Linked worktrees share the main repository's config.
 */
async function configStamp(path: string): Promise<string | null> {
  const dirs = await gitDirs(path)
  if (!dirs) return null
  try {
    const st = await fs.stat(join(dirs.common, 'config'))
    return `${st.mtimeMs}:${st.size}`
  } catch {
    return null
  }
}

interface LogEntry {
  key: string
  /** Null when the caller already holds the history for `key`. */
  commits: CommitInfo[] | null
}

const MAX_LOGS_PER_REPO = 4
const MAX_LOG_REPOS = 50
const logCaches = new Map<string, { key: string; commits: CommitInfo[] }[]>()

/**
 * History from exactly the given tips. The key covers everything the output
 * depends on (tips, limit, and the ref names shown as decorations), so the
 * renderer can skip receiving — and main skip computing — a list it already has.
 */
async function logFromTips(
  path: string,
  limit: number,
  tips: string[],
  refs: Refs,
  known?: string
): Promise<LogEntry> {
  const key = createHash('sha1')
    .update(`${limit}\n${tips.join('\n')}\n\n${refs.names}`)
    .digest('hex')
    .slice(0, 16)
  if (key === known) return { key, commits: null }
  const hit = logCaches.get(path)?.find((e) => e.key === key)
  if (hit) return hit
  const entry = { key, commits: tips.length ? await logStdin(path, limit, tips) : [] }
  const next = [entry, ...(logCaches.get(path) ?? []).filter((e) => e.key !== key)]
  logCaches.delete(path)
  logCaches.set(path, next.slice(0, MAX_LOGS_PER_REPO))
  if (logCaches.size > MAX_LOG_REPOS) logCaches.delete(logCaches.keys().next().value as string)
  return entry
}

async function logStdin(path: string, limit: number, tips: string[]): Promise<CommitInfo[]> {
  const res = await runGit(
    path,
    ['log', '--stdin', '--topo-order', `--pretty=format:${P.LOG_FORMAT}`, '-n', String(limit)],
    tips.join('\n') + '\n'
  )
  if (res.code !== 0) return []
  return P.parseLog(res.stdout)
}

/** History for `ref` (every ref when empty); key is '' when it can't be cached. */
async function logWithRefs(
  path: string,
  limit: number,
  ref: string | undefined,
  refs: Refs,
  known?: string
): Promise<LogEntry> {
  if (!ref) return logFromTips(path, limit, refs.tips, refs, known)
  const oid = refs.byName.get(ref)
  if (oid) return logFromTips(path, limit, [oid], refs, known)
  // Not a ref name (a hash, `HEAD~3`, …): nothing to key it on.
  return { key: '', commits: await rawLog(path, limit, ref) }
}

const stashCaches = new Map<string, { stamp: string; data: StashInfo[] }>()

async function stashesWithRefs(path: string, refs: Refs): Promise<StashInfo[]> {
  if (!refs.stashOid) {
    stashCaches.delete(path)
    return []
  }
  const dir = (await gitDirs(path))?.common
  if (!dir) return stashes(path)
  let stamp = refs.stashOid
  try {
    const st = await fs.stat(join(dir, 'logs', 'refs', 'stash'))
    stamp += `:${st.mtimeMs}:${st.size}`
  } catch {
    // Reflog missing: the oid alone still versions the newest entry.
  }
  const hit = stashCaches.get(path)
  if (hit?.stamp === stamp) return hit.data
  const data = await stashes(path)
  stashCaches.set(path, { stamp, data })
  return data
}

const remoteCaches = new Map<string, { stamp: string; data: RemoteInfo[] }>()

async function remotesCached(path: string): Promise<RemoteInfo[]> {
  const stamp = await configStamp(path)
  const hit = remoteCaches.get(path)
  if (stamp && hit?.stamp === stamp) return hit.data
  const data = await remotes(path)
  if (stamp) remoteCaches.set(path, { stamp, data })
  return data
}

/**
 * Everything a full refresh needs except status (fetched separately so it can
 * paint first). With `followHead` the history follows the checked-out branch
 * (falling back to `ref` on a detached HEAD); the resolved ref is returned as
 * `historyBranch`. When the history's key equals `knownLogKey`, `commits` is
 * null and the caller keeps the list it has. Submodules are deliberately
 * excluded: `git submodule status` can take seconds, so callers load it separately.
 */
export async function snapshot(
  path: string,
  ref: string | undefined,
  followHead: boolean,
  knownLogKey?: string,
  limit = 500
): Promise<RepoSnapshot> {
  const attempt = async <T>(fn: () => Promise<T>, fallback: T): Promise<[T, string | null]> => {
    try {
      return [await fn(), null]
    } catch (e) {
      return [fallback, String((e as Error)?.message || e)]
    }
  }
  const remotesP = attempt(() => remotesCached(path), [] as RemoteInfo[])
  const [refs, refsError] = await attempt<Refs | null>(() => currentRefs(path), null)
  if (!refs) {
    return {
      historyBranch: ref ?? '',
      commits: [],
      logKey: '',
      branches: [],
      stashes: [],
      remotes: (await remotesP)[0],
      tags: [],
      error: refsError
    }
  }
  const historyBranch = followHead && refs.headBranch ? refs.headBranch : (ref ?? '')
  const [lg, sh, rm] = await Promise.all([
    attempt(() => logWithRefs(path, limit, historyBranch || undefined, refs, knownLogKey), {
      key: '',
      commits: [] as CommitInfo[] | null
    }),
    attempt(() => stashesWithRefs(path, refs), [] as StashInfo[]),
    remotesP
  ])
  const error = [lg, sh, rm].map(([, e]) => e).find((e) => e) ?? null
  return {
    historyBranch,
    commits: lg[0].commits,
    logKey: lg[0].key,
    branches: refs.branches,
    stashes: sh[0],
    remotes: rm[0],
    tags: refs.tags,
    error
  }
}

export async function log(path: string, limit = 500, ref?: string): Promise<CommitInfo[]> {
  const refs = await currentRefs(path)
  return (await logWithRefs(path, limit, ref, refs)).commits ?? []
}

async function rawLog(path: string, limit: number, ref?: string): Promise<CommitInfo[]> {
  const scope = ref && ref.trim() ? [ref] : ['--all']
  const res = await runGit(path, [
    'log',
    ...scope,
    '--topo-order',
    `--pretty=format:${P.LOG_FORMAT}`,
    '-n',
    String(limit)
  ])
  // A repository with no commits yet exits non-zero; treat as empty history.
  if (res.code !== 0) return []
  return P.parseLog(res.stdout)
}

/** Searches every commit on every ref by SHA prefix, message or author. */
export async function searchLog(path: string, query: string): Promise<CommitInfo[]> {
  const q = query.trim()
  if (!q) return []
  const base = [
    'log',
    '--all',
    '--topo-order',
    '--regexp-ignore-case',
    '--fixed-strings',
    `--pretty=format:${P.LOG_FORMAT}`
  ]
  // git ANDs --grep with --author, so each needs its own walk.
  const runs = [runGit(path, [...base, `--grep=${q}`]), runGit(path, [...base, `--author=${q}`])]
  // Direct lookup also finds commits no ref reaches (e.g. dropped stashes, rewritten history).
  const isSha = /^[0-9a-f]{4,40}$/i.test(q)
  if (isSha) runs.unshift(runGit(path, ['log', '--no-walk', `--pretty=format:${P.LOG_FORMAT}`, q, '--']))
  const results = await Promise.all(runs)
  const shaHits = isSha && results[0].code === 0 ? P.parseLog(results[0].stdout) : []
  const seen = new Set(shaHits.map((c) => c.hash))
  const rest: CommitInfo[] = []
  for (const r of isSha ? results.slice(1) : results) {
    if (r.code !== 0) continue
    for (const c of P.parseLog(r.stdout)) {
      if (seen.has(c.hash)) continue
      seen.add(c.hash)
      rest.push(c)
    }
  }
  rest.sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
  return [...shaHits, ...rest]
}

export async function branches(path: string): Promise<BranchInfo[]> {
  const fmt = [
    '%(HEAD)',
    '%(refname)',
    '%(refname:short)',
    '%(upstream:short)',
    '%(upstream:track)',
    '%(worktreepath)'
  ].join('\t')
  const res = await gitOk(path, ['for-each-ref', `--format=${fmt}`, 'refs/heads', 'refs/remotes'])
  return P.parseBranches(res.stdout)
}

export async function stashes(path: string): Promise<StashInfo[]> {
  const res = await runGit(path, ['stash', 'list', '--pretty=format:%gd%x1f%s'])
  if (res.code !== 0) return []
  return P.parseStashes(res.stdout)
}

export async function remotes(path: string): Promise<RemoteInfo[]> {
  const res = await runGit(path, ['remote', '-v'])
  if (res.code !== 0) return []
  return P.parseRemotes(res.stdout)
}

export async function tags(path: string): Promise<TagInfo[]> {
  const res = await runGit(path, [
    'for-each-ref',
    '--sort=-creatordate',
    `--format=${P.TAG_FORMAT}`,
    'refs/tags'
  ])
  if (res.code !== 0) return []
  return P.parseTags(res.stdout)
}

export async function submodules(path: string): Promise<SubmoduleInfo[]> {
  // `git submodule status` costs well over a second on Windows (it starts a
  // shell script) and, without a .gitmodules, just fails. Skip it outright.
  const top = await topLevel(path)
  if (top) {
    try {
      await fs.stat(join(top, '.gitmodules'))
    } catch {
      return []
    }
  }
  const res = await runGit(path, ['submodule', 'status'])
  if (res.code !== 0) return []
  return P.parseSubmodules(res.stdout)
}

export async function diffWorkingFile(
  path: string,
  file: string,
  staged: boolean,
  untracked: boolean
): Promise<FileDiff> {
  if (untracked) {
    const res = await runGit(path, ['diff', '--no-index', '--', '/dev/null', file])
    if (res.stdout.trim()) return P.parseDiff(file, res.stdout)
    // Fallback for platforms where --no-index against /dev/null yields nothing.
    try {
      const abs = isAbsolute(file) ? file : join(path, file)
      const content = await fs.readFile(abs, 'utf8')
      return P.syntheticAddedDiff(file, content)
    } catch {
      return { path: file, binary: false, hunks: [] }
    }
  }
  const args = staged ? ['diff', '--cached', '--', file] : ['diff', '--', file]
  const res = await runGit(path, args)
  return P.parseDiff(file, res.stdout)
}

export async function commitDetail(path: string, hash: string): Promise<CommitDetail> {
  const info = await gitOk(path, ['show', '--no-patch', `--pretty=format:${P.LOG_FORMAT}`, hash])
  const commit = P.parseLog(info.stdout)[0]
  const fres = await runGit(path, [
    'show',
    '--name-status',
    '--first-parent',
    '-M',
    '--pretty=format:',
    hash
  ])
  const files = P.parseNameStatus(fres.stdout)
  return { commit, files }
}

export async function commitFileDiff(
  path: string,
  hash: string,
  file: string
): Promise<FileDiff> {
  const res = await runGit(path, ['show', '--first-parent', '-M', '--format=', hash, '--', file])
  return P.parseDiff(file, res.stdout)
}

export async function reviewDetail(path: string, base: string): Promise<ReviewDetail> {
  const baseRef = await groupBaseRef(path, base)
  const head = await gitOk(path, ['rev-parse', 'HEAD', '--abbrev-ref', 'HEAD'])
  const [target, branch] = head.stdout.trim().split(/\r?\n/)
  const fork = (await gitOk(path, ['merge-base', baseRef, target])).stdout.trim()
  return { ...(await compareDetail(path, fork, target)), baseRef, branch }
}

export async function compareDetail(
  path: string,
  base: string,
  target: string
): Promise<CompareDetail> {
  const res = await gitOk(path, ['-c', 'core.quotePath=false', 'diff', '--name-status', '-M', base, target, '--'])
  return { base, target, files: P.parseNameStatus(res.stdout) }
}

export async function compareFileDiff(
  path: string,
  base: string,
  target: string,
  file: string,
  origPath?: string
): Promise<FileDiff> {
  const paths = origPath ? [origPath, file] : [file]
  const res = await gitOk(path, ['diff', '-M', base, target, '--', ...paths.map((p) => `:(literal)${p}`)])
  return P.parseDiff(file, res.stdout)
}

export async function stashFiles(path: string, ref: string): Promise<StashDetail> {
  // -u includes untracked files captured by `git stash push -u`.
  const res = await runGit(path, ['stash', 'show', '-u', '--name-status', '-M', ref])
  if (res.code !== 0) return { ref, files: [] }
  return { ref, files: P.parseNameStatus(res.stdout) }
}

export async function stashFileDiff(
  path: string,
  ref: string,
  file: string
): Promise<FileDiff> {
  // Tracked changes live between the stash base (^1) and the stash commit.
  const tracked = await runGit(path, ['diff', `${ref}^1`, ref, '--', file])
  if (tracked.stdout.trim()) return P.parseDiff(file, tracked.stdout)
  // Untracked files (stashed with -u) live in the third parent (^3).
  const untracked = await runGit(path, ['diff', `${ref}^1`, `${ref}^3`, '--', file])
  if (untracked.stdout.trim()) return P.parseDiff(file, untracked.stdout)
  return { path: file, binary: false, hunks: [] }
}

export async function stage(path: string, files: string[]): Promise<void> {
  await gitOk(path, ['add', '--', ...files])
}

export async function unstage(path: string, files: string[]): Promise<void> {
  await gitOk(path, ['restore', '--staged', '--', ...files])
}

export async function stageAll(path: string): Promise<void> {
  await gitOk(path, ['add', '-A'])
}

export async function unstageAll(path: string): Promise<void> {
  await gitOk(path, ['reset'])
}

export async function discard(path: string, files: string[]): Promise<void> {
  // Restore tracked files from HEAD and remove untracked ones. Individual
  // commands may fail depending on whether a file is tracked; ignore those.
  await runGit(path, ['checkout', '--', ...files])
  await runGit(path, ['clean', '-f', '--', ...files])
}

export async function applyPatch(
  path: string,
  patch: string,
  opts: ApplyPatchOptions
): Promise<void> {
  const tmp = join(tmpdir(), `gittree-${Date.now()}-${Math.random().toString(36).slice(2)}.patch`)
  await fs.writeFile(tmp, patch, 'utf8')
  try {
    const args = ['apply', '--recount', '--whitespace=nowarn']
    if (opts.cached) args.push('--cached')
    if (opts.reverse) args.push('--reverse')
    args.push('--', tmp)
    await gitOk(path, args)
  } finally {
    await fs.rm(tmp, { force: true })
  }
}

export async function commit(path: string, message: string, amend: boolean): Promise<void> {
  const args = ['commit', '-m', message]
  if (amend) args.push('--amend')
  await gitOk(path, args)
}

export async function checkout(path: string, name: string): Promise<void> {
  await gitOk(path, ['checkout', name])
}

export async function createBranch(
  path: string,
  name: string,
  checkoutNew: boolean,
  startPoint?: string
): Promise<void> {
  if (checkoutNew) {
    await gitOk(path, ['checkout', '-b', name, ...(startPoint ? [startPoint] : [])])
  } else {
    await gitOk(path, ['branch', name, ...(startPoint ? [startPoint] : [])])
  }
}

export async function merge(path: string, name: string): Promise<void> {
  await gitOk(path, ['merge', name])
}

export async function deleteBranch(path: string, name: string, force: boolean): Promise<void> {
  await gitOk(path, ['branch', force ? '-D' : '-d', name])
}

export async function renameBranch(
  path: string,
  oldName: string,
  newName: string
): Promise<void> {
  await gitOk(path, ['branch', '-m', oldName, newName])
}

export async function push(path: string, opts: PushOptions): Promise<void> {
  const args = ['push']
  if (opts.force) args.push('--force-with-lease')
  if (opts.setUpstream) args.push('-u')
  if (opts.remote) args.push(opts.remote)
  if (opts.branch) args.push(opts.branch)
  await gitOk(path, args)
}

export async function pull(path: string, opts: PullOptions): Promise<void> {
  const args = ['pull']
  if (opts.rebase) args.push('--rebase')
  await gitOk(path, args)
}

export async function fetch(path: string, opts: FetchOptions): Promise<void> {
  const args = ['fetch', '--all']
  if (opts.prune) args.push('--prune')
  await gitOk(path, args)
}

export async function stashSave(
  path: string,
  message: string,
  includeUntracked: boolean
): Promise<void> {
  const args = ['stash', 'push']
  if (includeUntracked) args.push('-u')
  if (message) args.push('-m', message)
  await gitOk(path, args)
}

export async function stashApply(path: string, ref: string, pop: boolean): Promise<void> {
  await gitOk(path, ['stash', pop ? 'pop' : 'apply', ref])
}

export async function stashDrop(path: string, ref: string): Promise<void> {
  await gitOk(path, ['stash', 'drop', ref])
}

export async function addRemote(path: string, name: string, url: string): Promise<void> {
  await gitOk(path, ['remote', 'add', name, url])
}

export async function removeRemote(path: string, name: string): Promise<void> {
  await gitOk(path, ['remote', 'remove', name])
}

export async function createTag(
  path: string,
  name: string,
  ref: string | undefined,
  message: string | undefined
): Promise<void> {
  const args = ['tag']
  if (message && message.trim()) args.push('-a', '-m', message)
  args.push(name)
  if (ref) args.push(ref)
  await gitOk(path, args)
}

export async function deleteTag(path: string, name: string): Promise<void> {
  await gitOk(path, ['tag', '-d', name])
}

export async function pushTag(path: string, remote: string, name: string): Promise<void> {
  await gitOk(path, ['push', remote, `refs/tags/${name}`])
}

/** Tag names present on the remote (network call). */
export async function remoteTags(path: string, remote: string): Promise<string[]> {
  if (!remote || remote.startsWith('-')) throw new Error('Invalid remote')
  const res = await gitOk(path, ['ls-remote', '--tags', '--refs', remote])
  return res.stdout
    .split('\n')
    .map((l) => l.split('\t')[1]?.trim())
    .filter((r): r is string => !!r && r.startsWith('refs/tags/'))
    .map((r) => r.slice('refs/tags/'.length))
}

export async function submoduleUpdate(
  path: string,
  init: boolean,
  paths?: string[]
): Promise<void> {
  const args = ['submodule', 'update']
  if (init) args.push('--init')
  args.push('--recursive')
  if (paths && paths.length) args.push('--', ...paths)
  await gitOk(path, args)
}

export async function rebase(path: string, onto: string): Promise<void> {
  await gitOk(path, ['rebase', onto])
}

export async function revertCommit(path: string, hash: string): Promise<void> {
  await gitOk(path, ['revert', '--no-edit', hash])
}

export async function resetTo(path: string, hash: string, mode: ResetMode): Promise<void> {
  await gitOk(path, ['reset', `--${mode}`, hash])
}

/** `mainline` is required for merge commits: the 1-based parent to diff against. */
export async function cherryPick(path: string, hash: string, mainline?: number): Promise<void> {
  const args = ['cherry-pick']
  if (mainline !== undefined) {
    if (!Number.isInteger(mainline) || mainline < 1) throw new Error('Invalid mainline parent')
    args.push('-m', String(mainline))
  }
  await gitOk(path, [...args, hash])
}

export async function restoreFileFromCommit(
  path: string,
  hash: string,
  file: string
): Promise<void> {
  await gitOk(path, ['checkout', hash, '--', file])
}

/**
 * Resolves a conflicted file wholesale with one side's version and stages it.
 * "ours" is the current branch, "theirs" the incoming one (VS Code's Current /
 * Incoming). When that side deleted the file, resolving to it means removing it.
 */
export async function resolveConflict(
  path: string,
  file: string,
  side: 'ours' | 'theirs'
): Promise<void> {
  const res = await runGit(path, ['checkout', `--${side}`, '--', file])
  if (res.code === 0) {
    await gitOk(path, ['add', '--', file])
  } else if (/does not have (our|their) version/i.test(res.stderr)) {
    await gitOk(path, ['rm', '--quiet', '--', file])
  } else {
    throw new Error(res.stderr.trim() || `Could not resolve "${file}"`)
  }
}

async function refExists(path: string, ref: string): Promise<boolean> {
  const res = await runGit(path, ['rev-parse', '--verify', '--quiet', ref])
  return res.code === 0 && !!res.stdout.trim()
}

/**
 * Where a group's worktree of the repository at `path` goes: beside the
 * repositories, as `<parent>/.worktrees/<branch>/<repo folder>`, so one
 * group's checkouts sit together in one folder.
 */
function groupWorktreePath(path: string, branch: string): string {
  const folder = branch.trim().replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '') || 'group'
  return join(dirname(resolve(path)), '.worktrees', folder, basename(resolve(path)))
}

async function isEmptyOrMissing(dir: string): Promise<boolean> {
  try {
    return (await fs.readdir(dir)).length === 0
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT'
  }
}

type GroupWorktreePlan =
  /** Create `branch` from `start` in a new worktree at `target`. */
  | { kind: 'create'; target: string; start: string }
  /** `branch` exists but isn't checked out: check it out in a new worktree at `target`. */
  | { kind: 'checkout'; target: string }
  /** `branch` is already checked out at `target` (undefined = the bookmarked folder). */
  | { kind: 'existing'; target?: string }

/**
 * Plans the group's worktree for one repository, or throws why it can't be
 * made. The bookmarked folder is never touched, so its uncommitted work
 * doesn't matter. Fetches first so the branch starts from the latest `base`.
 * A repository that already has the branch (e.g. one added to the group after
 * the branch was started) keeps or gets a worktree of it rather than blocking
 * the rest.
 */
async function groupWorktreePlan(
  path: string,
  base: string,
  branch: string
): Promise<GroupWorktreePlan> {
  if (!(await isGitRepo(path))) throw new Error('Not a Git repository')
  if (base === branch) throw new Error('The base and new branch must differ')
  if (await refExists(path, `refs/heads/${branch}`)) {
    const list = await gitOk(path, ['worktree', 'list', '--porcelain'])
    const owner = P.parseWorktrees(list.stdout).find((w) => !w.bare && w.branch === branch)
    if (owner) {
      if (owner.prunable || !(await isGitRepo(owner.path))) {
        throw new Error(`Worktree for "${branch}" is unavailable: ${owner.path}`)
      }
      return { kind: 'existing', target: owner.main ? undefined : owner.path }
    }
    const target = groupWorktreePath(path, branch)
    if (!(await isEmptyOrMissing(target))) throw new Error(`Folder already exists and isn't empty: ${target}`)
    return { kind: 'checkout', target }
  }
  const target = groupWorktreePath(path, branch)
  if (!(await isEmptyOrMissing(target))) throw new Error(`Folder already exists and isn't empty: ${target}`)
  await gitOk(path, ['fetch', '--all', '--prune'])
  return { kind: 'create', target, start: await groupBaseRef(path, base) }
}

async function groupBaseRef(path: string, base: string): Promise<string> {
  await gitOk(path, ['check-ref-format', `refs/heads/${base}`])
  const res = await gitOk(path, ['for-each-ref', '--format=%(refname)', `refs/remotes/*/${base}`])
  const remotes = res.stdout.split('\n').map((l) => l.trim()).filter(Boolean)
  const start =
    remotes.find((r) => r === `refs/remotes/origin/${base}`) ??
    (remotes.length === 1 ? remotes[0] : null) ??
    ((await refExists(path, `refs/heads/${base}`)) ? `refs/heads/${base}` : null)
  if (!start) {
    throw new Error(
      remotes.length > 1
        ? `"${base}" exists on ${remotes.length} remotes and none is origin`
        : `No branch "${base}" locally or on a remote`
    )
  }
  return start
}

/** Dry run of createGroupBranch across a group's repositories. */
export async function checkGroupBranch(
  paths: string[],
  base: string,
  branch: string
): Promise<GroupRepoResult[]> {
  return Promise.all(
    paths.map(async (path) => {
      try {
        const plan = await groupWorktreePlan(path, base, branch)
        const message =
          plan.kind === 'create'
            ? `Ready — will create "${branch}" from "${plan.start}" in ${plan.target}`
            : plan.kind === 'checkout'
              ? `Ready — will check out existing "${branch}" in ${plan.target}`
              : `Already has "${branch}" in ${plan.target ?? path} — will use it`
        return { path, worktreePath: plan.target, ok: true, message }
      } catch (e) {
        return { path, ok: false, message: String((e as Error)?.message || e) }
      }
    })
  )
}

/**
 * Gives the group its own worktree in each repository: `branch` is created
 * from the freshly fetched `base` and checked out in a new folder, leaving the
 * bookmarked folder as it was. Repositories that already have `branch` reuse
 * its worktree, or get one for it.
 */
export async function createGroupBranch(
  paths: string[],
  base: string,
  branch: string
): Promise<GroupRepoResult[]> {
  const results: GroupRepoResult[] = []
  for (const path of paths) {
    try {
      const plan = await groupWorktreePlan(path, base, branch)
      if (plan.kind === 'existing') {
        results.push({
          path,
          worktreePath: plan.target,
          ok: true,
          message: `Using existing "${branch}" in ${plan.target ?? path}`
        })
        continue
      }
      forgetPath(plan.target)
      if (plan.kind === 'checkout') {
        await gitOk(path, ['worktree', 'add', '--end-of-options', plan.target, branch])
        results.push({
          path,
          worktreePath: plan.target,
          ok: true,
          message: `Checked out existing "${branch}" in ${plan.target}`
        })
        continue
      }
      // --no-track: the new branch must not push to (or pull from) the base.
      await gitOk(path, [
        'worktree', 'add', '--no-track', '-b', branch, '--end-of-options', plan.target, plan.start
      ])
      results.push({
        path,
        worktreePath: plan.target,
        ok: true,
        message: `Created "${branch}" from "${plan.start}" in ${plan.target}`
      })
    } catch (e) {
      results.push({ path, ok: false, message: String((e as Error)?.message || e) })
    }
  }
  return results
}

/** Number of remotes that have a branch with this name (e.g. origin/vnext). */
async function remoteBranchCount(path: string, name: string): Promise<number> {
  const res = await runGit(path, ['for-each-ref', '--format=%(refname)', `refs/remotes/*/${name}`])
  if (res.code !== 0) return 0
  return res.stdout.split('\n').filter((l) => l.trim()).length
}

/**
 * Shared preflight for preview and execution. Reusing an existing worktree
 * changes neither index, so dirty files in either tree are not a blocker.
 */
async function groupCheckoutRepo(path: string, branch: string, execute: boolean): Promise<GroupRepoResult> {
  if (!(await isGitRepo(path))) throw new Error('Not a Git repository')
  const st = await status(path)
  if (st.branch === branch) return { path, ok: true, message: `Already on "${branch}"` }
  const list = await gitOk(path, ['worktree', 'list', '--porcelain'])
  const owner = P.parseWorktrees(list.stdout).find((w) => !w.bare && w.branch === branch)
  if (owner) {
    if (owner.prunable || !(await isGitRepo(owner.path))) {
      throw new Error(`Worktree for "${branch}" is unavailable: ${owner.path}`)
    }
    return { path, worktreePath: owner.path, ok: true, message: `Use existing worktree: ${owner.path}` }
  }
  const dirty = [...st.staged, ...st.unstaged].filter((f) => f.status !== 'untracked')
  if (dirty.length) {
    throw new Error(`${dirty.length} uncommitted change${dirty.length === 1 ? '' : 's'} — commit or stash first`)
  }
  if (!(await refExists(path, `refs/heads/${branch}`))) {
    const remotes = await remoteBranchCount(path, branch)
    if (!remotes) throw new Error(`No branch "${branch}" locally or on a remote`)
    if (remotes > 1) {
      throw new Error(`Branch "${branch}" exists on ${remotes} remotes — check it out manually once so git knows which to track`)
    }
  }
  if (execute) await gitOk(path, ['checkout', branch])
  return { path, ok: true, message: execute ? `Checked out "${branch}"` : `Ready — will check out "${branch}"` }
}

/** Dry run of checkoutGroupBranch across a group's repositories. */
export async function checkGroupCheckout(
  paths: string[],
  branch: string
): Promise<GroupRepoResult[]> {
  return Promise.all(
    paths.map(async (path) => {
      try {
        return await groupCheckoutRepo(path, branch, false)
      } catch (e) {
        return { path, ok: false, message: String((e as Error)?.message || e) }
      }
    })
  )
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

/**
 * Whether each repository has an empty working directory and nothing left to
 * push: the current branch has an upstream and no local branch is ahead of its
 * upstream. Compares against the last-fetched remote state.
 */
export async function checkGroupClean(paths: string[]): Promise<GroupRepoResult[]> {
  return Promise.all(
    paths.map(async (path) => {
      try {
        if (!(await isGitRepo(path))) return { path, ok: false, message: 'Not a Git repository' }
        const [st, all] = await Promise.all([status(path), branches(path)])
        const problems: string[] = []
        const files = [...st.staged, ...st.unstaged]
        const untracked = files.filter((f) => f.status === 'untracked').length
        // A file can be both staged and modified; count it once.
        const changed = new Set(files.filter((f) => f.status !== 'untracked').map((f) => f.path))
        if (changed.size) problems.push(plural(changed.size, 'uncommitted change'))
        if (untracked) problems.push(plural(untracked, 'untracked file'))
        if (!st.branch) problems.push('Detached HEAD')
        for (const b of all) {
          if (b.isRemote) continue
          if (b.current && !b.upstream) problems.push(`"${b.name}" has never been pushed`)
          else if (b.current && b.gone) problems.push(`"${b.name}" upstream was deleted`)
          else if (b.ahead) {
            problems.push(`"${b.name}" has ${plural(b.ahead, 'unpushed commit')}`)
          }
        }
        if (problems.length) return { path, ok: false, message: problems.join(' · ') }
        const behind = st.behind ? ` (${st.behind} behind ${st.upstream})` : ''
        return { path, ok: true, message: `Clean — "${st.branch}" is pushed${behind}` }
      } catch (e) {
        return { path, ok: false, message: String((e as Error)?.message || e) }
      }
    })
  )
}

/** Checks out the already-existing `branch` in each repository. */
export async function checkoutGroupBranch(
  paths: string[],
  branch: string
): Promise<GroupRepoResult[]> {
  const results: GroupRepoResult[] = []
  for (const path of paths) {
    try {
      results.push(await groupCheckoutRepo(path, branch, true))
    } catch (e) {
      results.push({ path, ok: false, message: String((e as Error)?.message || e) })
    }
  }
  return results
}

/** A Complete group blocker, optionally with a one-click resolution. */
class CompleteBlocker extends Error {
  constructor(
    message: string,
    readonly fix?: GroupCompleteFix
  ) {
    super(message)
  }
}

function completeFailure(path: string, e: unknown): GroupRepoResult {
  const fix = e instanceof CompleteBlocker ? e.fix : undefined
  return { path, ok: false, message: String((e as Error)?.message || e), ...(fix ? { fix } : {}) }
}

/** Check and execute the same local cleanup without syncing the bookmarked folder. */
async function groupCompleteRepo(
  path: string,
  base: string,
  branch: string,
  ov: GroupCompleteOverride,
  execute: boolean
): Promise<GroupRepoResult> {
  if (!(await isGitRepo(path))) throw new Error('Not a Git repository')
  if (base === branch) throw new Error('The base and feature branch must differ')
  await gitOk(path, ['check-ref-format', `refs/heads/${branch}`])
  await gitOk(path, ['check-ref-format', `refs/heads/${base}`])

  const [list, top, hasBranch] = await Promise.all([
    gitOk(path, ['worktree', 'list', '--porcelain']),
    topLevel(path),
    refExists(path, `refs/heads/${branch}`)
  ])
  const trees = P.parseWorktrees(list.stdout).filter((w) => !w.bare)
  const here = (w: WorktreeInfo): boolean => samePath(w.path, top ?? path)
  // Only a folder sitting on the doomed branch is moved; any other branch is left alone.
  const switchToBase = trees.some((w) => here(w) && w.branch === branch)

  if (switchToBase) {
    if (!(await refExists(path, `refs/heads/${base}`))) {
      throw new Error(`"${branch}" is checked out here. Switch to another branch first or choose a local base.`)
    }
    const baseElsewhere = trees.find((w) => w.branch === base && !here(w))
    if (baseElsewhere) {
      throw new Error(`"${base}" is checked out in another worktree: ${baseElsewhere.path}`)
    }
    const st = await gitOk(path, ['--no-optional-locks', 'status', '--porcelain'])
    if (st.stdout.trim()) throw new Error(`Commit or stash changes before switching off "${branch}"`)
  }

  const remove: { tree: WorktreeInfo; changes: number }[] = []
  for (const w of trees) {
    if (w.branch !== branch || here(w)) continue
    if (w.main) throw new Error(`"${branch}" is checked out in the main working tree: ${w.path}`)
    if (w.locked) throw new Error(`Worktree is locked: ${w.path}`)
    let changes = 0
    if (!w.prunable) {
      const wst = await gitOk(w.path, ['--no-optional-locks', 'status', '--porcelain'])
      changes = wst.stdout.split('\n').filter((l) => l.trim()).length
      if (changes && !ov.discardChanges) {
        throw new CompleteBlocker(
          `Worktree has ${plural(changes, 'uncommitted change')}: ${w.path}`,
          'discardChanges'
        )
      }
    }
    remove.push({ tree: w, changes })
  }

  if (hasBranch && !ov.forceDelete) {
    // A repository may not use the group's base. Its current checkout can
    // still prove the feature commits are retained after cleanup.
    const tips = [`refs/heads/${base}`, `refs/remotes/origin/${base}`]
    if (!switchToBase) tips.push('HEAD')
    let merged = false
    for (const tip of tips) {
      if (!(await refExists(path, tip))) continue
      const result = await runGit(path, ['merge-base', '--is-ancestor', `refs/heads/${branch}`, tip])
      if (result.code === 0) {
        merged = true
        break
      }
      if (result.code !== 1) throw new Error(result.stderr || 'Could not check merge status')
    }
    if (!merged) throw new CompleteBlocker(`Cannot verify "${branch}" is merged locally`, 'forceDelete')
  }

  const discarded = remove.reduce((n, r) => n + r.changes, 0)
  const steps: string[] = []
  if (switchToBase) steps.push(`switch to "${base}"`)
  if (discarded) steps.push(`discard ${plural(discarded, 'uncommitted change')}`)
  if (remove.length) steps.push(`remove ${plural(remove.length, 'worktree')}`)
  if (hasBranch) steps.push(`delete "${branch}"`)
  if (!steps.length) return { path, ok: true, message: 'Nothing to remove' }

  if (execute) {
    if (switchToBase) await gitOk(path, ['switch', '--no-guess', '--', base])
    for (const { tree, changes } of remove) {
      await removeWorktree(path, tree.path, changes > 0)
    }
    if (hasBranch) await gitOk(path, ['branch', '-D', '--', branch])
  }

  const summary = steps.join(', ')
  return {
    path,
    ok: true,
    message: execute ? `Done — ${summary}` : `Ready — will ${summary}`
  }
}

/** Dry run of completeGroup across a group's repositories. */
export async function checkGroupComplete(
  paths: string[],
  base: string,
  branch: string,
  overrides: Record<string, GroupCompleteOverride>
): Promise<GroupRepoResult[]> {
  return Promise.all(
    paths.map(async (path) => {
      try {
        return await groupCompleteRepo(path, base, branch, overrides[path] ?? {}, false)
      } catch (e) {
        return completeFailure(path, e)
      }
    })
  )
}

/** Removes the feature's linked worktrees and local branch in each repository. */
export async function completeGroup(
  paths: string[],
  base: string,
  branch: string,
  overrides: Record<string, GroupCompleteOverride>
): Promise<GroupRepoResult[]> {
  const results: GroupRepoResult[] = []
  for (const path of paths) {
    try {
      results.push(await groupCompleteRepo(path, base, branch, overrides[path] ?? {}, true))
    } catch (e) {
      results.push(completeFailure(path, e))
    }
  }
  return results
}

// --- Worktrees ------------------------------------------------------------

/** Drops everything cached about a working-tree folder that was just created or removed. */
function forgetPath(target: string): void {
  for (const key of [...topLevels.keys()]) if (samePath(key, target)) topLevels.delete(key)
  for (const key of [...gitDirCache.keys()]) if (samePath(key, target)) gitDirCache.delete(key)
  for (const key of [...watches.keys()]) if (samePath(key, target)) forgetWatch(key)
}

/**
 * Every working tree of the repository at `path`, the main one first. Their
 * uncommitted-change counts cost a git call each, so are only read when the
 * repository actually has linked worktrees.
 */
export async function worktrees(path: string): Promise<WorktreeInfo[]> {
  const [res, top] = await Promise.all([
    runGit(path, ['worktree', 'list', '--porcelain']),
    topLevel(path)
  ])
  if (res.code !== 0) return []
  const list = P.parseWorktrees(res.stdout)
  for (const w of list) w.current = samePath(w.path, top)
  if (list.length > 1) {
    await Promise.all(
      list.map(async (w) => {
        if (w.bare || w.prunable) return
        const st = await runGit(w.path, ['--no-optional-locks', 'status', '--porcelain'])
        w.changes = st.code === 0 ? st.stdout.split('\n').filter((l) => l.trim()).length : null
      })
    )
  }
  return list
}

export async function addWorktree(path: string, opts: AddWorktreeOptions): Promise<void> {
  const target = opts.path.trim()
  if (!target || !isAbsolute(target)) throw new Error('The worktree folder must be an absolute path.')
  if (!opts.ref.trim()) throw new Error('Choose a branch or commit to check out.')
  const args = ['worktree', 'add']
  if (opts.detach) args.push('--detach')
  else if (opts.newBranch?.trim()) args.push('-b', opts.newBranch.trim())
  // Positional arguments can't then be mistaken for options, whatever they hold.
  args.push('--end-of-options', target, opts.ref.trim())
  forgetPath(target)
  await gitOk(path, args)
}

/** Removes a linked worktree; `force` also discards its changes and overrides a lock. */
export async function removeWorktree(path: string, target: string, force: boolean): Promise<void> {
  // A doubled --force is git's way of saying "even though it is locked".
  const args = ['worktree', 'remove', ...(force ? ['--force', '--force'] : [])]
  await gitOk(path, [...args, '--end-of-options', target])
  forgetPath(target)
}

export async function pruneWorktrees(path: string): Promise<void> {
  await gitOk(path, ['worktree', 'prune'])
}

export async function lockWorktree(
  path: string,
  target: string,
  lock: boolean,
  reason?: string
): Promise<void> {
  const args = lock
    ? ['worktree', 'lock', ...(reason?.trim() ? ['--reason', reason.trim()] : [])]
    : ['worktree', 'unlock']
  await gitOk(path, [...args, '--end-of-options', target])
}