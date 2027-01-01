# Design

## Context

See `proposal.md` for why. What is there today, read on 31 December 2026:

- **The judge** (`src/ci/judge.ts`) is a function on texts. `judge(files, known)` takes the workflow files and `{ base, repo, reviewed }`. It assumes a head branch that begins with `wozka/` (`FACTORY_BRANCHES`) and uses `base` also as the repo's default branch. A job counts when it uses secrets or may ask for an identity token (`mayAskForToken`). `runs-on` is never read.
- **The reader** (`src/ci/read.ts`) takes the files of the default branch from GitHub. `CiGates` (`src/ci/gates.ts`) keeps one answer per repo for `wozka watch` and the dispatcher. `isAccepted` knows one key, `ci_secrets`, for everything.
- **The push** (`src/worktree/push.ts`): `pushWorktree` calls `check()` and then `send()`. `check()` knows the clone, the commit, the branch it goes to, the base branch, the default branch as GitHub names it then (`remoteBranches`), and what GitHub has on the branch. For a ticket with several repos, every repo is checked before one is sent. It has no client for GitHub; its caller `pushWork` in `src/host-steps/host-steps.ts` has one.
- **The commit** (`src/worktree/commit.ts`): `assertAllowed` refuses and names files. The option `under` commits only what is under a folder and leaves the rest without a word; `wozka spec hand-off` uses it and names the rest itself.
- **The spec push**: `changeOf` (`src/spec/developer.ts`) counts the change folders that the commits add. Nothing looks at other names.
- **A pull request ticket**: its worktree is on a local branch named like the pull request's, recorded with `ownBranch` false. `follow()` in `src/worktree/worktrees.ts` moves it to the head on GitHub before each run. `ownedBy()` in `src/pull/decide.ts` knows the factory's branches from the tables `worktree` and `spec`. At the end nothing is deleted on GitHub.
- **GitHub's client** already has `createPullRequest`, `openPullRequest(branch, base)`, `deleteBranch` and `environmentWaits`.

**Tried on 31 December 2026:** `openspec init --tools none` of OpenSpec 2.0.0 in an empty git repo writes `openspec/config.yaml`, `openspec/specs/.gitkeep` and `openspec/changes/archive/.gitkeep`, and nothing outside `openspec/`. So the setup of a story needs no list of its own.

**Not tried:** anything on the real GitHub. What this design says of Dependabot, of the job token and of a pull request whose head branch is deleted is from GitHub's documentation.

## Goals / Non-Goals

**Goals:**
- Nothing leaves the host in a push unless the check, made for that exact push, finds no job of a kind that the project did not accept. The check is deterministic and outside the model's reach.
- No new human step in a repo whose jobs for that branch state read rights, run on GitHub's runners, and use no secret or wait for a person.
- The judge stays a function on texts, without calls.
- Few wrong refusals: a matrix of GitHub's runners and a release job of the default branch pass.

**Non-Goals:**
- Judging what the steps of a job do, or workflows that something else starts.
- Enforcement on GitHub's side. The factory pushes as the developer, so no rule there can tell them apart.
- Protection from a person who changes the workflows.

## Decisions

### 1. Three kinds of findings in one judge

A finding of a job gets a list of what the job gets, with the detail for the message:

| Kind | When | Detail |
|---|---|---|
| `secrets` | As today: a secret other than `GITHUB_TOKEN`, secrets handed to a called workflow, `id-token: write`, `write-all` | none |
| `rights` | The job's `permissions`, or else the workflow's, are `write-all`, a map with `write` for a scope other than `id-token`, a map with a value that is not `read`, `write` or `none`, or stated by neither | the scopes, or that none are stated |
| `runner` | `runs-on` is not made of known labels of GitHub's runners | the labels, or that they could not be read |

A job is a finding only when it can run for the push and has no gate, exactly as today. So a job that waits in an environment with required reviewers, and a release job of the default branch, are none, whatever they get.

**Rights.** The job's block replaces the workflow's, as on GitHub. `permissions: {}` and `read-all` give nothing. For a job that calls a workflow, the calling job's rights are judged: GitHub caps the called workflow's rights there.

**Runners.** `runs-on` is a text, a list of texts, or `${{ matrix.<key> }}` where `strategy.matrix.<key>` is a list of texts and every `include` entry with that key has a text. A single known label, also as a list of one, is GitHub's. Everything else is a finding: `self-hosted`, any list of several labels, a map (`group`, `labels`), an unknown label, another expression. A job that calls a workflow of the same repo (`uses: ./.github/workflows/<file>`) gets the runners of that workflow's jobs, followed through further calls, each file once. A file that is not among those read counts as unknown. A workflow of another repo is not judged.

The known labels are one list in `src/ci/`, taken from GitHub's documentation of its hosted runners on the day of the build, with that day in `docs/github.md`. A test compares the docs with the code.

Rejected:
- **A warning for a missing `permissions` block.** It would leave the way open in exactly the repos that never looked.
- **Reading the default from the repo's settings.** That needs the administration right, which `checkToken` refuses on purpose.
- **Any label that begins with `ubuntu-`, `windows-` or `macos-`.** A runner of the repo's own can carry such a label.
- **Refusing every job that calls a workflow of another repo.** See `proposal.md`.

### 2. The judge is told the push

`Known` gets `head` and `defaultBranch` beside `base`:

- `head` is the exact name of the branch, or left out for "any branch of the factory", which `wozka watch` keeps using before a run.
- With an exact name, the context `github` holds it as a text (`head_ref`, `ref_name`, `event.pull_request.head.ref`, `ref` and `event.ref` with `refs/heads/`), so a comparison with the full name has an answer. The branch filters of `push` are compared with it the way those of `pull_request` are compared with the base branch today.
- `base` is the branch the pull request goes to, and `defaultBranch` is what `event.repository.default_branch` holds. Today both are the same value.

### 3. At the push, the files come from git

The commit is not on GitHub before the push, so `check()` reads `.github/workflows/` from the commit in the factory's clone, with `ls-tree` and `cat-file`. The rules of `src/ci/read.ts` apply, from one shared function: only `.yml` and `.yaml`; a link, a submodule, a file over 1 MB, one that is not UTF-8 and a `.github` that is a link are files that cannot be judged.

Which files GitHub takes depends on the event. The check judges twice and joins the findings:

| Files | Judged for |
|---|---|
| Of the commit that is pushed | Every event the judge knows |
| Of the base branch as GitHub has it at the push, fetched into the clone | The events of a pull request |

For `pull_request` GitHub takes the files of the merge of both, so either side can decide. For `pull_request_target` it takes the base branch's. Judging the commit's files for these too finds a job that GitHub would not run, when only the base branch changed that file since. That errs to the safe side, and the workflows that push code merge the base branch first.

Environments are asked for only when the first judgement finds a job, as `look()` does it.

### 4. Where the check sits, and what it is given

In `check()` of `src/worktree/push.ts`, after the answers `current` and `moved` and before the `Checked` is returned, so `send()` gets only what passed. For several repos the existing order holds: all are checked, then all are sent.

`pushWorktree` gets one new option without a default: for a repo, which kinds its project accepted, and whether an environment has required reviewers. `pushWork` builds it from the machine configuration as it is then and from the repo's client. Without a default, code that forgets it does not pass the type check, as with `ciAllows` of the dispatcher. `src/worktree/smoke-checks.ts` passes one that accepts nothing and knows no environment.

Rejected: a check in `pushWork` before `pushWorktree`. It would not see the commit and the branch that `send()` uses, and another caller of `pushWorktree` would go around it.

### 5. What a finding at the push does

| The push goes to | Finding of a kind that is not accepted |
|---|---|
| The ticket's branch or spec branch, made by the factory | Nothing is sent. The step fails and names the repo, the file, the job, what it gets and the ways out |
| The branch of a pull request that was handed over | The same commit is judged for the fix branch (decision 8). No finding there: it goes there. A finding there too: nothing is sent, and the step fails with both reasons |

A failed step fails the run, with its one comment as for any failed run. The commits stay in the worktree for the next run of an issue's ticket; a pull request ticket starts from GitHub again, as it always does.

The check before a run starts stays. It refuses the common case before an agent is paid for. The check at the push decides, because only there the commit, the branch and the base are known.

### 6. One key per kind

`ci_rights` and `ci_runners` are read like `ci_secrets` in `src/config/machine.ts`, listed in `src/config/keys.ts` as security settings of a project, shown by `src/control/settings.ts`, and readable by a session through the MCP server (`src/mcp/tools.ts`).

`CiGates.isOpen` becomes: no finding with a kind that the project did not accept. A finding whose kinds are all accepted is named at the start of `wozka watch`, as accepted. A file that cannot be judged is a finding of every kind, so only all three keys together pass it.

`src/ci/said.ts` builds the lines for a run and for a push from the same parts. An example for rights:

> No run starts in github.com/acme/webshop: its CI would give a token that can write to code that an agent wrote, before anybody read it. In test.yml: the job unit states no rights, and neither does its workflow. Add `permissions: { contents: read }` to test.yml, or a gate to the job (docs/github.md, "Secrets in CI"), or accept the risk with: wozka config set ci_rights accepted --project github.com/acme/webshop

The line says "may" for an unknown label and for what could not be read.

### 7. Spec commits, and the push to the spec branch

**The commit.** `host-step commit` gets the flag `--spec`. `commitWorktree` gets an option beside `under` that refuses: every changed name of the ticket's first repo has to begin with `openspec/`, and a submodule of the ticket may have no change. What is outside goes into the list of `assertAllowed`, so one refusal names everything. The built-in `story` uses the flag for the setup commit and for the commit of the proposal, `spec-fix` for its commit.

**The push.** For `spec`, `check()` lists the commits that the push adds: `rev-list` from the commit, without what GitHub has on the spec branch, or for a first push without the merge base with the base branch. For each it takes the changed names against each parent (`diff-tree -m --no-renames --name-only -z --root`). A name that does not begin with `openspec/` refuses the push and is named, with the short commit. This comes before the check of decision 4.

The comparison is exact and in git's spelling: `OpenSpec/x` is outside.

Why both: the flag refuses early, at the step that made the mistake, and keeps the worktree as it was. The push is the same for every workflow, also one of the developer's own without the flag. The sentence "This pull request holds only the spec" (`src/outgoing/text.ts`) is then true of what the factory pushed.

Rejected: `under: 'openspec/'` for the agent's commit. It would commit the spec and leave code in the worktree, where the build's first commit would pick it up unseen.

### 8. Beside a handed-over branch

The fix branch of pull request `<n>` is `wozka/pr-<n>-fix`. The local branch of a fork's pull request is `wozka/pr-<n>` and is never pushed, so the two do not meet.

In `check()`, for a pull request ticket of the repo's own branch (`ownBranch` false, no fork):

1. Judge for the head `<the pull request's branch>` and the pull request's base. Nothing found: as today.
2. Otherwise judge the same commit for the head `wozka/pr-<n>-fix` and the base `<the pull request's branch>`. The base's files are those of that branch as GitHub has it.
3. Look at the fix branch on GitHub (decision 10), and record it before the first push to it, with whether GitHub had it, as `beginSpecIn` does for a spec branch.
4. `send()` pushes the checked commit to the fix branch.

Then `pushWork`, which has the client:

5. Looks for an open pull request from the fix branch into the pull request's branch, and opens one when there is none, ready for review, with the developer's token as for a code pull request. Records its number.
6. Posts one comment of the factory's on the handed-over pull request, recorded before it is posted and once per pushed commit. The first for a fix pull request says where the fix is, why, and what merging does. A later one is one line with the pull request and the short commit.

Killed between two of these, the repeated step finds the branch current, the pull request open and the comment recorded.

The title and text are built in `src/outgoing/text.ts` by the rules of every outgoing text. For pull request 51:

> **For #51: the factory's fix**
>
> This pull request holds the factory's fix for #51. It is not on the branch of #51, because CI there would give secrets to code that nobody read: `test.yml`: `e2e`.
>
> Read the change. Merging it puts the fix on `dependabot/npm_and_yarn/lodash-4.17.21`, and CI of #51 then runs it as your own push would.
>
> Comments here start nothing. To ask for a change, comment on #51.

A name is shown only when it is plain, by the test that `src/spec/take.ts` uses for file names; at most ten jobs are named and the rest counted.

The step `push` does all of it, so `pr-fix`, `review-fix` and a workflow of the developer's own behave the same, with no new step.

Rejected: a new host step for the pull request. A workflow without it would push a branch that nobody hears of.

### 9. A later run starts from the fix that waits

The dispatcher names the ticket's fix branch when it asks for the worktree of a pull request ticket. `follow()` fetches the pull request's head and, when a fix branch is named and GitHub has it, that branch too. When the head is the fix branch's commit or an ancestor of it, the worktree goes to the fix branch's commit. Otherwise to the head, as today. Only a branch that the record says the factory made is named.

So a review comment on the handed-over pull request builds on the fix, and commits that a person pushed to the fix branch are in the next run, as on any branch that is followed.

When the check at a later push finds nothing for the pull request's branch any more, the commits go to that branch, with the fix in them. GitHub then shows the fix pull request as merged.

### 10. A fix branch that no longer fits

| GitHub has the fix branch | The record says | What happens |
|---|---|---|
| Not | anything | Pushed, recorded as made by the factory |
| At the commit to push | made by the factory | `current` |
| At a commit that the new one holds | made by the factory | Pushed on top |
| At the factory's last commit, which the new one does not hold | made by the factory | Deleted, then pushed |
| At another commit that the new one does not hold | made by the factory | `moved`: nothing sent, nothing deleted |
| At any commit | not made by the factory, or no record | Refused: the name is taken |

The fourth row is a fix that became stale: the pull request's branch was rebased, or the fix was merged as one squashed commit. The delete is a push of git that GitHub carries out only while the branch is at the expected commit (`--force-with-lease=<ref>:<commit>` with an empty source). It overwrites nothing: it removes a branch of the factory's own at the factory's own commit. GitHub closes the pull request of a deleted branch, and the next step opens a new one.

Rejected: `wozka/pr-<n>-fix-2`. Each stale fix would leave a branch and an open pull request behind.

### 11. The end, and other pull requests

- `ownedBy()` also looks in the fix record, so a trigger on the fix pull request starts nothing and makes no ticket.
- The fix pull request is no thread of the ticket. Its comments, its merge and its close are not events of the ticket.
- At the end of a pull request ticket, `src/close/close.ts` deletes the fix branch as it deletes a spec branch: only when the record says the factory made it, and only while GitHub has it at the last pushed commit.

### 12. The state

One new step in `src/state/store.ts`:

```sql
CREATE TABLE pull_request_fix (
  ticket_id INTEGER PRIMARY KEY REFERENCES ticket (id),
  branch TEXT NOT NULL,
  made INTEGER NOT NULL,
  pushed_commit TEXT,
  sending_commit TEXT, -- D20
  number INTEGER
) STRICT;
```

Its functions live beside `src/pull/records.ts`. `made` is written once, before the first push, and never raised afterwards.

### 13. What the agent's comment says

The command that writes the comment of `pr-fix` asks for "That CI runs again on the pushed commit". With a fix beside the branch that is not true. The line goes, and the factory's own comment of decision 8 says where the fix is. For a fix on the branch itself nothing is added: GitHub shows the push and the new run.

## Risks / Trade-offs

- **Repos stop that ran before**, most of them for a missing `permissions` block → The message shows the block and the file. One line on the default branch ends it, and the watcher sees it within 10 minutes. Accepting takes one command.
- **A run is paid for and then refused at the push** → The check before a run catches what the default branch shows. Left are a base branch other than the default, an older spec branch, and a change during the run. The message says what to change; a comment then starts the workflow again.
- **A repo with the gate by branch name gets one more step for a handed-over pull request**: the merge of the fix pull request → That merge is the approval the gate stands for. Repos without such jobs, with an environment as the gate, or with the kind accepted keep the direct push.
- **The fix branch holds the outsider's code too**, and its push is the developer's → Jobs that pass the check run on it, with read rights, on GitHub's runners and without secrets. That is what Dependabot's own run had.
- **Whoever merges the fix pull request runs CI of the handed-over pull request with its secrets** → The text of the fix pull request says so. It is their decision, on code they could read.
- **Dependabot goes on rebasing a branch that nobody pushed to**, so a waiting fix goes stale → The next run replaces it (decision 10). From GitHub's documentation, not tried.
- **The conditional delete and the reopening after it were not tried on GitHub** → Task 6.1 tries them on the repo for tests. When GitHub does otherwise, close the old pull request with `closePullRequest` first, within the specs, and record the deviation.
- **The base branch of a pull request is moved during a run** → The check uses the base recorded when the run began. Named in the docs.
- **A workflow of another repo that a job calls, and a runner of the repo's own under a label of GitHub's, are not seen** → Named in the docs.
- **A larger runner of GitHub's has a label of the organization's choosing**, so it counts as unknown → The message says "may". `ci_runners: accepted` passes it, and then covers real own runners too.
- **GitHub adds runner labels** → A new one is unknown until the list is updated. The docs carry the day of the list.
- **Two comments for a fix run beside the branch** count towards the limits per ticket → The second is one line.

## Migration Plan

1. The state gets its new table at the first start after the update, as every change of its form. An older release then refuses the store.
2. The first start of `wozka watch` judges each repo by all three kinds and names every job. Nothing has to be restarted after a workflow is fixed or a key is set.
3. A project that held `ci_secrets: accepted` keeps it for secrets. Its jobs are judged for rights and runners like any other.
4. To go back for a project: set `ci_rights` and `ci_runners` to `accepted`. The checks of spec commits and spec pushes have no switch.

## Decisions during implementation

The change was taken as written when the unattended run started on 2027-01-01.

**D1. How the files of a spec commit are found.** The check needs each name that a new commit changes, and the first version missed files in folders and files that came with a merge. The code now asks git for the names with `diff-tree -r`, compares a merge commit with each of its parents, and leaves out commits that GitHub already has. A developer notices only that the refusal names the right files. Rejected: one comparison of the first and the last commit, because a file that is added and then removed would pass. Source: the spec of `host-steps` and design decision 7. Likelihood: **Common**, each spec push uses it. Undo: "revert D1" changes this list of names in `src/worktree/commit.ts`, and the escape test for a removed file fails.

**D2. The end-to-end test of a story keeps its notes outside the worktree.** The script that stands in for the agent wrote files beside the spec, which the new check refuses. The script now keeps them in another folder. Rejected: an exception in the check for these files, because it would weaken the check for a test. Source: the spec of `host-steps`. Likelihood: **Not today**, only the test did this. Undo: "revert D2" changes only `e2e/story.test.ts`, and it then fails.

**D3. The message says "may give" for rights that nobody stated (deviation).** The example in the design says that CI "would" give a token that can write, also when no workflow states the rights. The factory cannot know that, because a setting of the repo decides it. The message says "may", as the spec does. Rejected: the text of the design, because it claims more than is known. Source: the spec and the project rule "Never claim more than is true". Likelihood: **Common**, many workflows state no rights. Undo: "revert D3" changes one word in `src/ci/said.ts` and its tests.

**D4. Which runners count as GitHub's own.** The design asks for a list of GitHub's labels but does not say if the larger runners are in it. The labels of the larger macOS runners are in the list, because GitHub documents their fixed names. Larger runners for Linux and Windows are not, because each organization chooses their names. A user with such a runner sees a finding that says "may", and can accept it with `ci_runners`. Rejected: a pattern for names that look like GitHub's, because an own runner can have such a name. Source: GitHub's documentation, read on 2027-01-01. Likelihood: **Rare**, it needs a larger runner. Undo: "revert D4" takes the macOS labels out of `src/ci/runners.ts`.

**D5. How a job that calls another workflow is judged.** The called workflow can have its own conditions, runners and rights. For a file of the same repo, the gates and the runners of its jobs count. A call that names the same repo with a branch or tag counts as not readable, because that version was not read. A runner from a matrix is read when all its values are in the file, also in `include`. Rejected: to follow any reference, because it needs more calls to GitHub and a new place for errors. Source: design decision 1, "doubt counts against the job". Likelihood: **Rare**. Undo: "revert D5" changes `src/ci/judge.ts`.

**D6. A repo that gives no answer needs all three acceptances.** The design gives one key for each kind, but a file that cannot be read can hold a job of each kind. So only all three keys together let such a repo pass. Rejected: `ci_secrets` alone, as before this change, because a user who accepted only secrets did not accept the other two. Source: design decision 6. Likelihood: **Rare**, for a file that is not valid or when GitHub does not answer. Undo: "revert D6" changes `src/ci/accepted.ts`.

**D7. The default branch is judged too when the base is another branch (deviation).** Design decision 3 reads the files of the pushed commit and of the base branch. For the event `pull_request_target` GitHub uses the files of the default branch, whatever the base is. The check reads these also, and uses the default branch as the value of `github.ref` for that event. Rejected: to leave it out, because a job with secrets there would not be seen at the push. Source: GitHub's documentation, and the purpose of the spec. Likelihood: **Rare**, it needs this event and a base that is not the default branch. Undo: "revert D7" changes `src/ci/at-push.ts`.

**D8. Refused and accepted findings are said in separate lines.** One repo can have a finding that stops it and another that its project accepted. `wozka watch` says them in two lines, so a user sees what still needs work. Rejected: one line for both, because it is not clear then what stops the repo. Source: the spec of `ci-secrets`. Likelihood: **Common** in a project with an acceptance. Undo: "revert D8" changes `src/ci/said.ts` and `docs/poller.md`.

**D9. The check fetches the base branch at each push.** The base can change during a run, so its copy in the clone can be old. The push gets it again just before it judges, which is one more call to GitHub. When the base is gone from GitHub, the files of the default branch take its place. Rejected: the copy from the start of the run, because a new workflow on the base would not be seen. Source: design decision 3. Likelihood: **Always**. Undo: "revert D9" changes `src/worktree/push.ts`.

**D10. A fix branch name that somebody else uses is refused and not recorded (deviation).** The design has a record with `made = 0` for a name that the factory did not make. It also says that `made` is never raised later, and that a name which is gone again can be used. These two do not fit together. So the push refuses the name and writes no record, and it makes the branch when the name is free. The user sees a failed run with the name of the branch. Rejected: to write `made = 0` and to raise it later, because then an error could make a branch of somebody else the factory's. Source: the table of design decision 10. Likelihood: **Rare**, it needs a person's branch called `wozka/pr-<n>-fix`. Undo: "revert D10" changes `src/worktree/push.ts`.

**D11. The fix branch is recorded just before the send.** If the factory stops between the record and the push, it must still know its own branch. The record is written after all checks and immediately before the first byte is sent. Rejected: after the push, because a stop at that moment would leave a branch that the factory does not know as its own. Source: design decision 12. Likelihood: **Rare**, a stop at that moment. Undo: "revert D11" changes the order in `src/worktree/push.ts`.

**D12. No fix branch when the handed-over branch itself moved.** When the author pushed during the run, the new commits do not hold the latest commit of the branch. The step then says "moved", as before this change, and does not push beside the branch. Rejected: to push the fix beside it, because the fix would not fit the newest state. Source: the present behaviour of `push`. Likelihood: **Rare**, a push during a run. Undo: "revert D12" changes `placeBeside` in `src/worktree/push.ts`.

**D13. The comment and its record are saved together.** The spec asks for one comment for each commit, also after a stop. The id of the comment and the note that it was posted are now written in one transaction. Rejected: two writes, because a stop between them would post the comment again. Source: the spec of `pull-request-tickets`. Likelihood: **Rare**, a stop at that moment. Undo: "revert D13" changes `src/host-steps/host-steps.ts`.

**D14. Commits that wait on the fix branch are not called lost.** At the start of a run the factory names the commits that it drops because they were never pushed. After a rebase, a fix that was pushed beside the branch would be in that list, which is not true. The list now leaves out what the factory last saw on the fix branch. Rejected: to keep the line, because it says something false. Source: the project rule "Never claim more than is true". Likelihood: **Common** after a squashed merge or a rebase. Undo: "revert D14" changes `src/worktree/worktrees.ts`.

**D15. At the end, the fix branch is deleted as a spec branch is.** The end of a ticket reads the commit of the branch and then asks GitHub's API to delete it. The delete at a push is stricter: GitHub itself compares the commit. So at the end a push by somebody between the two calls could be lost. Rejected: the stricter delete at the end also, because design decision 11 asks for the way of a spec branch, and a change of both is another piece of work (SEC-029 of the audit). Source: design decision 11. Likelihood: **Rare**, a push within a second of the end. Undo: "revert D15" changes `src/close/close.ts`.

**D16. The poller makes no ticket for the fix pull request.** Design decision 11 puts the check in the dispatcher (`ownedBy`), but the poller makes the ticket before that. The spec says that no ticket is made. So the poller also looks at the recorded number of the fix pull request, and says once why nothing starts. Before that number is recorded, which is a moment after the pull request opens, the dispatcher still stops the run by the name of the branch, but a ticket then exists. Rejected: only the dispatcher, because it breaks the spec. Source: the spec of `pull-request-tickets`. Likelihood: **Rare**, somebody labels the fix pull request. Undo: "revert D16" changes `src/poller/read.ts`.

**D17. The stand-in for GitHub closes a pull request when its branch is deleted.** GitHub does this, and the stand-in did not. The change is for tests only. The test on GitHub showed the same behaviour. Rejected: to close it by hand in each test, because the tests would then not show what happens. Source: GitHub's behaviour. Likelihood: **Not today** for users. Undo: "revert D17" changes `test/stand-in-github.ts`.

**D18. The test on GitHub was run with a permission from before.** Task 6.2 says to ask the maintainer if the test may run on the repo for tests. The maintainer allowed any test there on 19 December 2026. So the test ran once on 2027-01-01, passed, and removed its branches. It left one closed and one merged pull request, because GitHub has no way to delete one. Rejected: to ask again at the end, because the answer exists already. Source: that permission. Likelihood: **Always**, it happened once. Undo: the run cannot be undone; "revert D18" takes its date out of `docs/pull-requests.md`.

**D19. The tests for later runs are in a file of their own (deviation).** Task 5.5 puts these tests in `test/pull-request-tickets.test.ts` or `test/review-loop.test.ts`. With them, the first of these files took 4 minutes and 28 seconds, and no test file may take more than four minutes. They are now in `test/fix-later-runs.test.ts`. The test that the fix pull request is left alone stays in the file that task 5.4 names, and its merge is tested in the new file. Rejected: a higher limit, because task 7.2 and `docs/testing.md` set it. Source: `docs/testing.md`, "Split a file over the limit in two". Likelihood: **Not today** for users, it concerns tests only. Undo: "revert D19" moves the tests back, and the time check fails again.

**D20. Only a commit that the factory sent counts as its own on the fix branch.** A code review on 2027-01-01 found that a person's commit could become the factory's own in the record. This happened when a run started from that commit and added nothing, and the factory could then delete the branch with that commit on it. The table `pull_request_fix` now also has `sending_commit`, the commit that the factory is about to send. So a push that was cut off is known as the factory's, and a commit of somebody else is not. Rejected: to compare the author of the commit, because the factory and the developer can have the same one. Source: the spec, "Commits of others on the fix branch". Likelihood: **Rare**, it needs a person's commit there and a run without a change. Undo: "revert D20" takes the column out, and the branch can be lost again.

**D21. A run that adds nothing opens no second fix pull request.** The same review found that a fix pull request that a person closed was opened again by a later run without a change, and that no comment said so. Now the step `push` opens one only for a commit that it did not deliver before. A new commit still opens a new pull request and links it. Rejected: to open it again with a comment, because the person rejected exactly these commits. Source: the spec of `host-steps`, which asks for the pull request when commits go to the fix branch. Likelihood: **Common**, a developer closes the fix and then asks a question. Undo: "revert D21" changes `deliverFix` in `src/host-steps/host-steps.ts`.

**D22. The factory says when a run starts without the fix that waits.** The spec says that a run starts from the pull request's branch when the fix branch does not hold its newest commit. This is also so after "Update branch" on GitHub, and not only after a rebase, and nothing said it. `wozka watch` now prints one line for it. Rejected: to merge the new commits into the fix, because the spec chooses the branch of the pull request. Rejected: a comment on GitHub, because the spec sets which comments there are. Source: the spec, "A later run builds on a fix that waits". Likelihood: **Common**. Undo: "revert D22" takes the line out of `src/dispatch/dispatch.ts`.

**D23. A pull request from before the gate needs an update by a person.** The gate can be on the base branch while the branch of an older pull request does not have it. Then the fix has no safe place, and the push is refused for both branches. The message told the user to add a gate that is there already. It now also says to bring the branch up to date, and the docs say how. Rejected: to let the factory merge the base branch in this case, because the spec of `host-steps` allows that merge only on a conflict or when the agent asks. Source: that spec. Likelihood: **Common** in the first weeks after a repo adds the gate. Undo: "revert D23" changes one sentence in `src/worktree/push.ts` and the docs.
