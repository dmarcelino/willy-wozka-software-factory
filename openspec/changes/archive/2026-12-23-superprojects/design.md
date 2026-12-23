# Design

## Context

See `proposal.md` for why and for the decisions, and the specs for what. What this design builds on:

| Part | What it does today |
|---|---|
| `src/config/machine.ts` | `reposAt` takes `repo`, or `repos` with a tracker. A repo is in one entry |
| `src/state/store.ts` | `worktree` has `ticket_id` as its primary key. `thread` has the primary key `(tracker, key)`, so a ticket can have pull requests in several repos already |
| `src/worktree/` | `ensureWorktree`, `updateWorktree`, `commitWorktree`, `pushWorktree` and `removeWorktree` each take a ticket, find its one record and lock one clone. `assertAllowed` in `commit.ts` refuses a submodule's folder that is not empty |
| `src/sandbox/ticket-sandbox.ts` | One mount, one hidden `.git` file (`BoxSpec.gitFile`), one git of the sandbox's own (`own-git.sh`). `settle` checks and restores one `.git` file |
| `src/sandbox/presets.ts` | `needsOf` reads one commit of one repo and gives one version per tool |
| `src/host-steps/host-steps.ts` | `withWork` gives each step one `{ repo, base, branch }`. The first pull request that is no draft moves the ticket to `review` |
| `src/dispatch/dispatch.ts`, `src/review/`, `src/close/close.ts` | "The" pull request is the ticket's last recorded thread. Any merge ends the ticket |
| `src/poller/thread.ts` | A record takes the threads of one repo, and names a pull request by its number only |

What was tried or read for this design, on 22 December 2026:

| Fact | How sure |
|---|---|
| `git worktree add` works in the empty folder of a submodule, from the bare clone of another repo. The outer repo then shows nothing with `--ignore-submodules=all`, also after changes inside | Tried with Apple's git 2.54 |
| Files added to the outer repo by name leave the pointer to the submodule's commit as it was | Tried |
| When a new commit of the outer repo drops the submodule, `read-tree --reset -u` warns, ends with 0 and leaves the folder | Tried |
| Plain `git status` in the outer repo starts a program that the settings of a repo in a submodule's folder name. The setting `diff.ignoreSubmodules=all` stops that, but `ignore = none` in `.gitmodules` of the worktree switches it back on. Only the option `--ignore-submodules=all` holds | Tried, with a control |
| Before each step, the pinned Archon runs `git status` with `--ignore-submodules=none` on the host, and `git rev-parse` in a submodule's folder (`packages/workflows/src/checkout-observation.ts`) | Read in the source of commit `3ff489a92`, not run |
| Archon records a submodule with changes as `dirty_submodule` and goes on | Read, not run |
| `git config --blob` follows an `include` in `.gitmodules` of a commit, and does not with `--no-includes` | Tried |
| sbx hides one file with a read-only mount. Several, and files deeper in the folder, were never tried | Not known |

So the host's git does enter the submodules' folders during a run, and Archon gives no way to switch that off. What protects the host is that each `.git` file there is the factory's when Archon looks. It then leads to the factory's clone, whose settings no agent can write.

## Goals / Non-Goals

**Goals:**

- A ticket with one repo goes through the same code as before, as a list with one member. No second path.
- Everything that decides which repos count comes from the machine configuration, the state store or the factory's clones.
- A kill at any point is finished by the next call, repo by repo.

**Non-Goals:**

- Changes in several repos as one atomic step on GitHub. GitHub has none. Checks come first, then the writes, and a repeated step finishes them.
- Isolation between the repos of one ticket. They share a sandbox, and the agent works on all.

## Decisions

### 1. The experiment comes first

Task group 1 tries the two things this design cannot know: Archon in a folder with worktrees in it, and several hidden files in sbx. What to do when one fails:

| Finding | Then |
|---|---|
| sbx cannot hide a file deeper in the folder, or several | The factory takes each submodule's `.git` file away before a sandbox starts and writes it back after the stop, before Archon goes on. The specs hold: agents do not see the host's file, and it is checked |
| Archon refuses a run because of a submodule's folder, or changes something in one | Stop and tell the maintainer, with what was seen. The layout would have to change, and with it the specs |
| Archon looks into a submodule's folder while an agent step runs | Same as the line above, if a program planted there runs. The check after the step comes too late then |

The last one matters because today's protection of the superproject's `.git` file has the same limit: a program with root in the sandbox can get past the hidden file while a step runs. Archon's look before a step comes after the check of the step before.

### 2. The repos of a ticket: `parts`

`src/worktree/parts.ts` (new) is the one place that says which repos a ticket has:

```ts
interface Part { repo: string; path: string; branch: string; base: string; readOnly: boolean; ownBranch: boolean; state: WorktreeState }
partsOf(store, ticket): Part[]   // the first has the path '', then the order of .gitmodules
```

- **Decided once.** `planParts` runs before the first worktree is made: listed repos from `config.yaml`, places from `.gitmodules` at the base commit, `readOnly` from token and visibility. Afterwards only the store counts.
- **`.gitmodules`.** `src/worktree/gitmodules.ts` (new) reads the file from the clone with `git config --no-includes --blob <commit>:.gitmodules --list -z`, so git parses its own format. `--no-includes` is needed: without it git follows an `include` in the file, also from a commit, and reads a file of the developer (tried, with a control). Each address becomes `github.com/<owner>/<name>` or nothing. A path counts only when `ls-tree` shows a submodule there.
- **Alternative:** a table of its own for submodules. Rejected, because each part has the same states and needs the same recovery as a worktree.

### 3. State

One step appended to `STEPS`:

| Table | Change |
|---|---|
| `worktree` | Made anew with the primary key `(ticket_id, path)`, `path` being `''` for the first, plus `read_only`. `UNIQUE (repo, branch)` stays. Rows of today get the path `''` |
| `thread` | `outcome`: `merged`, `closed` or null |

`findWorktree(store, ticket)` stays and returns the first. New: `worktreesOf`. The numbers used in names inside a clone (`refs/wozka/update/<ticket>`) stay per ticket, because each clone has at most one part of a ticket.

### 4. Worktree calls take a part

`ensureWorktree`, `updateWorktree`, `commitWorktree`, `pushWorktree` and `removeWorktree` keep their names and meaning for the whole ticket. Each loops over an inner function that works on one part and locks that part's clone. No call holds two clones at once, so two tickets cannot wait for each other.

| Call | Order | When a part fails |
|---|---|---|
| ensure | First the superproject, then the others | Parts made stay. The next call goes on. A part in `creating` is undone alone |
| update | Check all for uncommitted changes and for a moved submodule, then merge each | A conflict is a result and does not stop the loop. An error does |
| commit | `assertAllowed` for all, then commit each | Nothing was committed when a check fails. After a kill, the repeat finds "nothing" in those done |
| push | All checks of `pushWorktree` for all, then push each | Repeating gives `current` for those done |
| remove | Submodules, then the superproject | The next call goes on with what is left |

- **`assertAllowed`** gets the paths of the ticket's parts from the store. Those may be filled. Every other submodule's folder has to be there and empty, as today. `.gitmodules` stays refused.
- **Has a change** means: the tree of the branch differs from the merge base with the base branch. A part without commits of its own is moved forward and not merged, so it never looks changed.
- **A moved submodule** is found by comparing `.gitmodules` and the tree at the new base commit with the recorded parts, before anything is merged.
- **A folder replaced by a link.** `inFolders` checks every part of the path before each use on the host. When it fails, the part's state becomes `broken`. The next `ensureWorktree` removes the link itself, makes the folders, writes the `.git` file and resets to the branch's last commit. The git data of the worktree is in the clone and is still there, because worktrees are locked.

### 5. Sandbox

- **Mounts.** One, the superproject's folder. `BoxSpec.gitFile` becomes `gitFiles: { path, file }[]`.
- **The sandbox's own git.** One repo per part, in `/home/agent/.wozka/git/<number>`, and one hiding file for each that names it. `own-git.sh` takes the list. The outer one gets the parts' folders in `info/exclude`, so their files show only in their own repo.
- **What it is made again for.** The fingerprint in `SandboxRecord.tools` also covers the parts' paths. `commit` becomes the commits of all parts, joined as triage does it.
- **`settle`** loops: stop the sandbox once, then for each part check the path, then check and restore the `.git` file. It ends with an error after all are restored, not at the first.
- **Triage.** `copyCommit` writes each part's base commit into its folder of the one copy. There is no `.git` in it, as today.

### 6. Tools and sites

`needsOf` stays per repo. `src/sandbox/needs.ts` (new) puts them together:

- Sites through `merged`, where full access wins over reading.
- For each tool, the version that the superproject names in `.wozka/sandbox.yaml` or a version file of its own. Otherwise the versions that submodules name have to agree. Where nobody names one, the factory's own.
- Two versions agree when they are equal or one is the start of the other at a dot.
- `NotApproved` already carries several refusals (`others`), from triage among several repos.

One consequence is said in `docs/superprojects.md`: a site with full access that is approved for one repo can be reached by the code of all.

### 7. Tokens and visibility

`checkToken` already reads `GET /repos/…`. It returns `visibility` now. For a listed submodule without a token, the factory tries to list its branches with git and no sign-in, which costs none of GitHub's hourly calls. When that works, the repo is public and only for reading. When it does not, the run is refused with the command that adds a token.

This is checked before each run, and only `readOnly` decided at the first is recorded. When a submodule that may be changed is found to be public later, and the superproject is not, the run is refused.

### 8. Host steps

`withWork` gives `Work.parts`. What an agent writes stays as it is, except in `replies.json`, where each reply gets `repo` when the ticket has several.

- **`change.diff`**: one diff per part with `--src-prefix=a/<path>/` and `--dst-prefix=b/<path>/`, the superproject first, cut at 1 MB in all. `conflict.json` gets the same prefix.
- **`pull-request`** opens them in order and records each at once. The move to `review` comes in the transaction of the last. `--missing` is the form for fix runs. It asks GitHub only for tickets with several repos.
- **Text.** `Outgoing.pullRequest` gets `parts: { ticket, earlier, pointers }`. For several repos it writes `Part of acme/platform#12`, `Together with acme/platform-api#7`, and for the superproject the sentence about the pointers. For Jira it writes `Ticket: PLAT-7` as today. `Spec:` gets the form with the repo.
- **No change to an open pull request.** The first cannot name the later ones. GitHub shows on a pull request where it was mentioned, so the link can be followed both ways. Rejected: rewriting the texts afterwards, which could undo what a person changed, and a comment on each, which counts against the circuit breaker.
- **The spec.** `push --spec` and `wozka spec hand-off` look at every other part first and refuse when one has changes or commits.

### 9. Poller and record

- **Repos to read**: those of today, plus listed submodules that have a token and may be changed. In these, `readRepo` skips triggers.
- **People**: from the entry that lists the submodule. `projectAt` finds an entry by submodule too. Rights to review come from the repo of the pull request.
- **The record**, version 3: each review, review comment and comment on a pull request gets `repo`. `takeRecord` and the record of Jira read the threads of all repos of the ticket. Versions 1 and 2 are read as before, their items belonging to the ticket's one repo.
- **When it is taken**: at an event in any repo of the ticket, with a client per repo.

### 10. Several pull requests in the dispatcher

Only for tickets with several repos. `src/dispatch/dispatch.ts` asks a function on plain data, `outcomeOf(threads, event)`:

| Event | Another one open | None open |
|---|---|---|
| Merge | Settle this part | End, but in `build` with a change that never had a pull request: settle (D33) |
| Close without a merge | Cancel the run, drop this part | One was merged: end. None was: start over |
| Ready | `build` to `review` | The same |

- **Settle.** When no run is active: when the branch's head is the commit that was merged, delete it on GitHub and set the worktree to the latest base commit. Otherwise leave both.
- **Drop.** The same without the comparison, after the cancelled run has ended. A drop of the branch loses the work in that repo. That is what closing it means today for a ticket with one.
- **Order after a kill.** GitHub first, then the worktree, then the event is done, as in `closeTicket`.
- `latestCodePull` and its three siblings become `openCodePulls`.

### 11. The end

`closeTicket` and `startOver` loop over the parts for branches and worktrees. Closing the issue is one call, `closeIssue(number)` with `state: closed, state_reason: completed`, made before the ticket moves to `ended`. The factory's token has the right already ("Issues: write"). An issue that is closed already is left as it is.

### 12. Workflows and commands

- `review-fix` gets the host step `pull-request --missing` between `push` and `reply`.
- The commands get one shared paragraph: when `.wozka/in/repos.json` is there, the folders in it are repos of their own, a change may be in several, those marked as not to be changed stay as they are, and tests run in the repo they belong to.
- A developer's own workflow keeps working, because the steps and the files stay the same. An own `review-fix` without the new step leaves a change pushed with no pull request. `wozka watch` says so after the run.

## Risks / Trade-offs

- [Archon behaves in another way than its source reads] → Group 1 tries it before anything is built. An escape test on the real Archon stays in `e2e/`.
- [A program with root in the sandbox changes a nested `.git` file while Archon looks] → The same as for one repo: the sandbox is stopped and the file restored before the next look. The experiment checks that Archon does not look during an agent step.
- [Work is tested against the latest commit of each submodule, not what the superproject pins] → Accepted in `configuration.md`, section 4. CI of the superproject's pull request sees the pinned commits and can fail. `docs/superprojects.md` says so, and the pull request says that the pointers are unchanged.
- [One pull request is merged and the others are not] → No order can be enforced on GitHub. The links show what belongs together.
- [After a squash merge, later commits of that repo's branch show old changes again] → The next `update` merges the base branch. A conflict goes to the agent.
- [Many worktrees take disk space and time] → One per listed submodule and ticket. The developer lists what is needed. Measured in task 8.3.
- [More calls to GitHub] → Two conditional reads per submodule and pass. Unchanged lists do not count against GitHub's hourly limit.
- [A repo becomes public after its ticket began] → Checked before each run, not during one.
- [The one text of an agent names files of all repos in each pull request] → The factory opens pull requests only in repos that are all public or all not.

## Migration Plan

1. The store step runs with the update, as every step does. Rows of today stay valid.
2. A project without `submodules` behaves as before. The key is the switch.
3. A ticket that has its worktree when the key is added goes on with one.
4. Going back: the store has no backup, and an older release refuses the newer form and says so. As with every step, the form changes only once an update has ended, so an update that fails can still go back.

## What the experiment showed

### Several hidden `.git` files in sbx (task 1.4, 22 December 2026)

Tried with sbx 0.56.0 in `sandbox/superproject.test.ts`. The fallback of decision 1 is not needed.

| Question | Seen |
|---|---|
| Three `.git` files at different depths, each behind a read-only mount | Works, one mount `<file>:<folder>/<path>/.git:ro` for each. Nobody writes, deletes or moves the hidden file directly, also not with `sudo` |
| A git of the sandbox's own per folder | `git status` and `git diff` show only that repo's changes, also after a stop and a start |
| The outer git leaves out the inner folders | Yes, with the folders in `info/exclude` before its first `git add`. Control: without it, ` M libs/api` shows |
| Root in the sandbox | Can unmount one file and write to the host's, as with one worktree. The others stay hidden |
| No root | Can move a parent folder away, make it again and put a `.git` file of its own there. It is on the host at once. So a nested file is easier to replace than the outer one |
| A link in the place of a parent folder, at the next start | sbx follows a link to another folder of the worktree, and makes an empty `.git` file there. It refuses one that leads out of the mount. The host has to check the path before each start |
| A parent folder that is gone, at the next start | sbx makes it again on the host, with an empty `.git` file |

Not tried: more than three, folder names with spaces or colons, and another version of sbx.

### Archon in a folder with worktrees in it (tasks 1.1 to 1.3, 22 December 2026)

Tried with the pinned Archon (`3ff489a92`) in `e2e/superproject-archon.test.ts`: 8 tests, each escape with its control. The stand-in for sbx took the place of sbx, and a script that of the model.

| Question | Seen |
|---|---|
| Does Archon run there? | Yes, with clean and with changed submodules, ahead of the pinned commit. It changes no file of theirs, `.git` files included |
| Two tickets, and a run after the first one's removal | Both work. `archon project list` has one project per ticket. The project of the removed ticket stays in the list until the factory removes it |
| When does its git look into the submodules' folders? | Before each step and at the end of a run. Also **during an agent step**, when a parallel step is tried again |
| Does a planted program run then? | Without the mark of D1: yes, at each of these moments, in a listed folder and in one that is not listed. With it: never |
| `.archon/` in a submodule | Has no effect and needs no approval. Control: in the superproject, once approved, it has |

**Open, and not part of this change:** one point about the engine, which has a change of its own.

Not tried: the real sbx together with the real Archon, and Archon's own second attempt after a passing error.

## Decisions during implementation

**D1. Git on the host never looks into the folder of a submodule (deviation).** Decision 1 says that the `.git` file in each submodule's folder protects the host, and that the work stops if Archon runs a planted program while an agent step works. The trial showed two gaps. A folder of a submodule that is not listed has no such file, so an agent without root can make a repo there. Archon's `git status` then ran a program of that repo on the host. Archon also looks while a parallel agent step works, when it tries another step again. The factory now marks each submodule in the index of the worktree with git's `skip-worktree`, so git takes the folder for unchanged and does not enter it (`passOverSubmodules` in `src/worktree/worktrees.ts`). The index is in the factory's clone, where no agent can write. On the real Archon the program ran in both cases without the mark, and in neither case with it. The gap for the unused folder is also in the code of today, without this change, and this closes it. A developer notices that `git status` in a ticket's worktree shows no change of a submodule. Rejected: to stop, because no spec has to change; to check the folders after each step, because that is too late for a parallel step; to refuse parallel agent steps, because that takes away something workflows can do today. Source: the trial, and `tasks.md` ("fix it within the specs and record the deviation"). **Common** for a repo with submodules, when an agent is hostile. "Revert D1" removes the mark, and both gaps are open again.

**D2. The general answer of a fix run goes only to pull requests where somebody asked.** The spec says that the answer goes to each open pull request with a review or comment "that the run was given". A fix run is given all vouched reviews of all open pull requests, also those that an earlier run answered. The step `reply` now takes the reviews and comments that the run was started for, and posts the answer on their pull requests (`askedOn` in `src/host-steps/host-steps.ts`). When there is none, as for a comment on the issue, the answer goes to the oldest open pull request. Rejected: an answer on each pull request that ever had a review, because people there get a new comment in each round about work in another repo. Source: the spec, and the dispatcher, which finds what a continued run was started for in the same way. **Common.** "Revert D2" posts the answer on each open pull request that has a vouched review or comment.

**D3. A developer can hand over a spec again when a failed build left changes in a submodule.** The spec of this change says that a handoff is refused when a submodule has a change. The existing spec `developer-spec` says that after a failed build the developer hands the same spec over again, and that only files under `openspec/` are committed. After a failed build of a superproject, changes in a submodule are usual, so both cannot hold as they are written. The first handoff refuses each change in a submodule. A handoff after a failed build leaves those changes for the next build and names them, as it does for files of the superproject. Rejected: to refuse both, because the developer could then only drop the spec or undo the build by hand. Source: the existing spec and its behaviour. **Common** for a build that fails. This was an exception to the text of the new spec, so the final report asked about it. The user answered on 23 December 2026: keep it, and correct the spec. The spec now has it as "A handoff keeps submodules out of the spec". "Revert D3" refuses each handoff with a change in a submodule.

**D4. A fix run does not open again a pull request that a person closed.** The step `pull-request --missing` opens a pull request in each repo that has a change and none that is open. A person can close one while the fix run works, before `wozka watch` sees the close. The step now leaves such a repo alone (`openMissing`), until `wozka watch` has taken back the work there. A later fix run that changes that repo again opens a new pull request, as the spec asks. Until 23 December 2026 the step left the repo alone for the rest of the ticket, and such a change was lost; the code review found that. Rejected: to open a new one during the same run, because that goes against what the person decided. Source: design decision 10, "drop". **Rare**: a close during a fix run. "Revert D4" opens a new pull request there.

**D5. All repos are prepared before the first branch moves.** The design says that a refusal in one repo stops the commit in all. The step first makes every commit and checks it, and only then moves the branches, one after another. The push does the same: it checks every repo, and then pushes. A kill between two repos leaves some done, and the next call does the rest. Rejected: commit and push repo by repo, because a refusal in the second would come too late for the first. Source: the spec, "One commit per changed repo". **Always.** "Revert D5" is not useful alone, because the spec needs it.

**D6. A change that was taken back is pushed too.** The spec says that each repo with a change is pushed. A fix run can take back all that the ticket changed in a repo, after an earlier push. That repo has no change left, but GitHub still has the old one. The push now includes a repo whose branch GitHub has already (`src/worktree/push.ts`). Rejected: to leave it, because the open pull request would keep showing the old change. Source: the spec's purpose, and what happens with one repo. **Rare.** "Revert D6" pushes only repos with a change.

**D7. Who can see a submodule is checked again before each push and each pull request.** The design checks it before each run, and names a repo that becomes public during a run as a risk. The steps that send work ask GitHub about each repo's token anyway, and that answer has the visibility. So they now refuse to push private work to a repo that has become public. Rejected: to check only before a run, because the second check costs no extra call. Source: the design's list of risks. **Rare.** "Revert D7" removes the check from the steps. The one before each run stays.

**D8. The places of the submodules are checked before a run is counted.** `.gitmodules` can lack a listed submodule, or give it a folder that the factory refuses. The engine now reads it before it admits the run, and refuses with the new reason `submodules`. Nothing is counted, and the event stays new. Rejected: to find out when the worktrees are made, because then the run fails, counts for the limits and posts a notice. Source: the existing checks before a run, such as that of the token. **Rare**: a mistake in the configuration or in `.gitmodules`. "Revert D8" lets such a run start and fail.

**D9. A path with a colon or a control character is refused for a submodule.** The mount of a `.git` file in sbx is written as `<file>:<folder>:ro`, so a colon in the path would change its meaning. The factory refuses such a path in `.gitmodules` (`src/worktree/gitmodules.ts`). Rejected: to try it, because the experiment did not try names with a colon. Source: the form that sbx takes. **Rare.** "Revert D9" accepts such paths, and the start of the sandbox can then fail.

**D10. The empty folders of unlisted submodules are made again with the folder above them.** An agent can replace the folder `libs`, and the factory makes it again. The empty folder of an unlisted submodule in `libs` was then gone, and each later commit was refused because of it. The factory now makes these folders again (`makeEmptyFolders`). Rejected: to leave it, because the ticket could not go on. Source: a test that failed. **Rare.** "Revert D10" removes this.

**D11. One draft keeps the ticket in `build`.** The last pull request of the step moves the ticket to `review`, unless it is a draft. The spec does not say what happens when an earlier one, found open, is a draft. Then the ticket now stays in `build` until somebody marks that one ready. Rejected: to look at the last one alone, because the work would count as ready for review while a part of it is not. Source: the rule for one repo. **Rare**: only a workflow of the developer opens drafts, or a person converts one. "Revert D11" looks at the last one only.

**D12. For a ticket with one repo, every result stays as it was.** The records of worktrees and the results of `commit`, `push`, `pull-request` and `reply` have extra fields only for several repos: `commits`, `repos`, `pulls` and `unansweredIn`. Tests and own workflows that read today's fields work unchanged. Rejected: a list for every ticket, because each reader would have to change. Source: the design's migration plan, point 2. **Always.** "Revert D12" would change each reader, and nothing that a person sees.

**D13. The planned file `src/worktree/parts.ts` does not exist, and the kill tests are in their own file.** The planning of the parts is in `src/worktree/worktrees.ts`, because it shares its locks and checks. The tests that kill the factory between two repos are in `test/superproject-interrupted.test.ts`, so that no test file runs too long. Rejected: a file that only passes calls on. Source: the limit of four minutes for a test file in task 8.4. **Always**, and only for developers. "Revert D13" moves code and tests.

**D14. `wozka watch` reads what a submodule's repo holds of open tickets, also in unusual cases.** The spec reads a submodule's repo only for the pull requests of tickets. Three cases were open. When a submodule becomes public while a ticket has an open pull request there, it is still read, because its merge would be missed otherwise. The first pass over a submodule also reads what happened on such pull requests since they were opened. A ticket that the repo had before it was listed as a submodule goes on, with the comments on its issue. Rejected: the strict reading, because these tickets would never end. Source: the spec's purpose. **Rare.** "Revert D14" reads only pull requests, from the first pass on.

**D15. The label alone gives the line about a trigger in a submodule's repo.** `wozka watch` says once that tickets belong in the superproject when someone who can start work sets the trigger label there. It does not check an assignment to the developer, which a project can use as its trigger instead. Rejected: the full check of the trigger, because it needs calls to GitHub for an issue that the factory does not handle. Source: the design, "In these, `readRepo` skips triggers". **Common.** "Revert D15" makes the full check.

**D16. When GitHub gives no answer for one repo, only the tickets that need it wait.** The record of a ticket is read from each repo in which it has a pull request. When one repo does not answer, the record of that ticket is not taken in this pass, and those of the others are. A repo that is not watched any more keeps what the record had of it. Rejected: to stop the whole pass, because one repo would hold up all tickets. Source: how the poller treats repos today. **Rare.** "Revert D16" stops the pass.

**D17. `wozka start` names the superproject too.** The spec says this only of `wozka spec start`. For an issue in a submodule's repo, `wozka start` said to add the repo to the configuration, which the configuration then refuses. It now says that the work starts from an issue in the superproject (`src/control/start.ts`). Rejected: the old text, because it leads to a second error. Source: the same rule for `wozka spec start`. **Common.** "Revert D17" brings the old text back.

**D18. A run or a shell makes a replaced folder of a submodule again; everything else stops.** An agent without root can replace the folder of a submodule. The design says that the step fails and the next run makes the folder again. `openTicket`, which starts each run and each shell, now does that from the ticket's branch, and work there that was not committed is lost. Each other call refuses the folder and changes nothing. A changed `.git` file that is found before a step is restored, and the step goes on, as today. Rejected: to repair the folder in every call, because a commit could then leave out work without a word. Source: design decision 5. **Rare**: an agent that moves the folder above a submodule. "Revert D18" makes each call repair the folder.

**D19. The version files of the superproject also decide for a tool that only a submodule uses.** The design says that a version in the superproject wins, and does not say whether that is so when the superproject does not use the tool. A `.nvmrc` in its root now decides the Node of all, as a line in its `.wozka/sandbox.yaml` does (`src/sandbox/needs.ts`). A developer can so end a refusal because of two versions with one file. Rejected: to count only `.wozka/sandbox.yaml`, because a repo has its version files already. Source: design decision 6. **Common.** "Revert D19" counts only `.wozka/sandbox.yaml` for such a tool.

**D20. A range of versions that the default fits counts as no version.** A `package.json` can hold a range in `engines`, such as `>=20`. For one repo the factory's default is used when it fits. With several repos, another repo can name an exact version outside that range, and the sandbox then has that one. The docs say so. Rejected: to compare ranges, because that needs a solver for versions; to refuse, because most ranges are wide and do no harm. Source: today's rule for one repo. **Rare.** "Revert D20" refuses a range beside another version.

**D21. Yarn 1 beside a later Yarn is refused when no repo names a version.** The two need different installations, and the sandbox can have one. The factory refuses and names both repos, as for each other tool with two versions. Rejected: to take the later one, because it does not read the lock file of the first. Source: the spec, "Versions that differ are not guessed". **Rare.** "Revert D21" takes the later one.

**D22. A ticket with one repo keeps its sandbox when you update the factory.** The hidden files and the own git repos are numbered for several repos. For one repo their names, and the fingerprint of the sandbox, stay as they were. Rejected: one form for all, because every sandbox would then be made again at the update. Source: the design's migration plan. **Always.** "Revert D22" makes each sandbox once again.

**D23. The tests of the sandbox and of triage are in their own files.** `tasks.md` names `test/ticket-sandbox.test.ts` and `test/triage.test.ts`. The first took almost three minutes already, and the limit is four. The tests are in `test/superproject-sandbox.test.ts` and `test/superproject-triage.test.ts`. Those of the merge and the end are in `test/superproject-merge*.test.ts` and `test/superproject-end*.test.ts`, beside `test/superproject-close.test.ts`. Rejected: to raise the limit. Source: task 8.4. **Always**, and only for developers. "Revert D23" moves tests.

**D24. An open draft keeps the ticket open.** The spec ends a ticket with its last pull request, and leaves out only a spec's pull request. It does not name drafts. A draft now counts as open, so the ticket goes on until somebody merges or closes it. Rejected: to leave drafts out, because the ticket would then end and the factory would delete work that is not finished. Source: the spec, "The ticket ends with its last pull request". **Rare**: only a workflow of the developer opens drafts, or a person converts one. "Revert D24" ends the ticket while a draft is open.

**D25. A merge waits for a stopped run, and a close does not.** `wozka watch` can stop while a fix run works, and continue it at the next start. When one pull request was merged meanwhile, the run is continued first and the merge is settled after it. When one was closed without a merge, the run is not continued. Rejected: one rule for both, because the run would work on what a person rejected, or lose work that is wanted. Source: design decision 10, for a run that is active. **Rare.** "Revert D25" continues the run in both cases.

**D26. After a merge, a branch with more commits is kept.** The factory deletes the branch and takes the worktree back to the base branch. It does not do that when the branch has commits that were not in the merge, when another pull request comes from it, or when GitHub refuses to delete it. `wozka watch` says which branch stays. Rejected: to delete always, because commits would be lost, or the next push refused. Source: the rule for the spec branch today. **Rare.** "Revert D26" deletes always.

**D27. Only pull requests of the present attempt count.** When all are closed without a merge, the ticket starts over. The closed ones of the attempt before do not count at the next end. One that an earlier version of the factory saw end has no record of how, and does not count as merged. Rejected: to count all, because one old closed pull request would keep the issue open for ever. Source: the spec's "The issue is closed when all are merged". **Rare.** "Revert D27" counts all.

**D28. The factory tries again to close the issue only when GitHub gave no clear answer.** After a clear refusal, such as a missing right, the ticket ends, and `wozka watch` says that the issue is open and why. After no answer, an error of GitHub's server or a limit, nothing is removed, and the next pass tries again. Rejected: to try always, because a ticket would never end when a right is missing. Source: how the deletion of a branch works today. **Rare.** "Revert D28" ends the ticket after the first try.

**D29. The slowest test file is now two.** The check `host git` of the smoke test now also tries a superproject. Each test that installs or updates the factory runs that check. `test/install-and-interrupted-update.test.ts` went from 3 minutes 36 seconds to 4 minutes 49 seconds, over the limit of four. Its tests are now, unchanged, in `test/install.test.ts` and `test/interrupted-update.test.ts`. Rejected: a smaller check, because the update has to show on each machine that a planted program does not run. Source: `docs/testing.md`, which says to split such a file by its `describe` blocks. **Always**, and only for developers. "Revert D29" makes one file again, over the limit.

**D30. A submodule with a token of another GitHub account stops the ticket.** `wozka watch` works for one GitHub account, and does not read a repo whose token belongs to another. A ticket could still open a pull request there, and then never ended. `checkRepos` in `src/work/submodules.ts` now compares the owners of the tokens before each run, and refuses with a message that names both accounts. A submodule that is only read is not compared. Rejected: to only read such a submodule, because a developer would notice only when the work there is missing; to read it in `wozka watch` too, because the factory tells its own comments by one account. Source: the rule of `wozka watch` for one account. **Rare**: tokens of two accounts in one project. "Revert D30" lets such a ticket start.

**D31. Replies to a pull request that was merged during the run are skipped and named.** A merge cancels no run, but the step `reply` refused the whole file when one reply was for a pull request that is not open any more. It now posts the others and names the skipped comments among the unanswered. One that ended before the run began is still refused. Rejected: to post them on the merged pull request, because the spec of the step posts on open ones. Source: the spec of `reply` and "A merge of one leaves the others open". **Common**: a merge while a fix run works. "Revert D31" refuses the whole file.

**D32. A closed branch that GitHub does not delete holds up only its own repo.** After a close, the ticket goes back to the base branch in that repo. The old branch on GitHub then counted as moved, and no repo was pushed any more. The push now passes over a repo in which the ticket has nothing beyond the base branch. New work in that repo is still refused until somebody deletes the old branch, and the docs say so. Rejected: to push by force, because the factory never does; to keep the rejected work, because the spec takes it back. Source: the spec, "A close of one leaves the others open". **Rare**: a rule that protects the ticket's branches. "Revert D32" stops every push of such a ticket.

**D33. A merge does not end a ticket in `build` while another repo has a change without a pull request.** The spec ended the ticket with its last open pull request. When a run failed between two pull requests and a person merged the first, the change in the other repo was deleted and the issue was closed as completed. The user decided on 23 December 2026 that the ticket goes on, and the spec has a requirement for it. The dispatcher looks in the clones for a repo with a change that never had a pull request (`unopened` in `src/dispatch/dispatch.ts`). The merged one is then settled, an active run is not cancelled, and `wozka watch` names the repo and what starts the work again. A close of the issue still ends the ticket. It does not hold for a close without a merge, nor in `review`, where a developer's own workflow without the step `pull-request --missing` would keep a ticket open for ever. **Rare**: a run that fails between two pull requests, and a merge before the next one. "Revert D33" ends the ticket and deletes that change.

One open point has a change of its own.
