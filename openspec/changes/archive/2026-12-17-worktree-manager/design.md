# Design

## Context

See `proposal.md` for the motivation and the scope. What exists today:

| Part | State |
|---|---|
| `src/layout.ts` | Names every place in the factory's folder. Also holds the only git function, for empty repos and the smoke test |
| `src/exec.ts` | Runs a program without a shell and with a complete environment. Past the time limit it kills the whole process group with SIGKILL |
| `src/lock.ts` | The lock of installing and updating. It refuses at once when it is taken |
| `src/state/` | Tickets and stages. A later piece adds a step and a file |
| `src/archon.ts` | The only way Archon is started: from the folder `launch`, with an environment built from nothing |

Facts that shape the approach. "Run" was tried on 16 December 2026 on one Mac with macOS 27.2, git 2.54.0 (Apple Git-157), and Archon built at the pinned commit. Git LFS was tried with `git-lfs` 3.8.1 and a small LFS server on the same Mac. The repos were small and local. Nothing was fetched from GitHub.

| Fact | Basis |
|---|---|
| With the `.git` file pointing to a planted repo, plain `git status` in the worktree ran its `core.fsmonitor` program. The same command with `--git-dir` and `--work-tree` did not | Run |
| Settings passed in the environment beat a planted configuration only for the settings they name. With `core.hooksPath` and `core.fsmonitor` set, a planted `diff.external` and `core.sshCommand` still ran | Run |
| Apple's git has settings of its own (`credential.helper=osxkeychain`). `GIT_CONFIG_NOSYSTEM=1` leaves them out | Run |
| `git worktree remove` fails when the `.git` file is gone. It works once the whole folder is gone, unless git's own record of the worktree is gone too | Run |
| A worktree made with `--lock` survives `git worktree prune` without its `.git` file | Run |
| Git names its record of a worktree after the last part of the folder, and adds a digit when that is taken: `7`, then `71` | Run |
| Of several fetches into one clone at the same moment, all but one failed with "cannot lock ref". Six `git worktree add` at the same moment all worked | Run |
| `git merge-tree --write-tree` names the conflicting files without touching the worktree | Run |
| An update replaced an ignored link to a folder elsewhere by a real folder and wrote nothing through it, with `git merge` and with `git reset --hard` | Run |
| `git ls-remote --symref <address> HEAD` names the default branch, without GitHub's API | Run |
| `GIT_ALLOW_PROTOCOL=https` refuses `ext::` and `file://` | Run |
| `archon workflow run <name> --cwd <worktree> --no-worktree` works in a worktree of a bare clone: twice in a row in one, in two at the same time, and in a folder that was removed and made again. Archon left no files, branches or worktrees of its own in the repo | Run, with a workflow of one host step |
| `git lfs fetch <address> <commit>` in the bare clone stores the files in the clone's `lfs/` folder. `git worktree add` and `git reset --hard` then filled worktrees with the real files without a request | Run |
| With only the LFS filter set, a `.lfsconfig` in the repo sent every request to its own address. With `lfs.url` in the environment, all went to the factory's. `git-lfs` itself ignores a program named in `.lfsconfig` | Run |
| A `.lfsconfig` with `fetchexclude` left a pointer in the worktree **without an error**. Empty `lfs.fetchexclude` and `lfs.fetchinclude` in the environment prevent that | Run |
| `git-lfs` installs hooks of its own in the clone. With `core.hooksPath=/dev/null` there were none | Run |
| With the `.git` file pointing to a planted repo that names another LFS address, filter and transfer program, adding, committing and updating through the explicit git folder ran none of them | Run |
| Without the LFS filter, git reports an untouched LFS file as changed once its time stamp differs | Run |
| When a file is missing on the server, `git lfs fetch` ends with 2, and `git worktree add` fails when it needs that file | Run |
| **When the clone has a remote address, Archon takes all worktrees for one project, at the folder of the first. After that worktree is removed, it refuses every later run in the repo.** Without a remote address each worktree is a project of its own, and runs go on | Run, both ways |

## Goals / Non-Goals

**Goals:**

- A later piece asks for a worktree, an update or a removal in one call, and can repeat that call after any interruption.
- The safe way to call git is also the only one at hand.

**Non-Goals:**

- Protection of Archon's own git calls against a rewritten `.git` file. Settings in the environment are not enough for that. Piece 7 hides the file from the agent.
- Protection against a program that still runs in the sandbox during one of these calls. See Risks.
- Saving disk space. Clones are complete.

## Decisions

### 1. One module for git

`src/git.ts` takes over the function in `src/layout.ts`. A call names the git folder and, where needed, the worktree. They are passed as `--git-dir` and `--work-tree`, so git never looks for a `.git` file.

| Setting | How |
|---|---|
| Complete environment, nothing inherited | As `exec` does already. `HOME` is the git folder |
| User and machine settings ignored | `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1` |
| No hooks, no monitor | `core.hooksPath=/dev/null`, `core.fsmonitor=false` |
| No questions | `GIT_TERMINAL_PROMPT=0`, no credential helper, no askpass program |
| HTTPS only | `GIT_ALLOW_PROTOCOL=https`. Tests pass `file` |
| Submodules left alone | `submodule.recurse=false`, `fetch.recurseSubmodules=false` |
| No work left behind in the background | `gc.autoDetach=false`, `maintenance.autoDetach=false` |
| Messages in English | `LC_ALL=C` |

Settings with a dot in their name, also those of Git LFS (decision 2), are passed as `GIT_CONFIG_COUNT` variables, so nothing has to be written into a clone's configuration. Those of this table, `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_NOSYSTEM` and `GIT_TERMINAL_PROMPT` also go into Archon's environment in `src/archon.ts`. `checkSettings` there then also refuses a settings file of Archon that names one of them.

Past its time limit, git first gets SIGTERM and 5 seconds later SIGKILL, through a new option of `exec`. Git removes its own lock files on SIGTERM. A lock file that stays would block every later call. In a short trial neither signal left one, so this is a precaution.

A test reads the files in `src/` and fails when another one names the git or `git-lfs` program.

- **Alternative: a library instead of the program.** It would not follow hooks or monitors, but it would be a second implementation of merging, and a new dependency.

### 2. Git LFS

`git-lfs` is looked up on the user's `PATH` as sbx is: only absolute entries count, and it is called by its full path. Nothing has to be allowed first, which the maintainer decided: the factory fixes the program and the address, so a repo cannot steer either.

When it is there, **every** git call for a repo gets these settings, also when the repo does not use LFS:

| Setting | Value |
|---|---|
| `filter.lfs.process` | The full path, quoted, and `filter-process` |
| `filter.lfs.required` | `true`: a file that cannot be provided is an error |
| `lfs.url` | `https://github.com/<owner>/<name>.git/info/lfs` |
| `lfs.fetchexclude`, `lfs.fetchinclude` | Empty |

They are on every call because git would otherwise take untouched files for changed ones, and piece 9 would commit the real file in place of the pointer.

Downloading is a step of its own, before any file is written: `git lfs fetch <address> <commit>` in the clone. The steps that write files then need no connection. The address is passed, as for git, because the clone has no remote.

Whether a commit uses LFS is read from its `.gitattributes` files with `git grep`, which does not need `git-lfs`. If it does and `git-lfs` is missing, the call ends with a message that names the repo and shows how to install it.

- **Alternative: ship `git-lfs` with the factory.** One tested version, but a larger release, one more licence, and its security fixes would need a release of the factory. Decided against by the maintainer.
- **Alternative: let git download while it writes the files.** One step less, but a lost connection would then leave half a worktree.
- **Alternative: follow the address in `.lfsconfig` on the base branch.** Some repos keep LFS files elsewhere. That address would receive the factory's requests, and later perhaps its token. Left out until somebody needs it.

### 3. Folders and names

```
~/.wozka/repos/github.com/acme/webshop.git        the clone, bare
~/.wozka/repos/github.com/acme/webshop.git.lock   its lock
~/.wozka/worktrees/github.com/acme/webshop/12     ticket 12 of that repo
~/.wozka/worktrees/acme.atlassian.net/plat-7      a Jira ticket
```

The folder follows from the ticket and not from the repo, because a ticket in Jira has a repo only after triage. It is lower case, as the state store and macOS see no difference. The git data is in `repos/`, so a sandbox that gets the worktree does not get it.

Every part of a repo, tracker or key has to consist of letters, digits, `.`, `_` and `-`, must not start with `-` or `.`, and only `github.com/<owner>/<name>` is a repo. A branch name has to pass `git check-ref-format --branch` and is passed on as a full `refs/heads/...` wherever git accepts that.

The branch is `wozka/<key>-<title>`. The title is made safe in this order: split accents from letters and drop them, lower case, every run of other characters becomes one hyphen, no hyphen at the start or end, and cut to 50 characters at the last hyphen before that. A single longer word is cut in the middle. What comes out holds only `a-z`, `0-9` and `-`, so a title that anybody can write cannot do more than choose a name.

The caller passes the title. It is used once. The state store holds the branch and not the title. The folder does not contain the title, so it can be found from the ticket alone.

Because a title can change, a leftover branch of the same ticket can have another name. The check for one therefore asks GitHub and the clone for `wozka/<key>` and `wozka/<key>-*`.

- **Alternative: the worktree beside its clone, per repo.** A superproject (piece 22) has one folder per ticket with several repos in it, which fits the chosen form better.

### 4. The clone has no remote address

The clone is made with `git init --bare` without templates, and filled by a fetch of the branches that are needed into `refs/remotes/origin/`. The address is passed with each fetch and never stored. `git init` and the fetch can both be repeated, so an interrupted clone needs no special care.

This is because of the last fact in the table above. A comment in the code and a test with the real Archon keep someone from adding the remote later.

Tags are not fetched. The agent works with a git repo of the sandbox's own and sees neither tags nor history (piece 7).

- **Alternative: store the address and correct Archon's project on every run.** The message of Archon names a command for it, but says that its command line has none in our set-up.
- **Alternative: a partial clone without file contents.** Smaller, but git would then fetch at moments the factory does not choose.

### 5. One lock per clone, waited for without blocking

Every call that changes the clone holds the clone's lock from its first to its last step. `src/lock.ts` gets a second function that tries again every 100 ms up to a time limit. It must not let SQLite wait: that stops the whole process, and when the holder is another task of the same process, both would wait for ever.

The limit for waiting is the limit for a fetch or an LFS download, 30 minutes, since a first clone can take long. All other git calls get 5 minutes. These figures are guesses.

The lock ends with the process. A git that was started by a killed factory can still be running then. Git's own locks make one of the two fail, and the caller can try again.

### 6. What is remembered

One new step in the store and the file `src/state/worktrees.ts`:

| Column | |
|---|---|
| `ticket_id` | Unique: one worktree per ticket |
| `repo`, `branch` | Unique together |
| `base` | The base branch, as found or named at the start |
| `folder` | Relative to the factory's folder. Recorded and not calculated again, so that a later version can choose other names |
| `state` | `creating`, `ready`, `updating` or `removing` |
| `created_at` | |

The commit the worktree started from is not recorded, since git can tell.

### 7. The three calls

The code is in `src/worktree/`. Each call takes the lock, then finishes or undoes what the recorded state says, then does its work.

**`ensureWorktree(ticket, { repo, title, base?, branch? })`** returns the folder, the branch, the base branch and the latest fetched commit of the base branch.

1. A recorded worktree that is `ready` is returned, after a check that its folder is there. `updating` is finished first (below). `removing` is refused. A recorded worktree in another repo, or with another base or branch than the caller names, is an error. Another title is not.
2. Otherwise: find the default branch if no base was named, fetch, and check that the folder and the local branch are not there and, for a new branch, that the ticket has none on GitHub (decision 3). Download the LFS files of the commit. Only then record `creating`.
3. `git worktree add --lock`, then record `ready`.

In `creating`, nothing was ever given to an agent. The folder and the branch were not there before, so they are the factory's own. Both are deleted and the step starts again.

**`updateWorktree(ticket, author)`** returns `current`, `updated` or `conflict` with the files.

1. Fetch the base branch. Refuse when `git status` shows anything.
2. `current` when the base commit is in the branch already.
3. `git merge-tree` calculates the merge in the clone. On a conflict it gives the files, and the call ends.
4. `git commit-tree` makes the merge commit, with the ticket's branch as the first parent. The LFS files of that commit are downloaded. When that fails, the call ends and nothing has changed. The commit is kept under `refs/wozka/update/<ticket>`, and the state becomes `updating`.
5. `git reset --hard` to that commit moves the branch and the files. Then the state is `ready` and the ref is deleted.

Finishing means doing step 5 again. It gives the same result however far it came. It loses nothing, because the worktree had no other changes and no run starts before `ensureWorktree` returns.

- **Alternative: `git merge` in the worktree, and `--abort` on a conflict.** Shorter, but conflict markers are in the files for a moment, and after a kill it is not clear what has to be undone.
- **Alternative: rebase.** Decided against by the maintainer: a branch that was pushed would need a force push.

**`removeWorktree(ticket)`**

1. Record `removing`.
2. Delete the folder without following links, then git's record of it, then the branch. Each may be gone already.
3. Delete the row.

Git's record is found by the folder named in its `gitdir` file, not by its name, because of the added digit. The folder is deleted by the factory and not by git, because `git worktree remove` needs the `.git` file an agent may have deleted.

### 8. Author of the merge commit

`updateWorktree` takes a name and an email address and has no default. Who that is, is undecided (requirements section 13, point 4).

### 9. The checks in the smoke test

`host git` makes a repo, a clone and a worktree in the scratch folder, with the module itself. It plants a `.git` file that points to a repo with a hook, a monitor, an external diff program and an SSH command. It also plants a `.gitattributes` file with a filter whose program is in that repo's configuration. Each program leaves a mark.

First plain git runs in the worktree and has to leave a mark. Otherwise the check fails, because nothing was tested. Then the marks are removed, the three calls run, and no mark may be there.

`Git LFS` does the same in a repo with an LFS file, whose content is put into the clone beforehand, so that no server is needed. The planted repo and the `.lfsconfig` name another filter, transfer program and address. The address is a server the check starts on this machine, which must get no request. The worktree has to hold the real content. The path of `git-lfs` comes in through a new option `--git-lfs`, as for sbx, and without it the check is left out.

Neither needs a sandbox: the attack is the files, and the target is a program on the host. They belong in the smoke test because git and `git-lfs` come from the machine and not from the release.

### 10. Tests

| What | Where |
|---|---|
| Git, clones, worktrees, updates, removal | Unit tests with the real git and local repos. No stand-in: git is on every machine the factory runs on |
| Git LFS | Unit tests with the real `git-lfs` and a small LFS server in the test. Without `git-lfs` they are skipped and reported on a developer's machine, and fail in CI |
| Interruptions | A program that kills itself at a named step, as `test/driver.ts` does for updates |
| Runs in place, also after an earlier worktree was removed | `e2e/`, with the real Archon |

## Risks / Trade-offs

- **[A program in the sandbox changes files during an update or a removal]** → It could swap a folder for a link between git's check and its write, or while the folder is deleted. Not solved here. The sandbox has to be stopped before an update and removed before the worktree is removed. `docs/worktrees.md` says so, and piece 7 has to enforce it.
- **[Archon follows the `.git` file during a run in place]** → The settings in its environment stop hooks and the monitor only. Until piece 7 hides the file from the agent, no run may follow a step in which an agent could write to the worktree.
- **[A developer opens the worktree]** → An editor or a shell prompt that runs git there follows the `.git` file too (red team finding 15). The docs say to use an editor's restricted mode, and not to run anything there.
- **[A proxy or a certificate in the user's git settings is ignored]** → Fetching fails on a network that needs one, with git's error. Accepted until somebody needs it. The machine configuration could then name it.
- **[Private repos do not work yet]** → The token comes with piece 9. `src/git.ts` is the place for it.
- **[An ignored file is overwritten]** → When the base branch adds a file that is ignored in the worktree, such as a local settings file, the update replaces it. `git merge` does the same.
- **[A power cut can leave a lock file of git]** → The next call fails with git's message, which names the file. It is not removed automatically, because a git that is still running may own it.
- **[`git-lfs` differs per machine]** → Only 3.8.1 was tried. The check runs at each installation and update on machines that have it. A `git-lfs` that fails it stops the update, also for a developer whose repos do not use LFS.
- **[`git-lfs` is replaced or installed later]** → It is looked up at each start of the factory. The smoke test does not run again for it.
- **[LFS files of a private repo]** → Wait for the token of piece 9, like the repo itself.
- **[LFS files elsewhere than on GitHub]** → The call fails with the error of GitHub's LFS server.
- **[LFS downloads cost space and quota]** → Only the files of the commits that are used are downloaded, once per clone. Nothing removes them yet.
- **[The title of a ticket becomes public in a public repo]** → A branch name is visible to everyone who can read the repo. That matters for a Jira ticket with an internal title. The pull request will need the same care.
- **[A clone is never removed, and Archon keeps a project entry per worktree]** → Both grow slowly. Piece 12 has to look at the entries.
- **[Runs in place were tried with a host step only]** → Not with an agent step, which needs the sandbox of piece 7.

## For later pieces

- **7:** hide or restore the `.git` file before every run. Share only the worktree, never `repos/`. Stop the sandbox before `updateWorktree`, and remove it before `removeWorktree`.
- **8:** the base commit that `ensureWorktree` returns is the one to check. Without a remote address, Archon has nothing to fetch from in a run in place. The trial saw no fetch, but did not look for attempts.
- **9:** commit and push through `src/git.ts`. A push never needs force. Hooks are off, so LFS files have to be uploaded with a call of their own before the push, to the factory's address: `.lfsconfig` can also name one for uploads (`lfs.pushurl`), which was not tried. If a ticket's branch has also moved on GitHub, nothing here notices.
- **12:** start runs with `--cwd <folder> --no-worktree` and without `--detach`. Archon's own git does not get the LFS settings, so it can report LFS files as changed. Commits have to go through `src/git.ts`.
- **15 and 16:** decide who resolves a conflict, and re-run the tests when the result is `updated`.
- **17:** a spec branch next to `wozka/12` is a second branch of the same ticket. The check for leftovers (decision 3) would find it, so it has to be recorded too. `wozka/<key>-<title>/spec` is not possible next to `wozka/<key>-<title>`, because git does not allow both.
- **22:** one row per ticket is not enough for a superproject.

## Decisions during implementation

None of these changes a requirement.

- **`git status` leaves submodules out** (`--ignore-submodules=all`). A trial showed that git goes into the folder of a submodule and follows the configuration of a repo an agent made there, filters included. The setting `diff.ignoreSubmodules` does not stop that, because the repo's `.gitmodules` file wins. The factory does not fetch submodules, so there is nothing of its own to miss. An escape test covers it. Piece 9 has to keep this in mind for `git add`, and piece 22 for everything.
- **The merge uses the merge rules of the ticket's commit** (`GIT_ATTR_SOURCE`). In a bare clone `git merge-tree` otherwise ignores `.gitattributes`, and would report a conflict where the repo asks for a union merge.
- **The refs of fetched branches are named by a SHA-256 of the branch name.** Git cannot keep `feature` and `feature/a` side by side, also when the first was deleted on GitHub long ago, and a long name in one part is too long for macOS.
- **A repo's name may start with a dot**, as in `acme/.github`, because GitHub allows it. `.`, `..` and `.git` are refused, and all other names have to start with a letter, a digit or `_`.
- **`ensureWorktree` also returns `updated`**: it finished an interrupted update. Otherwise a caller would not know that the tests have to run again.
- **`updateWorktree` returns `updated` when it only finished an interrupted update**, for the same reason.
- **The LFS check in the smoke test gets its files from a server on this machine**, and not from the clone (decision 9). With the files in the clone, nothing asks for an address, and the check passed also with the factory's address left out. A test on changed source showed this. It still needs no internet.
- **The check `host git` also tries the settings Archon gets.** For the factory's own calls, the place of the git data is what protects. Leaving out `core.hooksPath` or `core.fsmonitor` changed nothing there, so without this the check could not fail for them.
- **Tests leave a setting out by changing a copy of the source.** So the factory itself has no way to switch a protection off.
- **The checks are in `src/worktree/smoke-checks.ts`** and not in `src/smoke-test.ts`, which was long already.
- **The planted programs run as `/bin/sh <file>`.** macOS looks at each new program when it first starts, which took about 0.2 seconds for each. The two checks now take about a second each.

Added after a code review on 17 December 2026:

- **An interrupted update is continued and finished last.** `updateWorktree` starts from the pending merge, and the state stays `updating` until the files are moved. So an error on the way does not hide that they still have to change.
- **A conflict says whether an interrupted update was finished before it** (`updated`). Otherwise the caller would not test those files again.
- **LFS files are asked for again before an update is finished**, because `git-lfs` can be gone since the interruption. Git then writes pointers without an error. No connection is needed when the files are in the clone.
- **An update is refused when the worktree is on another branch.** `git reset` would move that branch and drop its commits.
- **A branch that clashes with one in the clone is refused before anything is recorded**, and a ref that is not there is not deleted. Otherwise the ticket could be neither created nor removed.
- **A call that waited checks that the worktree is still in the same repo**, and fails when it is not. It does not go on in the other repo, because the caller asked before that worktree was there.
- **Waiting for a clone ends when the caller stops the call.**

Decided by the maintainer on 17 December 2026, after the same review:

- **A file that git shows as changed, but that has exactly the content and mode that was committed, does not stop an update.** Git shows such files right after checkout when a repo holds them against its own rules: without LFS, or with the line endings of Windows. Otherwise those repos could never be updated. Piece 9 has to know this too: `git add --all` would commit such a file in its other form.
- **Two names that differ only in case make a worktree impossible** on a disk that cannot keep them apart. Only one of the files would be there. An update that would bring in such a name is refused for the same reason.
- **The merge rules are passed in a variable, not with `--attr-source`.** That option is new in git 2.41, and an older git ends with an error. It ignores the variable, so a repo with its own merge rules can get a conflict that is not needed, and nothing changes. Tried with git 2.39.5 on Linux.
