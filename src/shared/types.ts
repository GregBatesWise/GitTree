// Shared types used by main, preload and renderer.

export interface RepoBookmark {
  id: string
  name: string
  path: string
}

export interface RepoGroup {
  id: string
  name: string
  repoIds: string[]
  /** Optional issue/feature id appended to every commit made in this group, e.g. "190190" -> "#190190". */
  featureId?: string
}

export interface AppSettings {
  lastRepoPath?: string
  lastGroupId?: string
  /**
   * When true (the default) the active group's feature id is appended to every
   * commit message. The commit box shows an opt-out checkbox bound to this.
   */
  appendFeatureId?: boolean
}

/** Outcome of one repository in a group-wide operation. */
export interface GroupRepoResult {
  path: string
  ok: boolean
  /** What was done, or why the repository is blocked. */
  message: string
}

export interface CommitInfo {
  hash: string
  shortHash: string
  parents: string[]
  author: string
  authorEmail: string
  date: string // ISO 8601
  subject: string
  body: string
  refs: string[] // decorations, e.g. "HEAD -> main", "origin/main", "tag: v1.0"
}

export type FileStatus =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'untracked'
  | 'conflicted'
  | 'unknown'

export interface FileChange {
  path: string
  origPath?: string
  index: string // staged status code (X)
  workingTree: string // unstaged status code (Y)
  staged: boolean
  unstaged: boolean
  status: FileStatus
}

export interface StatusResult {
  branch: string | null
  upstream: string | null
  ahead: number
  behind: number
  staged: FileChange[]
  unstaged: FileChange[]
  /** Git's prepared message (MERGE_MSG) while a merge is in progress, comments stripped. */
  mergeMessage: string | null
}

/** Everything a full repository refresh shows (bar status and submodules, loaded separately). */
export interface RepoSnapshot {
  /** The ref `commits` was read for; '' means all branches. */
  historyBranch: string
  /** Null when unchanged from the caller's `knownLogKey`. */
  commits: CommitInfo[] | null
  /** Identifies `commits`; '' when it can't be reused. */
  logKey: string
  branches: BranchInfo[]
  stashes: StashInfo[]
  remotes: RemoteInfo[]
  tags: TagInfo[]
  /** First failure among the parts, which then fall back to empty. */
  error: string | null
}

export interface BranchInfo {
  name: string
  current: boolean
  upstream: string | null
  ahead: number
  behind: number
  isRemote: boolean
  /** Upstream is configured but no longer exists on the remote (git's `[gone]`)
   *  — typically a branch whose PR was merged and whose origin ref was deleted,
   *  so it is safe to delete locally. */
  gone: boolean
}

export interface StashInfo {
  index: number
  ref: string // e.g. stash@{0}
  /** Raw git subject, e.g. 'On main: my label'. Kept for tooltips. */
  message: string
  /** The part worth showing: the -m label, or the base commit's subject for an
   *  auto-named stash. Never empty — falls back to `message`. */
  name: string
  /** Branch the stash was made on, or '(no branch)' on a detached HEAD. */
  branch: string | null
}

export interface RemoteInfo {
  name: string
  fetchUrl: string
  pushUrl: string
}

export interface TagInfo {
  name: string
  hash: string // commit the tag refers to (dereferenced for annotated tags)
  annotated: boolean
  subject: string // tag message subject (annotated) or target commit subject
  date: string | null // ISO 8601
}

export type SubmoduleState = 'initialized' | 'uninitialized' | 'modified' | 'conflict'

export interface SubmoduleInfo {
  name: string
  path: string
  hash: string
  describe: string | null
  state: SubmoduleState
}

export type DiffLineType = 'context' | 'add' | 'del' | 'meta'

export interface DiffLine {
  type: DiffLineType
  text: string
  oldNumber: number | null
  newNumber: number | null
}

export interface DiffHunk {
  header: string
  lines: DiffLine[]
}

export interface FileDiff {
  path: string
  binary: boolean
  hunks: DiffHunk[]
}

export interface CommitDetail {
  commit: CommitInfo
  files: FileChange[]
}

export interface CompareDetail {
  base: string // older commit
  target: string // newer commit
  files: FileChange[]
}

export interface StashDetail {
  ref: string // e.g. stash@{0}
  files: FileChange[]
}

export interface PushOptions {
  remote?: string
  branch?: string
  setUpstream?: boolean
  force?: boolean
}

export interface PullOptions {
  rebase?: boolean
}

export interface FetchOptions {
  prune?: boolean
}

export type ResetMode = 'soft' | 'mixed' | 'hard'

export interface ApplyPatchOptions {
  cached?: boolean
  reverse?: boolean
}

export interface GitResult<T = void> {
  ok: boolean
  data?: T
  error?: string
}
