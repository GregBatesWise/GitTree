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
  /** Issue/feature id appended to every commit made in this group, e.g. "190190" -> "#190190". */
  featureId?: string
  /** The group's own working tree for each member, by repository id. Opened
   *  instead of the bookmarked folder while the group is selected. */
  worktrees?: Record<string, string>
  reviewBase?: string
}

export interface AppSettings {
  lastRepoPath?: string
  lastGroupId?: string
  /**
   * When true (the default) the active group's feature id is appended to every
   * commit message. The commit box shows an opt-out checkbox bound to this.
   */
  appendFeatureId?: boolean
  /** Keyboard shortcuts changed from their defaults, by action id; '' = unassigned. */
  shortcuts?: Record<string, string>
}

/** Outcome of one repository in a group-wide operation. */
export interface GroupRepoResult {
  path: string
  /** Existing worktree to use instead of checking out in the bookmarked folder. */
  worktreePath?: string
  ok: boolean
  /** What was done, or why the repository is blocked. */
  message: string
  /** A one-click resolution for this blocker (Complete group only). */
  fix?: GroupCompleteFix
}

/** Per-repository overrides that resolve a Complete group blocker. */
export type GroupCompleteFix = 'forceDelete' | 'discardChanges'

export interface GroupCompleteOverride {
  /** Delete the feature branch with -D even though it doesn't look merged. */
  forceDelete?: boolean
  /** Throw away uncommitted changes only in the feature worktrees being removed. */
  discardChanges?: boolean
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
  /** Working tree that has this branch checked out (this one when `current`),
   *  or null. A branch checked out in another worktree can't be checked out
   *  or deleted here. */
  worktreePath: string | null
}

export interface WorktreeInfo {
  /** Absolute path, as git reports it (forward slashes on Windows). */
  path: string
  /** Checked-out commit; null on an unborn branch or a bare entry. */
  head: string | null
  /** Short branch name; null when detached or bare. */
  branch: string | null
  detached: boolean
  bare: boolean
  /** The repository's original working tree, which can't be removed. */
  main: boolean
  /** The working tree the request was made from. */
  current: boolean
  locked: boolean
  lockReason: string | null
  /** Git thinks its folder is gone; `git worktree prune` would drop it. */
  prunable: boolean
  /** Uncommitted changes (incl. untracked files); null when unknown. */
  changes: number | null
}

export interface AddWorktreeOptions {
  /** Absolute folder to create; it must not exist or must be empty. */
  path: string
  /** Commit-ish to check out (an existing branch name when `newBranch` is unset). */
  ref: string
  /** Create this branch at `ref` and check it out. */
  newBranch?: string
  /** Check `ref` out on a detached HEAD instead of a branch. */
  detach?: boolean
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

export interface ReviewDetail extends CompareDetail {
  baseRef: string
  branch: string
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
