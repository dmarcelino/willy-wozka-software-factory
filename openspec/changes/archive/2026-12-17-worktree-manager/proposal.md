# Proposal

## Why

Every ticket needs its own copy of the code: cut from the latest base branch, kept between runs, brought up to date before the pull request, and gone at the end. The agent writes in that folder, so nothing in it may decide what git does on the developer's machine. The repo guard, the sandbox driver and the host steps all build on this.

This is piece 6 of `docs/factory/build-plan.md`.

## What Changes

- **One way to call git.** All git calls of the factory go through one place. It names the git folder itself, ignores the settings of the user and the machine, and runs no hooks, monitors or other helpers.
- **The factory's own clone of each repo**, in the factory's folder. The developer's own checkouts are not used or touched.
- **One worktree per ticket**, in a folder that follows from the ticket. It starts from the latest commit of the base branch: the repo's default branch, unless the caller names another.
- **A branch that says what it is about:** `wozka/<key>-<title>`, for example `wozka/12-worktree-manager`.
- **Git LFS.** In a repo that uses it, the worktree holds the real files, because builds and tests can need them. The factory uses the developer's own `git-lfs`, and decides itself where the files come from.
- **A worktree on a branch that exists already**, for an existing pull request or a spec the developer wrote.
- **Bringing it up to date** with the base branch, by a merge. On a conflict nothing changes and the caller gets the list of files.
- **Removing it at the end**, with its local branch.
- **Interrupted steps are finished or undone** the next time, without losing work.
- **Remembered in the state store:** the repo, branch, base branch and folder of each ticket's worktree.
- **Archon's own git calls** get the same settings, as far as settings can do that.

There is no command and no visible change for users. Later pieces call this.

Decided by the maintainer on 16 December 2026:

| Question | Decision |
|---|---|
| Merge or rebase when updating a worktree (requirements section 13, point 3) | Merge. A force push is never needed |
| A conflict during that update | Change nothing and report the files |
| The name of a ticket's branch | The key and then the title: `wozka/12-worktree-manager` |
| Git LFS | Supported, and used without asking wherever a repo uses it. This replaces "Git LFS needs an explicit allow" in requirements section 10 |
| Where `git-lfs` comes from | The developer's own installation, as with sbx. Only repos that use LFS need it |

Still open, and not decided by this change: who resolves a conflict, and what happens when the base branch moves after the pull request is open (both point 3), and who the author of the factory's commits is (point 4). The caller names the author of a merge commit.

Out of scope:

| What | Piece |
|---|---|
| Hiding the worktree's `.git` file inside the sandbox, and the order of sandbox and worktree at the start and the end | 7 |
| A view of the base branch for triage | 7 and 14 |
| Reading `.archon/` on the base branch and in the worktree | 8 |
| Commit and push, deleting branches on GitHub, uploading LFS files with a push, links that leave the worktree, and the GitHub token. Until then only repos that can be read without signing in can be cloned | 9 and 16 |
| Where the base branch and the other settings of a project are configured | The piece that brings the machine configuration |
| Pull requests from a fork | 18 |
| Superprojects. Submodules are not fetched, so their folders are empty | 22 |
| LFS files on another server than GitHub | None yet |

### Requirements and findings covered

| Source | What this change implements |
|---|---|
| Requirements, section 7, "Worktree" | All of it, except re-running the tests after an update, which is for the workflows. In-place runs were tried on the pinned Archon and work: see `design.md` |
| Requirements, section 8, "its own clone of each repo" | All of it |
| Requirements, section 10, "Host commands never trust the worktree" | Only: git data outside the worktree, one entry point for git with a fixed configuration and Git LFS as its one helper, and the same configuration for Archon. Its other parts belong to pieces 7 to 9 and 22 |
| Configuration, section 4 | All of it, except submodules and where the setting is kept |
| Red team finding 2 | The part on git settings, hooks and helpers, for the factory's own calls |
| Red team finding 15 | Only: the docs say how to open a worktree safely |
| Build decision 5 | All of it, except the repo guard |
| Build plan, piece 6 | All of it, for single repos |

## Capabilities

### New Capabilities

- `host-git`: how the factory runs git on the developer's machine, and why nothing an agent writes can influence it.
- `ticket-worktree`: the factory's clones and the worktree of each ticket, from creation through updates to removal.

### Modified Capabilities

- `engine-environment`: the git that Archon starts does not follow the user's or the machine's settings and runs no hooks.
- `factory-update`: the smoke test checks that git, and `git-lfs` when it is there, do not follow what an agent planted.

## Impact

- **Code.** New: `src/git.ts` and `src/worktree/`. Changed: `src/layout.ts` (two new folders, and its git function moves out), `src/lock.ts` (a lock that can be waited for), `src/exec.ts` (a gentler way to stop a program), `src/state/` (one step and one file), `src/archon.ts`, `src/smoke-test.ts`, its option in `src/cli/smoke-test.ts`, and `src/transition.ts`.
- **What two versions agree on.** `wozka smoke-test` gets an optional `--git-lfs <program>`. No release has been published, so no older factory is affected.
- **The factory's folder** gets `repos/` and `worktrees/`. Clones are complete and can be large. LFS files are kept in the clone and shared by its worktrees. Nothing removes a clone yet.
- **The network.** The first calls to GitHub, with git and `git-lfs` only, and without credentials. LFS downloads can count against the quota of the repo's owner. Its API is not used, so the stand-in for GitHub is not needed yet.
- **Dependencies.** None added to the factory. Git comes with Apple's command line tools, which the factory needs already. Repos that use LFS need `git-lfs` on the developer's `PATH`.
- **Docs.** A new `docs/worktrees.md` for contributors. `docs/state.md`, `docs/smoke-test.md` and `docs/testing.md`. The README does not change, because nothing uses this yet. The decisions above also go into the design docs, which are kept outside the public repo.
