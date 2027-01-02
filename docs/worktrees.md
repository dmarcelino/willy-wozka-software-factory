# Worktrees

Each ticket gets its own copy of the code: one git worktree, made from the factory's own clone of the repo. The code is in `src/worktree/`. Work on a ticket goes through the calls in [sandboxes.md](sandboxes.md), which use these and take care of the sandbox.

| In the factory's folder (`~/.wozka` by default) | Holds |
|---|---|
| `repos/github.com/acme/webshop.git` | The clone: all git data, without files |
| `worktrees/github.com/acme/webshop/12` | The files for issue 12 of that repo |
| `worktrees/acme.atlassian.net/plat-7` | The files for Jira ticket PLAT-7, whatever repo it is about |

Your own checkouts are not used or touched.

**An agent writes in the worktree, so nothing in it can be trusted.** The factory's git therefore gets the place of the git data from the factory's own records. It ignores the `.git` file in the worktree and your own git settings, and runs no hooks. This is all in `src/git.ts`. Start git through `Git` there and nowhere else. A test fails when another file starts it. Archon and the host steps of a workflow call `git` themselves, and get [one that does the same](#the-git-of-a-run).

## Make, update and remove

| Call | Does | The caller then |
|---|---|---|
| `ensureWorktree` | Returns the ticket's worktree, or makes it. Also finishes or undoes what was interrupted, and undoes a merge that waits ([A conflict left for an agent](#a-conflict-left-for-an-agent)), so call it before every run. For a pull request it follows the branch on GitHub ([below](#a-pull-request-handed-to-the-factory)) | Runs the tests again when `updated` is true: an interrupted update was finished. Names the commits in `dropped` |
| `updateWorktree` | Merges the latest commit of the base branch into the ticket's branch | See below |
| `removeWorktree` | Deletes the folder and the local branch, with everything that was not pushed. Deletes nothing on GitHub | |

`updateWorktree` returns one of these as `result`:

| `result` | Means | The caller then |
|---|---|---|
| `current` | There was nothing new | Goes on |
| `updated` | The files have changed | Runs the tests again |
| `conflict` | Both sides changed the same, and `files` names the files. The conflict changed nothing, unless the caller passed `leaveConflict`: then `waiting` is true and the merge waits in the worktree ([below](#a-conflict-left-for-an-agent)). When `updated` is true, an interrupted update was finished before it | Without `leaveConflict`, has to decide. With it, lets an agent resolve the files, and commits. Runs the tests again |

For example, before a pull request is opened:

```ts
import type { Author } from '../src/git.ts';
import type { Ref } from '../src/state/tickets.ts';
import { ensureWorktree, updateWorktree, type WorktreeOptions } from '../src/worktree/worktrees.ts';

/** Returns the folder to test and open a pull request for. */
export async function bringUpToDate(options: WorktreeOptions, ticket: Ref, title: string, author: Author) {
  const { folder, branch, updated } = await ensureWorktree(options, ticket, { repo: 'github.com/acme/webshop', title });
  // Here the sandbox of the ticket has to be stopped.
  const update = await updateWorktree(options, ticket, author);
  if (update.result === 'conflict') throw new Error(`${branch} conflicts with the base branch in ${update.files.join(', ')}`);
  return { folder, testAgain: updated || update.result === 'updated' };
}
```

`options` holds the folders (`layoutOf`), the state store (`openStore`) and the path of `git-lfs` (`findGitLfs`). The ticket has to be recorded in the store first.

What a caller has to do:

- **Stop the ticket's sandbox before `updateWorktree`, and remove it before `removeWorktree`.** Otherwise a program in it could swap a folder for a link at the wrong moment, and git would write or delete somewhere else. The calls do not check this. `updateTicket` and `endTicket` do it for you.
- **Commit before updating.** `updateWorktree` refuses when there are changes that are not committed. Git can also show a file as changed that nobody touched, for example one with the line endings of Windows. Such a file does not count, as long as it is exactly what was committed.
- **Leave the worktree on its branch.** `updateWorktree` refuses when it is on another one, because it would move that one.
- **Name the author** of the merge commit. There is no default.
- **Start Archon only inside `duringRun`** ([sandboxes.md](sandboxes.md)), with `--cwd <folder> --no-worktree`. Archon reads the worktree's `.archon/`, which can start programs on your machine, and `duringRun` checks that you approved it. These calls here do not. Archon's own git follows the `.git` file in the worktree. The sandbox therefore hides that file from agents, and the factory checks it after each step: [sandboxes.md](sandboxes.md). Let nothing else run an agent in a worktree.

A call waits up to 30 minutes for another ticket that uses the same clone, and then fails without having changed anything.

### A conflict left for an agent

`updateWorktree(options, ticket, author, { leaveConflict: true })` leaves a conflict in the worktree for an agent to resolve, as the workflows `bugfix` and `trivial` do with the host step `update` ([workflows.md](workflows.md)). Without the option, a conflict changes nothing, as above.

- **The files.** Every file of the merge is in the worktree. A conflicting text file holds both versions between git's markers, `<<<<<<< <the branch's commit>` and `>>>>>>> <the base commit>`. A conflicting binary file holds the branch's version, and a file that one side changed and the other deleted holds the changed one: an agent has to choose for these. The branch keeps its last commit, and git's index holds the merged files. What an agent changes is what differs from them, so the checks of `commitWorktree` look only at that, and every file of the merge reaches the merge commit: also one the repo ignores but keeps, and a submodule's commit. A change to CI that came from the base branch stops no merge.
- **The record.** The worktree's state is `merging`, and the merge is kept as a commit under `refs/wozka/merge/<ticket>` in the clone: the merged files, with the branch's last commit and the base commit as its parents. The conflicting files are found again from those two commits whenever the factory needs them, never from a file in the worktree.
- **While it waits,** another update is refused, and so is a push.
- **`commitWorktree`** then makes the merge commit: both parents, also when the resolved files are the branch's own. It refuses, names the files and changes nothing while a conflicting text file still holds a line that starts with `<<<<<<<` or `>>>>>>>`. A line of `=======` alone does not count, because Markdown underlines headings with it.
- **The next run undoes it** when it was not committed: it fetches the base branch, as for a worktree without a waiting merge, and `ensureWorktree` brings back the files of the branch's last commit and removes those that only the merge added, but none behind a link that an agent put in the place of a folder. Other files an agent left stay, as after any run. The next update merges again.
- **A kill** at any point is finished by the next call: before the state was `merging`, nothing was given to anybody; during the undo, the undo is repeated; after the merge commit, only the state is ended.

Tests: `test/worktree.test.ts`, "a conflict left for an agent"; `test/commit-push.test.ts`, "a merge that waits".

## A ticket with several repos

A ticket of a [superproject](superprojects.md) has one worktree per repo. That of the superproject is the ticket's folder, and that of each listed submodule is in the submodule's own folder in it, as `libs/api`. Each comes from the factory's clone of its repo, on the same branch name, at the latest commit of its own base branch, and not at the commit that the superproject points to.

- **All or nothing.** Every repo is looked at before anything is recorded or made. When the branch name is taken in one, or the factory refuses the place of a submodule in `.gitmodules`, nothing is made (`test/gitmodules.test.ts`). All worktrees are recorded together, so that a kill in between is finished by the next call (`test/superproject-interrupted.test.ts`).
- **Its own state per repo.** `ensureWorktree`, `updateWorktree` and `removeWorktree` do all of them, and each part can be repeated. An update checks all first. A conflict in one repo does not stop the merge in another, and `files` names each file as from the ticket's folder.
- **A replaced folder.** Without root, an agent cannot write to the hidden `.git` file of a submodule, but it can move the folder above it away and make another. The factory's git never runs in a folder that is not as the factory made it, or behind a link. A commit or an update is refused then, and the next `ensureWorktree` makes the folder again from the branch's last commit. What was not committed there is lost (`test/superproject-worktree.test.ts`).
- **What stays recorded.** Which submodules a ticket has is fixed when its worktrees are made. A submodule that is listed later counts for new tickets.

## Commit and push

Both are in `src/worktree/`, and no other code of the factory calls them than the steps in [github.md](github.md). Those stop the sandbox first and look for secrets.

`commitWorktree` commits every new, changed and deleted file that git does not ignore, with the author and the message the caller gives. The result is `committed` or `nothing`. A link is committed as a link. Files in `.wozka/out/`, the texts for host steps, and in `.wozka/in/`, the factory's input for agents, are never in a commit and never stop an update (`test/commit-push.test.ts`, "escape: what an agent writes in .wozka/in/ is never committed"). In a worktree where a merge waits, it makes the merge commit ([above](#a-conflict-left-for-an-agent)).

It refuses, names the files and changes nothing when the worktree has

- a change to a file that decides what CI runs, such as one in `.github/workflows/` or `.circleci/`: [the list](#files-that-decide-what-ci-runs). CI has the secrets of the repo, so a person has to change them. What came along with a merge of the base branch is no change
- a git repo in one of its folders, or anything in the folder of a submodule that has no worktree of the ticket. Git would start programs that its settings name
- a submodule whose folder is gone or has another name, or a change to `.gitmodules` in a repo with submodules
- a pointer of Git LFS to a file that is not there, under a name that the repo keeps in LFS
- one of the secrets that were passed into the ticket's sandbox
- a change in a submodule that is only for reading ([superprojects.md](superprojects.md#which-submodules-can-change))
- for a commit of the spec, `wozka host-step commit --spec`: any change outside `openspec/`, or in a submodule ([stories.md](stories.md#the-runs))

With several repos, one refusal stops the commit in all of them.

Git itself stays out of a submodule's folder too. The factory marks each submodule in the index of the worktree (`skip-worktree`), each time it writes that index and each time it opens the worktree. Git then takes the folder for unchanged and does not look into it. The mark holds for every git on the host, also for one that a host step calls by its path. Archon runs `git status --ignore-submodules=none` on the host between the steps of a run, and before it tries a step again also while a parallel step works. Without the mark, git would start the programs that a repo in such a folder names, and an agent can make one there without root. The index is in the factory's clone, where no agent can write (`test/worktree.test.ts`, "a repo an agent makes in the folder of a submodule runs nothing"). For you it means that `git status` in the worktree shows no change of a submodule.

`pushWorktree` pushes the commits to the branch that is recorded for the ticket, to its spec branch or to its fix branch, and nothing else: no tag, no other branch, never by force. It refuses while a merge waits for its commit. The files in Git LFS are uploaded first. When one is missing, nothing is pushed. A file that only looks like a pointer to one, and that the repo does not keep in LFS, is an ordinary file.

| `result` | Means | The caller then |
|---|---|---|
| `pushed` | GitHub has the commits now | Goes on |
| `current` | GitHub had them already | Goes on |
| `moved` | The branch on GitHub has commits that the worktree does not have. Nothing was pushed | Has to decide. What happens then is still open |

It refuses the base branch of the ticket, and the branch that is the default on GitHub at that moment. For the spec branch it refuses every commit that is not on GitHub yet and changes a file outside `openspec/`.

Right before it sends anything, it [judges the workflows](github.md#the-check-at-the-push) of the commit, of the base branch and for one event of the default branch. It reads them from git in the factory's clone, after it fetched both branches anew. When CI would give secrets, a token that can write or a runner of the repo's own to this push, and the project did not accept that, nothing is sent: no commit, no file of Git LFS and no new branch. With several repos all are checked first, so a finding in one keeps the push from all of them. The caller has to say what a repo's project accepted and how to ask for an environment: the option has no default, so that no caller forgets it (`src/ci/at-push.ts`, `test/commit-push.test.ts`, "each push is judged at the push").

For a pull request that was handed over, a finding for its branch sends the commits to the factory's own branch `wozka/pr-<n>-fix` instead ([pull-requests.md](pull-requests.md#a-fix-beside-the-branch)). The result then has `fix`, with that branch. This is the one branch that the push ever deletes: when the new commits do not hold what the factory pushed there last, by a push that git carries out only while the branch is at that commit (`--force-with-lease`).

### Files that decide what CI runs

The factory commits no change to these, in any spelling, from the root of each repo (`src/ci/files.ts`):

| CI system | Files |
|---|---|
| GitHub Actions | `.github/workflows/`, `.github/actions/` |
| GitLab CI | `.gitlab-ci.yml`, `.gitlab/ci/` |
| CircleCI | `.circleci/` |
| Azure Pipelines | `azure-pipelines.yml`, `azure-pipelines.yaml`, `.azure-pipelines/` |
| Jenkins | `Jenkinsfile` |
| Travis CI | `.travis.yml` |
| AppVeyor | `appveyor.yml`, `.appveyor.yml` |
| Cirrus CI | `.cirrus.yml`, `.cirrus.star` |
| Bitbucket Pipelines | `bitbucket-pipelines.yml` |
| Buildkite | `.buildkite/`, `buildkite.yml`, `buildkite.yaml`, `buildkite.json`, `buildkite/pipeline.yml`, `buildkite/pipeline.yaml`, `buildkite/pipeline.json` |
| Drone | `.drone.yml`, `.drone.star`, `.drone.jsonnet` |
| Woodpecker | `.woodpecker/`, `.woodpecker.yaml`, `.woodpecker.yml` |
| Semaphore | `.semaphore/` |
| TeamCity | `.teamcity/` |
| AWS CodeBuild | `buildspec.yml` |
| Google Cloud Build | `cloudbuild.yaml`, `cloudbuild.yml`, `cloudbuild.json` |

These are the names that a system looks for by itself. Several let you choose another file in their settings, and the factory cannot see that choice.

Scripts, tests and actions in other folders can be changed: they are the work itself. CI runs them for the factory's branches, with the secrets that it gives to those: [github.md](github.md#secrets-in-ci) says how to keep them back.

## The git of a run

Archon calls `git` by its name, in the worktree and in the clone. The host steps of a workflow can do so too. The system's git would follow the `.git` file in the worktree, which a program with root in the sandbox can replace while an agent step works. The factory restores the file after each step. With agent steps side by side, that is too late: Archon can look at the worktree for one step while another still works.

So the engine writes a `git` for each run, in `~/.wozka/runs/<run>/run-git/`, and puts it first on Archon's `PATH`. It is a small shell script (`src/run-git.ts`) with a list of the run's repos, taken from the factory's records. It looks at no `.git` file or folder:

| Called in | It does |
|---|---|
| A worktree of the ticket, or any folder in one | Starts `/usr/bin/git` with the git data of that worktree. The deepest worktree counts, so `libs/api` is the submodule's |
| The clone of one of the ticket's repos, or Archon's launch folder | Starts `/usr/bin/git` with that repo |
| The folder with the run's workflows, or a triage copy | Starts `/usr/bin/git` and tells it that there is no repo, whatever is in the folder |
| Anywhere else | Fails with exit code 128, and names the folder |

- **A repo that the call names** (`--git-dir`, `GIT_DIR`) has to be on the list, written as it is there. A work tree has to be the one of that repo.
- **No other repo.** `init`, `clone`, `worktree` with anything but `list`, `--recurse-submodules` and a fetch from a folder on this machine are refused. The message leaves out the arguments, which can hold a token, except those of `init`.
- **Git that starts git.** Git starts itself for the same repo, for example in `git stash`, `git commit` and `git gc`. That works as usual. It also does so for a repo in a folder of the worktree, for example after a host step ran `git add --all`. That second git is the factory's too, and it fails. The call then fails as well, and with it the step or the run.
- **What it costs.** 5 to 6 ms for each call, and 15 ms for each run, measured on 23 December 2026 on one Mac with Apple silicon.
- **What it does not cover.** A host step that calls `/usr/bin/git` by its path gets the system's git ([workflows.md](workflows.md#git-in-a-host-step-of-your-own)).

The folder goes with the run. Tests: `test/engine-git.test.ts`, `test/engine.test.ts` ("the git of a run"), and with the real Archon `e2e/engine-git.test.ts` and `e2e/superproject-archon.test.ts`. When you pin another Archon, run those two: they fail when it calls git by its path.

## Branches

A new worktree starts from the latest commit of the base branch: the repo's default branch, or the one the caller names as `base`. Its branch is the key and the title of the ticket, such as `wozka/12-worktree-manager`. It keeps that name when the title changes. Everyone who can read the repo can read the title there, also that of an internal Jira ticket.

With `branch`, the worktree is on that existing branch of the repo, for example of a pull request. Git cannot keep `feature` and `feature/a` side by side, so the second has to wait until the worktree on the first is removed.

### A pull request handed to the factory

A pull request the factory did not open is worked on in its own branch: [pull-requests.md](pull-requests.md). The caller passes `follow`, the ref of GitHub that the worktree starts from and follows, and `branch`, the worktree's own branch:

| Pull request | `follow` | `branch` | Pushed to |
|---|---|---|---|
| From a branch of the repo, such as `deps/update-lodash` | `refs/heads/deps/update-lodash` | `deps/update-lodash` | That branch |
| From a fork, number 52 | `refs/pull/52/head`, which GitHub keeps for every pull request | `wozka/pr-52`, only in the clone | Nowhere: the step `push` refuses a fork's pull request |

A fork's branch can have the name of a branch of the repo, such as `release`. The factory never uses that name, so the repo's own `release` is not touched. A `follow` that is not the branch's own ref, or no head of a pull request, is refused before anything is made. The worktree's record says that the branch is not the factory's, so the close stage never deletes it on GitHub.

The branch on GitHub is what the factory works on, not the copy in the worktree. So at the start of each run, `ensureWorktree` brings the worktree to the latest commit GitHub has at `follow`. With `fix`, the name of a branch where a fix of the factory's waits ([pull-requests.md](pull-requests.md#a-fix-beside-the-branch)), it goes to the latest commit of that branch instead, while GitHub has it and it holds the commit at `follow`:

- A merge that waits is undone, as for any ticket.
- Files that are not committed are removed, also those the repo ignores, such as build output of an earlier check.
- The branch moves to GitHub's commit, also when its author rebased it. No merge of the old commits is made.
- Commits of the worktree that GitHub does not have are dropped, such as those of a run whose push failed. `ensureWorktree` returns them as `dropped`, newest first, so that the caller can name them.

A run that is continued passes `continuing`, and keeps its own commits and files.

The tests are in `test/worktree.test.ts`, "a pull request": a fork's pull request, the escape of a fork's branch named like one of the repo with its control, a branch rebased by its author, the leftovers of a check, a failed push, a continued run, a waiting merge, refused refs, and the stand-in for GitHub with a fork's head.

### A developer's spec

A developer can write a spec and hand it over (section 2 of [requirements.md](factory/requirements.md)). The factory checks one commit of it, and builds that commit. The caller passes `start`, with the commit and the ref of GitHub it came from:

```ts
await ensureWorktree(options, ticket, {
  repo: 'github.com/acme/webshop',
  title: 'Export orders',
  start: { ref: 'refs/heads/ana/export-orders', commit: checked }, // the full id of the commit that was checked
});
```

- **A new branch of the factory's.** The worktree is on `wozka/57-export-orders`, named as for any ticket, and recorded as the factory's own. It starts at exactly that commit.
- **The spec's branch is not touched.** The developer's branch, such as `ana/export-orders`, is never checked out, changed or pushed. A fork's spec pull request passes `refs/pull/58/head`. Its branch can have the name of a branch of the repo, such as `main-docs`, and the repo's `main-docs` stays as it is.
- **A moved ref.** When the ref no longer holds the commit, the clone fetches the commit by its id. When GitHub no longer has it, the call fails and names the commit. No worktree is made and nothing is recorded.
- **Nothing to follow.** `start` cannot be combined with `branch` or `follow`. Later runs keep the worktree's own commits, also when the developer pushes again.

A spec written in the terminal (`wozka spec start`) has the key `spec-<name>` and an empty title. Its worktree starts from the latest commit of the base branch, as any ticket's, on `wozka/spec-export-orders`. It needs no `start`.

The tests are in `test/worktree.test.ts`, "a developer's spec": a spec pull request of the repo, the escape of a fork's spec pull request named like a branch of the repo with its control, the commit that is not the one fetched, the refusal with `branch` or `follow`, and the worktree of a terminal spec. `test/git.test.ts`, "a developer's spec", shows what git does for it: a new branch at a fetched commit that no branch holds, and what `git status --porcelain=v2` says about a link, a new folder and a deletion.

The factory leaves alone what it has no record of. When there is already a folder for the ticket, or a branch of it under any title, the call fails and names it. Nothing is made until somebody has moved it away.

## Git LFS

When a repo keeps files in Git LFS, the worktree holds the real files. The factory uses the `git-lfs` on your `PATH`, and takes the files from GitHub only, whatever the repo's `.lfsconfig` says. Without `git-lfs`, only repos that use it fail, with a message that says how to install it.

Private repos need a token: [github.md](github.md). A public one can be read without.

## The clone has no remote address

`git remote` shows nothing in a clone, and `git fetch` there does not work. Do not add an address. With one, Archon takes all worktrees of the repo for one project, in the folder of the first ticket. Once that worktree is removed, it refuses every later run. `e2e/real-archon.test.ts` shows this.

The factory passes the address along with each fetch and each push.

## Look at a worktree safely

Git in a worktree can start programs an agent has planted, and so can an editor or a shell prompt that runs git for you.

- The safe way is [`wozka shell`](sandboxes.md#wozka-shell), which opens the folder in the ticket's sandbox.
- Open the folder in an editor that trusts nothing in it, such as VS Code in Restricted Mode. Do not choose to trust it.
- Do not run git, a build or tests there, and do not `cd` into it when your prompt shows the git branch.
- To see the commits, ask the clone. An agent cannot write to it:

```bash
git --git-dir="$HOME/.wozka/repos/github.com/acme/webshop.git" log wozka/12-worktree-manager
```

## What does not work yet

- Repos with two names that differ only in upper and lower case, such as `README.md` and `readme.md`, on a disk that cannot keep them apart. That is the usual kind on a Mac. No worktree is made, and an update that would bring in such a name is refused.
- The repo's own merge rules (`merge=` in `.gitattributes`) with a git older than 2.41. An update can then report a conflict where there is none. `/usr/bin/git --version` shows yours.
- Submodules that the machine configuration does not list: their folders are empty, and have to stay so. A commit is refused when there is something in one, or when one is gone. The factory never changes which commit of a submodule a repo points to.
- LFS files on another server than GitHub.
- Clones are never removed, and neither are LFS files in them.
