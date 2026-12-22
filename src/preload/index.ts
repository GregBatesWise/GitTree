import { contextBridge, ipcRenderer } from 'electron'
import { CH } from '../shared/channels'
import type {
  AddWorktreeOptions,
  ApplyPatchOptions,
  AppSettings,
  BranchInfo,
  CommitDetail,
  CommitInfo,
  CompareDetail,
  FetchOptions,
  FileDiff,
  GitResult,
  GroupCompleteOverride,
  GroupRepoResult,
  PullOptions,
  PushOptions,
  RemoteInfo,
  RepoBookmark,
  RepoGroup,
  ReviewDetail,
  RepoSnapshot,
  ResetMode,
  StashDetail,
  StashInfo,
  StatusResult,
  SubmoduleInfo,
  TagInfo,
  WorktreeInfo
} from '../shared/types'

const api = {
  setTaskbarActivity: (active: boolean): void => ipcRenderer.send(CH.taskbarActivity, active),
  listRepos: (): Promise<RepoBookmark[]> => ipcRenderer.invoke(CH.reposList),
  addRepo: (path: string): Promise<GitResult<RepoBookmark>> => ipcRenderer.invoke(CH.repoAdd, path),
  removeRepo: (id: string): Promise<void> => ipcRenderer.invoke(CH.repoRemove, id),
  reorderRepos: (ids: string[]): Promise<RepoBookmark[]> =>
    ipcRenderer.invoke(CH.reposReorder, ids),
  listGroups: (): Promise<RepoGroup[]> => ipcRenderer.invoke(CH.groupsList),
  createGroup: (name: string): Promise<RepoGroup> => ipcRenderer.invoke(CH.groupCreate, name),
  renameGroup: (id: string, name: string): Promise<void> =>
    ipcRenderer.invoke(CH.groupRename, id, name),
  deleteGroup: (id: string): Promise<void> => ipcRenderer.invoke(CH.groupDelete, id),
  setGroupMembership: (repoId: string, groupId: string, member: boolean): Promise<void> =>
    ipcRenderer.invoke(CH.groupSetMembership, repoId, groupId, member),
  setGroupFeatureId: (id: string, featureId: string): Promise<void> =>
    ipcRenderer.invoke(CH.groupSetFeatureId, id, featureId),
  setGroupWorktrees: (id: string, patch: Record<string, string | null>, base?: string): Promise<void> =>
    ipcRenderer.invoke(CH.groupSetWorktrees, id, patch, base),
  checkGroupBranch: (
    paths: string[],
    base: string,
    branch: string
  ): Promise<GitResult<GroupRepoResult[]>> =>
    ipcRenderer.invoke(CH.groupBranchCheck, paths, base, branch),
  createGroupBranch: (
    paths: string[],
    base: string,
    branch: string
  ): Promise<GitResult<GroupRepoResult[]>> =>
    ipcRenderer.invoke(CH.groupBranchRun, paths, base, branch),
  checkGroupCheckout: (
    paths: string[],
    branch: string
  ): Promise<GitResult<GroupRepoResult[]>> =>
    ipcRenderer.invoke(CH.groupCheckoutCheck, paths, branch),
  checkGroupClean: (paths: string[]): Promise<GitResult<GroupRepoResult[]>> =>
    ipcRenderer.invoke(CH.groupCleanCheck, paths),
  checkoutGroupBranch: (
    paths: string[],
    branch: string
  ): Promise<GitResult<GroupRepoResult[]>> =>
    ipcRenderer.invoke(CH.groupCheckoutRun, paths, branch),
  checkGroupComplete: (
    paths: string[],
    base: string,
    branch: string,
    overrides: Record<string, GroupCompleteOverride>
  ): Promise<GitResult<GroupRepoResult[]>> =>
    ipcRenderer.invoke(CH.groupCompleteCheck, paths, base, branch, overrides),
  completeGroup: (
    paths: string[],
    base: string,
    branch: string,
    overrides: Record<string, GroupCompleteOverride>
  ): Promise<GitResult<GroupRepoResult[]>> =>
    ipcRenderer.invoke(CH.groupCompleteRun, paths, base, branch, overrides),
  getSettings: (): Promise<AppSettings> => ipcRenderer.invoke(CH.settingsGet),
  setSettings: (patch: Partial<AppSettings>): Promise<AppSettings> =>
    ipcRenderer.invoke(CH.settingsSet, patch),
  loadRepoCache: (): Promise<unknown> => ipcRenderer.invoke(CH.repoCacheLoad),
  saveRepoCache: (data: unknown): Promise<void> => ipcRenderer.invoke(CH.repoCacheSave, data),
  openFolder: (): Promise<string | null> => ipcRenderer.invoke(CH.openFolder),
  revealInFileManager: (p: string): Promise<GitResult> =>
    ipcRenderer.invoke(CH.revealInFileManager, p),
  openInTerminal: (p: string): Promise<GitResult> => ipcRenderer.invoke(CH.openInTerminal, p),
  openFile: (p: string, file: string): Promise<GitResult> =>
    ipcRenderer.invoke(CH.openFile, p, file),
  copyFileContents: (p: string, file: string): Promise<GitResult> =>
    ipcRenderer.invoke(CH.copyFileContents, p, file),

  status: (p: string): Promise<GitResult<StatusResult>> => ipcRenderer.invoke(CH.status, p),
  snapshot: (
    p: string,
    ref: string | undefined,
    followHead: boolean,
    knownLogKey?: string
  ): Promise<GitResult<RepoSnapshot>> =>
    ipcRenderer.invoke(CH.snapshot, p, ref, followHead, knownLogKey),
  log: (p: string, limit?: number, ref?: string): Promise<GitResult<CommitInfo[]>> =>
    ipcRenderer.invoke(CH.log, p, limit, ref),
  searchLog: (p: string, query: string): Promise<GitResult<CommitInfo[]>> =>
    ipcRenderer.invoke(CH.searchLog, p, query),
  branches: (p: string): Promise<GitResult<BranchInfo[]>> => ipcRenderer.invoke(CH.branches, p),
  stashes: (p: string): Promise<GitResult<StashInfo[]>> => ipcRenderer.invoke(CH.stashes, p),
  remotes: (p: string): Promise<GitResult<RemoteInfo[]>> => ipcRenderer.invoke(CH.remotes, p),
  tags: (p: string): Promise<GitResult<TagInfo[]>> => ipcRenderer.invoke(CH.tags, p),
  submodules: (p: string): Promise<GitResult<SubmoduleInfo[]>> =>
    ipcRenderer.invoke(CH.submodules, p),
  worktrees: (p: string): Promise<GitResult<WorktreeInfo[]>> => ipcRenderer.invoke(CH.worktrees, p),
  addWorktree: (p: string, opts: AddWorktreeOptions): Promise<GitResult> =>
    ipcRenderer.invoke(CH.worktreeAdd, p, opts),
  removeWorktree: (p: string, target: string, force: boolean): Promise<GitResult> =>
    ipcRenderer.invoke(CH.worktreeRemove, p, target, force),
  pruneWorktrees: (p: string): Promise<GitResult> => ipcRenderer.invoke(CH.worktreePrune, p),
  lockWorktree: (p: string, target: string, lock: boolean, reason?: string): Promise<GitResult> =>
    ipcRenderer.invoke(CH.worktreeLock, p, target, lock, reason),

  diffWorking: (
    p: string,
    file: string,
    staged: boolean,
    untracked: boolean
  ): Promise<GitResult<FileDiff>> => ipcRenderer.invoke(CH.diffWorking, p, file, staged, untracked),
  commitFiles: (p: string, hash: string): Promise<GitResult<CommitDetail>> =>
    ipcRenderer.invoke(CH.commitFiles, p, hash),
  commitFileDiff: (p: string, hash: string, file: string): Promise<GitResult<FileDiff>> =>
    ipcRenderer.invoke(CH.commitFileDiff, p, hash, file),
  reviewFiles: (p: string, base: string): Promise<GitResult<ReviewDetail>> =>
    ipcRenderer.invoke(CH.reviewFiles, p, base),
  compareFiles: (p: string, base: string, target: string): Promise<GitResult<CompareDetail>> =>
    ipcRenderer.invoke(CH.compareFiles, p, base, target),
  compareFileDiff: (
    p: string,
    base: string,
    target: string,
    file: string,
    origPath?: string
  ): Promise<GitResult<FileDiff>> => ipcRenderer.invoke(CH.compareFileDiff, p, base, target, file, origPath),

  stashFiles: (p: string, ref: string): Promise<GitResult<StashDetail>> =>
    ipcRenderer.invoke(CH.stashFiles, p, ref),
  stashFileDiff: (p: string, ref: string, file: string): Promise<GitResult<FileDiff>> =>
    ipcRenderer.invoke(CH.stashFileDiff, p, ref, file),

  stage: (p: string, files: string[]): Promise<GitResult> => ipcRenderer.invoke(CH.stage, p, files),
  unstage: (p: string, files: string[]): Promise<GitResult> =>
    ipcRenderer.invoke(CH.unstage, p, files),
  stageAll: (p: string): Promise<GitResult> => ipcRenderer.invoke(CH.stageAll, p),
  unstageAll: (p: string): Promise<GitResult> => ipcRenderer.invoke(CH.unstageAll, p),
  discard: (p: string, files: string[]): Promise<GitResult> =>
    ipcRenderer.invoke(CH.discard, p, files),
  applyPatch: (p: string, patch: string, opts: ApplyPatchOptions): Promise<GitResult> =>
    ipcRenderer.invoke(CH.applyPatch, p, patch, opts),
  commit: (p: string, message: string, amend: boolean): Promise<GitResult> =>
    ipcRenderer.invoke(CH.commit, p, message, amend),
  checkout: (p: string, name: string): Promise<GitResult> => ipcRenderer.invoke(CH.checkout, p, name),
  createBranch: (
    p: string,
    name: string,
    checkoutNew: boolean,
    startPoint?: string
  ): Promise<GitResult> => ipcRenderer.invoke(CH.createBranch, p, name, checkoutNew, startPoint),
  merge: (p: string, name: string): Promise<GitResult> => ipcRenderer.invoke(CH.merge, p, name),
  deleteBranch: (p: string, name: string, force: boolean): Promise<GitResult> =>
    ipcRenderer.invoke(CH.deleteBranch, p, name, force),
  renameBranch: (p: string, oldName: string, newName: string): Promise<GitResult> =>
    ipcRenderer.invoke(CH.renameBranch, p, oldName, newName),
  push: (p: string, opts: PushOptions): Promise<GitResult> => ipcRenderer.invoke(CH.push, p, opts),
  pull: (p: string, opts: PullOptions): Promise<GitResult> => ipcRenderer.invoke(CH.pull, p, opts),
  fetch: (p: string, opts: FetchOptions): Promise<GitResult> =>
    ipcRenderer.invoke(CH.fetch, p, opts),
  stashSave: (p: string, message: string, includeUntracked: boolean): Promise<GitResult> =>
    ipcRenderer.invoke(CH.stashSave, p, message, includeUntracked),
  stashApply: (p: string, ref: string, pop: boolean): Promise<GitResult> =>
    ipcRenderer.invoke(CH.stashApply, p, ref, pop),
  stashDrop: (p: string, ref: string): Promise<GitResult> =>
    ipcRenderer.invoke(CH.stashDrop, p, ref),
  addRemote: (p: string, name: string, url: string): Promise<GitResult> =>
    ipcRenderer.invoke(CH.addRemote, p, name, url),
  removeRemote: (p: string, name: string): Promise<GitResult> =>
    ipcRenderer.invoke(CH.removeRemote, p, name),
  createTag: (
    p: string,
    name: string,
    ref: string | undefined,
    message: string | undefined
  ): Promise<GitResult> => ipcRenderer.invoke(CH.createTag, p, name, ref, message),
  deleteTag: (p: string, name: string): Promise<GitResult> =>
    ipcRenderer.invoke(CH.deleteTag, p, name),
  pushTag: (p: string, remote: string, name: string): Promise<GitResult> =>
    ipcRenderer.invoke(CH.pushTag, p, remote, name),
  remoteTags: (p: string, remote: string): Promise<GitResult<string[]>> =>
    ipcRenderer.invoke(CH.remoteTags, p, remote),
  submoduleUpdate: (p: string, init: boolean, paths?: string[]): Promise<GitResult> =>
    ipcRenderer.invoke(CH.submoduleUpdate, p, init, paths),
  rebase: (p: string, onto: string): Promise<GitResult> => ipcRenderer.invoke(CH.rebase, p, onto),
  revertCommit: (p: string, hash: string): Promise<GitResult> =>
    ipcRenderer.invoke(CH.revertCommit, p, hash),
  resetTo: (p: string, hash: string, mode: ResetMode): Promise<GitResult> =>
    ipcRenderer.invoke(CH.resetTo, p, hash, mode),
  cherryPick: (p: string, hash: string, mainline?: number): Promise<GitResult> =>
    ipcRenderer.invoke(CH.cherryPick, p, hash, mainline),
  restoreFileFromCommit: (p: string, hash: string, file: string): Promise<GitResult> =>
    ipcRenderer.invoke(CH.restoreFileFromCommit, p, hash, file),
  externalDiffCommit: (p: string, hash: string, file: string): Promise<GitResult> =>
    ipcRenderer.invoke(CH.externalDiffCommit, p, hash, file),
  mergeTool: (p: string, file: string): Promise<GitResult> =>
    ipcRenderer.invoke(CH.mergeTool, p, file),
  resolveConflict: (p: string, file: string, side: 'ours' | 'theirs'): Promise<GitResult> =>
    ipcRenderer.invoke(CH.resolveConflict, p, file, side),
  copyText: (text: string): Promise<void> => ipcRenderer.invoke(CH.copyText, text),
  refocus: (): Promise<void> => ipcRenderer.invoke(CH.appRefocus),
  onRefresh: (cb: () => void): (() => void) => {
    const listener = (): void => cb()
    ipcRenderer.on(CH.appRefresh, listener)
    return () => ipcRenderer.removeListener(CH.appRefresh, listener)
  }
}

contextBridge.exposeInMainWorld('api', api)

export type GitDesktopApi = typeof api
