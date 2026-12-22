import { ipcMain, dialog, shell, clipboard, BrowserWindow } from 'electron'
import { spawn } from 'node:child_process'
import { readFile, realpath } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import { CH } from '../shared/channels'
import type {
  AddWorktreeOptions,
  ApplyPatchOptions,
  AppSettings,
  FetchOptions,
  GitResult,
  GroupCompleteOverride,
  PullOptions,
  PushOptions,
  ResetMode
} from '../shared/types'
import * as repo from './git/repo'
import { runGit } from './git/run'
import * as store from './store'
import { trace, TRACE } from './trace'

/** Logs how long every IPC call takes end to end (GITTREE_TRACE=1 only). */
function traceIpcHandlers(): void {
  const handle = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, listener) =>
    handle(channel, async (e, ...args) => {
      const start = performance.now()
      try {
        return await listener(e, ...args)
      } finally {
        const ms = (performance.now() - start).toFixed(0).padStart(5)
        trace(`[ipc ${ms}ms] ${channel} ${String(args[0] ?? '')}`)
      }
    })
}

async function wrap<T>(fn: () => Promise<T>): Promise<GitResult<T>> {
  try {
    return { ok: true, data: await fn() }
  } catch (e) {
    return { ok: false, error: String((e as Error)?.message || e) }
  }
}

/** Opens a system terminal at the given directory, trying platform options in order. */
function openTerminal(cwd: string): Promise<void> {
  const candidates =
    process.platform === 'win32'
      ? [
          { cmd: 'wt.exe', args: ['new-tab', '--startingDirectory', cwd] },
          { cmd: 'cmd.exe', args: ['/c', 'start', '', '/D', cwd, 'cmd.exe'] }
        ]
      : process.platform === 'darwin'
        ? [{ cmd: 'open', args: ['-a', 'Terminal', cwd] }]
        : [
            { cmd: 'x-terminal-emulator', args: ['--working-directory', cwd] },
            { cmd: 'gnome-terminal', args: [`--working-directory=${cwd}`] },
            { cmd: 'konsole', args: ['--workdir', cwd] },
            { cmd: 'xterm', args: [] }
          ]

  return new Promise((resolve, reject) => {
    const tryAt = (i: number): void => {
      if (i >= candidates.length) {
        reject(new Error('No terminal emulator was found'))
        return
      }
      trace(`[terminal] ${candidates[i].cmd} ${candidates[i].args.join(' ')}`)
      const child = spawn(candidates[i].cmd, candidates[i].args, {
        cwd,
        detached: true,
        stdio: 'ignore',
        // Git Bash login shells cd to $HOME unless told to stay where they start.
        env: { ...process.env, CHERE_INVOKING: '1' }
      })
      child.once('error', () => tryAt(i + 1))
      child.once('spawn', () => {
        child.unref()
        resolve()
      })
    }
    tryAt(0)
  })
}

/** Spawns a detached child, resolving once it is running rather than when it exits. */
function spawnDetached(cmd: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, detached: true, stdio: 'ignore' })
    child.once('error', (e) => reject(e))
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

/** Preferred editor for "Open", falling back to the OS default when absent. */
const NOTEPADPP_PATHS = [
  'C:\\Program Files\\Notepad++\\notepad++.exe',
  'C:\\Program Files (x86)\\Notepad++\\notepad++.exe'
]

function workingFilePath(cwd: string, file: string): string {
  const full = resolve(cwd, file)
  // The path comes from the renderer, so never let it escape the repository.
  const rel = relative(cwd, full)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`Refusing to access a path outside the repository: ${file}`)
  }
  if (!existsSync(full)) {
    throw new Error(`"${file}" does not exist in the working copy.`)
  }
  return full
}

async function copyFileContents(cwd: string, file: string): Promise<void> {
  const full = await realpath(workingFilePath(cwd, file))
  // Check the resolved target too, in case the checkout contains a symlink.
  const bytes = await readFile(workingFilePath(await realpath(cwd), full))
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8'
  const text = new TextDecoder(encoding, { fatal: true }).decode(bytes)
  if (text.includes('\0')) throw new Error(`Cannot copy binary file "${file}" as text.`)
  clipboard.writeText(text)
}

/** Opens a repository file in Notepad++, or the OS default handler if it is not installed. */
async function openFileInEditor(cwd: string, file: string): Promise<void> {
  const full = workingFilePath(cwd, file)
  if (process.platform === 'win32') {
    const exe = NOTEPADPP_PATHS.find((p) => existsSync(p))
    if (exe) {
      await spawnDetached(exe, [full], cwd)
      return
    }
  }
  const err = await shell.openPath(full)
  if (err) throw new Error(err)
}

/** Launches the user's configured Git difftool for a file at a commit vs. its parent. */
async function externalDiff(cwd: string, hash: string, file: string): Promise<void> {
  const tool = await runGit(cwd, ['config', '--get', 'diff.tool'])
  const guitool = await runGit(cwd, ['config', '--get', 'diff.guitool'])
  const hasGui = !!guitool.stdout.trim()
  if (!tool.stdout.trim() && !hasGui) {
    throw new Error('No external diff tool is configured. Set "diff.tool" in your Git config.')
  }
  const args = ['difftool', '-y']
  if (hasGui) args.push('-g')
  args.push(`${hash}^!`, '--', file)
  await spawnDetached('git', args, cwd)
}

/**
 * Opens a conflicted file in VS Code's three-way merge editor.
 *
 * The tool is configured with `-c` rather than expecting `mergetool.vscode.*`
 * in the user's Git config, so this works on a fresh machine. VS Code ships a
 * POSIX `code` script alongside `code.cmd`, which is what git's sh-based
 * mergetool invocation needs. `trustExitCode` lets git mark the file resolved
 * when the editor is closed with a zero exit code.
 *
 * The child is not awaited — `code --wait` only returns once the user closes
 * the merge editor, which can be minutes. The resolved file shows up on the
 * next refresh (Ctrl+R or the toolbar button).
 */
async function openMergeTool(cwd: string, file: string): Promise<void> {
  // git mergetool says "no files need merging" and exits 0 for anything else,
  // which would look like a silent no-op. Fail with something readable instead.
  // quotePath=false keeps non-ASCII paths comparable to what the renderer sent.
  const conflicted = await runGit(cwd, [
    '-c',
    'core.quotePath=false',
    'diff',
    '--name-only',
    '--diff-filter=U'
  ])
  const files = conflicted.stdout.split('\n').map((l) => l.trim())
  if (!files.includes(file)) {
    throw new Error(`"${file}" has no merge conflicts to resolve.`)
  }
  await spawnDetached(
    'git',
    [
      '-c',
      'mergetool.vscode.cmd=code --wait --merge "$REMOTE" "$LOCAL" "$BASE" "$MERGED"',
      '-c',
      'mergetool.vscode.trustExitCode=true',
      'mergetool',
      '--no-prompt',
      '--tool=vscode',
      '--',
      file
    ],
    cwd
  )
}

export function registerIpc(): void {
  if (process.platform === 'win32') {
    ipcMain.on(CH.taskbarActivity, (event, active: boolean) => {
      BrowserWindow.fromWebContents(event.sender)?.setProgressBar(active ? 2 : -1)
    })
  }
  if (TRACE) traceIpcHandlers()
  ipcMain.handle(CH.reposList, () => store.listRepos())

  ipcMain.handle(CH.repoAdd, (_e, path: string) =>
    wrap(async () => {
      if (!(await repo.isGitRepo(path))) {
        throw new Error(`Not a Git repository: ${path}`)
      }
      const name = await repo.repoName(path)
      return store.addRepo(path, name)
    })
  )

  ipcMain.handle(CH.repoRemove, (_e, id: string) => store.removeRepo(id))
  ipcMain.handle(CH.reposReorder, (_e, ids: string[]) => store.reorderRepos(ids))

  ipcMain.handle(CH.groupsList, () => store.listGroups())
  ipcMain.handle(CH.groupCreate, (_e, name: string) => store.createGroup(name))
  ipcMain.handle(CH.groupRename, (_e, id: string, name: string) => store.renameGroup(id, name))
  ipcMain.handle(CH.groupDelete, (_e, id: string) => store.deleteGroup(id))
  ipcMain.handle(CH.groupSetMembership, (_e, repoId: string, groupId: string, member: boolean) =>
    store.setRepoGroupMembership(repoId, groupId, member)
  )
  ipcMain.handle(CH.groupSetFeatureId, (_e, id: string, featureId: string) =>
    store.setGroupFeatureId(id, featureId)
  )
  ipcMain.handle(CH.groupSetWorktrees, (_e, id: string, patch: Record<string, string | null>, base?: string) =>
    store.setGroupWorktrees(id, patch, base)
  )
  ipcMain.handle(CH.groupBranchCheck, (_e, paths: string[], base: string, branch: string) =>
    wrap(() => repo.checkGroupBranch(paths, base, branch))
  )
  ipcMain.handle(CH.groupBranchRun, (_e, paths: string[], base: string, branch: string) =>
    wrap(() => repo.createGroupBranch(paths, base, branch))
  )
  ipcMain.handle(CH.groupCleanCheck, (_e, paths: string[]) =>
    wrap(() => repo.checkGroupClean(paths))
  )
  ipcMain.handle(CH.groupCheckoutCheck, (_e, paths: string[], branch: string) =>
    wrap(() => repo.checkGroupCheckout(paths, branch))
  )
  ipcMain.handle(CH.groupCheckoutRun, (_e, paths: string[], branch: string) =>
    wrap(() => repo.checkoutGroupBranch(paths, branch))
  )
  ipcMain.handle(
    CH.groupCompleteCheck,
    (_e, paths: string[], base: string, branch: string, overrides: Record<string, GroupCompleteOverride>) =>
      wrap(() => repo.checkGroupComplete(paths, base, branch, overrides ?? {}))
  )
  ipcMain.handle(
    CH.groupCompleteRun,
    (_e, paths: string[], base: string, branch: string, overrides: Record<string, GroupCompleteOverride>) =>
      wrap(() => repo.completeGroup(paths, base, branch, overrides ?? {}))
  )

  ipcMain.handle(CH.settingsGet, () => store.getSettings())
  ipcMain.handle(CH.settingsSet, (_e, patch: Partial<AppSettings>) => store.setSettings(patch))
  ipcMain.handle(CH.repoCacheLoad, () => store.loadRepoCache())
  ipcMain.handle(CH.repoCacheSave, (_e, data: unknown) => store.saveRepoCache(data))

  ipcMain.handle(CH.openFolder, async () => {
    const win = BrowserWindow.getFocusedWindow()
    const result = win
      ? await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
      : await dialog.showOpenDialog({ properties: ['openDirectory'] })
    return result.canceled ? null : result.filePaths[0]
  })

  ipcMain.handle(CH.revealInFileManager, (_e, p: string) =>
    wrap(async () => {
      const err = await shell.openPath(p)
      if (err) throw new Error(err)
    })
  )
  ipcMain.handle(CH.openInTerminal, (_e, p: string) => wrap(() => openTerminal(p)))
  ipcMain.handle(CH.openFile, (_e, p: string, file: string) =>
    wrap(() => openFileInEditor(p, file))
  )
  ipcMain.handle(CH.copyFileContents, (_e, p: string, file: string) =>
    wrap(() => copyFileContents(p, file))
  )

  ipcMain.handle(CH.status, (_e, p: string) => wrap(() => repo.status(p)))
  ipcMain.handle(
    CH.snapshot,
    (_e, p: string, ref: string | undefined, followHead: boolean, knownLogKey?: string) =>
      wrap(() => repo.snapshot(p, ref, followHead, knownLogKey))
  )
  ipcMain.handle(CH.log, (_e, p: string, limit?: number, ref?: string) =>
    wrap(() => repo.log(p, limit, ref))
  )
  ipcMain.handle(CH.searchLog, (_e, p: string, query: string) =>
    wrap(() => repo.searchLog(p, query))
  )
  ipcMain.handle(CH.branches, (_e, p: string) => wrap(() => repo.branches(p)))
  ipcMain.handle(CH.stashes, (_e, p: string) => wrap(() => repo.stashes(p)))
  ipcMain.handle(CH.remotes, (_e, p: string) => wrap(() => repo.remotes(p)))
  ipcMain.handle(CH.tags, (_e, p: string) => wrap(() => repo.tags(p)))
  ipcMain.handle(CH.submodules, (_e, p: string) => wrap(() => repo.submodules(p)))
  ipcMain.handle(CH.worktrees, (_e, p: string) => wrap(() => repo.worktrees(p)))
  ipcMain.handle(CH.worktreeAdd, (_e, p: string, opts: AddWorktreeOptions) =>
    wrap(() => repo.addWorktree(p, opts))
  )
  ipcMain.handle(CH.worktreeRemove, (_e, p: string, target: string, force: boolean) =>
    wrap(() => repo.removeWorktree(p, target, force))
  )
  ipcMain.handle(CH.worktreePrune, (_e, p: string) => wrap(() => repo.pruneWorktrees(p)))
  ipcMain.handle(
    CH.worktreeLock,
    (_e, p: string, target: string, lock: boolean, reason?: string) =>
      wrap(() => repo.lockWorktree(p, target, lock, reason))
  )

  ipcMain.handle(
    CH.diffWorking,
    (_e, p: string, file: string, staged: boolean, untracked: boolean) =>
      wrap(() => repo.diffWorkingFile(p, file, staged, untracked))
  )
  ipcMain.handle(CH.commitFiles, (_e, p: string, hash: string) =>
    wrap(() => repo.commitDetail(p, hash))
  )
  ipcMain.handle(CH.commitFileDiff, (_e, p: string, hash: string, file: string) =>
    wrap(() => repo.commitFileDiff(p, hash, file))
  )
  ipcMain.handle(CH.reviewFiles, (_e, p: string, base: string) =>
    wrap(() => repo.reviewDetail(p, base))
  )
  ipcMain.handle(CH.compareFiles, (_e, p: string, base: string, target: string) =>
    wrap(() => repo.compareDetail(p, base, target))
  )
  ipcMain.handle(
    CH.compareFileDiff,
    (_e, p: string, base: string, target: string, file: string, origPath?: string) =>
      wrap(() => repo.compareFileDiff(p, base, target, file, origPath))
  )

  ipcMain.handle(CH.stashFiles, (_e, p: string, ref: string) =>
    wrap(() => repo.stashFiles(p, ref))
  )
  ipcMain.handle(CH.stashFileDiff, (_e, p: string, ref: string, file: string) =>
    wrap(() => repo.stashFileDiff(p, ref, file))
  )

  ipcMain.handle(CH.stage, (_e, p: string, files: string[]) => wrap(() => repo.stage(p, files)))
  ipcMain.handle(CH.unstage, (_e, p: string, files: string[]) =>
    wrap(() => repo.unstage(p, files))
  )
  ipcMain.handle(CH.stageAll, (_e, p: string) => wrap(() => repo.stageAll(p)))
  ipcMain.handle(CH.unstageAll, (_e, p: string) => wrap(() => repo.unstageAll(p)))
  ipcMain.handle(CH.discard, (_e, p: string, files: string[]) =>
    wrap(() => repo.discard(p, files))
  )
  ipcMain.handle(CH.applyPatch, (_e, p: string, patch: string, opts: ApplyPatchOptions) =>
    wrap(() => repo.applyPatch(p, patch, opts))
  )
  ipcMain.handle(CH.commit, (_e, p: string, message: string, amend: boolean) =>
    wrap(() => repo.commit(p, message, amend))
  )
  ipcMain.handle(CH.checkout, (_e, p: string, name: string) => wrap(() => repo.checkout(p, name)))
  ipcMain.handle(
    CH.createBranch,
    (_e, p: string, name: string, checkoutNew: boolean, startPoint?: string) =>
      wrap(() => repo.createBranch(p, name, checkoutNew, startPoint))
  )
  ipcMain.handle(CH.merge, (_e, p: string, name: string) => wrap(() => repo.merge(p, name)))
  ipcMain.handle(CH.deleteBranch, (_e, p: string, name: string, force: boolean) =>
    wrap(() => repo.deleteBranch(p, name, force))
  )
  ipcMain.handle(CH.renameBranch, (_e, p: string, oldName: string, newName: string) =>
    wrap(() => repo.renameBranch(p, oldName, newName))
  )
  ipcMain.handle(CH.push, (_e, p: string, opts: PushOptions) => wrap(() => repo.push(p, opts)))
  ipcMain.handle(CH.pull, (_e, p: string, opts: PullOptions) => wrap(() => repo.pull(p, opts)))
  ipcMain.handle(CH.fetch, (_e, p: string, opts: FetchOptions) => wrap(() => repo.fetch(p, opts)))
  ipcMain.handle(
    CH.stashSave,
    (_e, p: string, message: string, includeUntracked: boolean) =>
      wrap(() => repo.stashSave(p, message, includeUntracked))
  )
  ipcMain.handle(CH.stashApply, (_e, p: string, ref: string, pop: boolean) =>
    wrap(() => repo.stashApply(p, ref, pop))
  )
  ipcMain.handle(CH.stashDrop, (_e, p: string, ref: string) => wrap(() => repo.stashDrop(p, ref)))
  ipcMain.handle(CH.addRemote, (_e, p: string, name: string, url: string) =>
    wrap(() => repo.addRemote(p, name, url))
  )
  ipcMain.handle(CH.removeRemote, (_e, p: string, name: string) =>
    wrap(() => repo.removeRemote(p, name))
  )
  ipcMain.handle(
    CH.createTag,
    (_e, p: string, name: string, ref: string | undefined, message: string | undefined) =>
      wrap(() => repo.createTag(p, name, ref, message))
  )
  ipcMain.handle(CH.deleteTag, (_e, p: string, name: string) =>
    wrap(() => repo.deleteTag(p, name))
  )
  ipcMain.handle(CH.pushTag, (_e, p: string, remote: string, name: string) =>
    wrap(() => repo.pushTag(p, remote, name))
  )
  ipcMain.handle(CH.remoteTags, (_e, p: string, remote: string) =>
    wrap(() => repo.remoteTags(p, remote))
  )
  ipcMain.handle(CH.submoduleUpdate, (_e, p: string, init: boolean, paths?: string[]) =>
    wrap(() => repo.submoduleUpdate(p, init, paths))
  )
  ipcMain.handle(CH.rebase, (_e, p: string, onto: string) => wrap(() => repo.rebase(p, onto)))
  ipcMain.handle(CH.revertCommit, (_e, p: string, hash: string) =>
    wrap(() => repo.revertCommit(p, hash))
  )
  ipcMain.handle(CH.resetTo, (_e, p: string, hash: string, mode: ResetMode) =>
    wrap(() => repo.resetTo(p, hash, mode))
  )
  ipcMain.handle(CH.cherryPick, (_e, p: string, hash: string, mainline?: number) =>
    wrap(() => repo.cherryPick(p, hash, mainline))
  )
  ipcMain.handle(CH.restoreFileFromCommit, (_e, p: string, hash: string, file: string) =>
    wrap(() => repo.restoreFileFromCommit(p, hash, file))
  )
  ipcMain.handle(CH.externalDiffCommit, (_e, p: string, hash: string, file: string) =>
    wrap(() => externalDiff(p, hash, file))
  )
  ipcMain.handle(CH.mergeTool, (_e, p: string, file: string) => wrap(() => openMergeTool(p, file)))
  ipcMain.handle(CH.resolveConflict, (_e, p: string, file: string, side: 'ours' | 'theirs') =>
    wrap(() => {
      if (side !== 'ours' && side !== 'theirs') throw new Error(`Unknown side: ${side}`)
      return repo.resolveConflict(p, file, side)
    })
  )
  ipcMain.handle(CH.copyText, (_e, text: string) => {
    clipboard.writeText(text)
  })
  // Windows leaves the page without keyboard input after a native confirm()/alert()
  // (paste still works, typing doesn't) until the window is re-focused.
  ipcMain.handle(CH.appRefocus, (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (win && !win.isDestroyed()) {
      win.blur()
      win.focus()
    }
    e.sender.focus()
  })
}
