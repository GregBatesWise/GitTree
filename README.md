# GitTree

A SourceTree-like Git desktop client built with **Electron + React + TypeScript**.
It drives your installed `git` CLI, so it behaves exactly like the command line —
no embedded Git reimplementation.

## Features (MVP)

- **Repository bookmarks** — add local repos; switch between them from the toolbar.
- **History graph** — multi-lane railroad commit graph across all branches, with
  branch/tag/HEAD badges, author, relative date and short hash. Click or Tab into a
  commit or comparison's changed-file list, then use Up/Down (or your configured
  previous/next file shortcuts) to browse its diffs.
- **Working copy** — staged / unstaged lists, stage / unstage / discard per file
  or all at once, and a commit box (with amend).
- **Diffs** — file & hunk diff viewer with old/new line numbers for working-copy
  changes and for files inside any commit. Right-click a file row or the diff
  header and choose *Copy File Name* to copy just the name, without its folder.
- **Branches** — create, check out, merge and delete.
- **Open Branch in Worktree** — right-click a branch in the sidebar to open its
  existing worktree or confirm a folder for a new one. Remote branches can use
  a tracking branch or start a new local branch.
- **Group worktrees** — *Start branch* gives a group its own worktree in each repository
  (`<repos folder>\.worktrees\<branch>\<repo>`), branched from the freshly fetched base.
  The folders are saved with the group, so selecting it opens them; the bookmarked
  folders are never touched. Repositories that already have the branch (e.g. added to
  the group later) reuse its worktree, or get one, so only the missing ones are created.
- **Delete a worktree** — click *Delete* beside a linked worktree in the sidebar,
  including the active one. Confirm the folder before deleting it. The main worktree
  is protected and the local branch is kept unless you choose to delete it too.
- **Group checkout** — if a branch is already checked out in another worktree,
  the group remembers that folder instead of moving or discarding changes.
  Opening a worktree manually also updates the group's choice for that repository,
  even after a restart. Open the bookmarked folder to reset the choice.
- **Review group** — select a group and use *Previous* and *Next* to walk through
  committed file changes across its checkouts. Each comparison starts at the
  merge base with the selected base branch and ends at that worktree's HEAD.
  Right-click a file row or diff header to *Open File* in the editor, *Copy File Contents*
  to copy the full text, or *Copy File Name*. Open and copy use the file on
  disk in that repository's worktree, not the committed snapshot.
  *Start branch* remembers the base; for older groups, change `vnext` as needed
  and click *Compare*. Review uses the last fetched remote ref (preferring
  `origin`) or the local base without fetching or switching branches.
- **Complete group** — removes the feature's linked worktrees and local branch
  without fetching or pulling. Only a bookmarked folder still on the feature
  needs to switch to a local base. Other checkouts and their changes stay intact.
  Use *Delete anyway* if the merge can't be verified locally, or *Discard changes*
  to remove a dirty feature worktree. Group deletion is optional.
- **Windows taskbar** — the app icon shows indeterminate progress while the status
  bar reports an operation or loading, and clears when ready.
- **Sync** — push (auto `-u` for new branches), pull, fetch `--all --prune`,
  with ahead/behind indicators.
- **Stashes** — create (optionally including untracked), apply, pop, drop.
- **Remotes** — view, add and remove; check out remote-tracking branches.

## Requirements

- [Node.js](https://nodejs.org/) 18+
- [Git](https://git-scm.com/) on your `PATH`

## Getting started

```powershell
npm install
npm run dev      # launch the app with hot reload
```

## Build & package

```powershell
npm run package:win
```

That's it. Each run automatically:

1. Bumps the **minor** version in `package.json` (e.g. `0.2.0 → 0.3.0`) — the new version is embedded as the executable's file/product version metadata.
2. Builds the production bundle.
3. Packages two Windows executables into `./dist/`:

| File | Description |
|---|---|
| `GitTree-setup.exe` | NSIS installer — lets the user choose the install directory; creates Start Menu and Desktop shortcuts. |
| `GitTree.exe` | Self-contained portable executable — no installation required; just run it. |

4. Installs `GitTree.exe` to `%LOCALAPPDATA%\Programs\GitTree` and creates (or refreshes) a **GitTree** shortcut on your Desktop pointing to it. Any old `GitTree.exe` left directly on the Desktop by previous builds is removed.

> **First-time setup:** run `npm run build:icon` once to generate `build/icon.ico` from `build/icon.svg` before your first build. You only need to repeat this if you change the icon.

## Architecture

```
src/
  shared/      Types and IPC channel names shared by every process
  main/        Electron main process
    git/       runGit (execFile, no shell), output parsers, high-level ops
    store.ts   Repo bookmarks persisted to userData/repos.json
    ipc.ts     ipcMain handlers -> GitResult
    index.ts   Window + CSP + bootstrap
  preload/     contextBridge: a typed, sandboxed window.api
  renderer/    React UI
    src/
      lib/graph.ts   Lane-assignment algorithm for the commit graph
      store.ts       Zustand store (all UI state + actions)
      components/     Toolbar, Sidebar, HistoryView, WorkingCopy, DiffViewer
```

### Security

- `contextIsolation: true`, `nodeIntegration: false`; the renderer reaches Git
  only through the narrow preload bridge.
- Git is invoked with `execFile('git', argsArray)` — arguments are never passed
  through a shell, preventing command injection from paths or user input.
- Production builds apply a strict `Content-Security-Policy`.

## Notes / limitations

- The graph and history load the most recent 500 commits across all refs.
- Merge-commit diffs follow the first parent.
- Interactive rebase, submodules, Git-flow and hosting integrations are not part
  of this MVP.
