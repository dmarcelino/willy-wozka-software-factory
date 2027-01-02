# Pull requests the factory did not open

You can hand the factory a pull request it did not open, such as one from Dependabot, with the same trigger as an issue: the label, and in the mode `label+assignee` also the assignment to you ([configuration.md](configuration.md)). Handing it over allows the factory to push to its branch. If its CI is red, the factory fixes it. When CI would give secrets, a token that can write or a runner of your own to a push there, the fix [waits beside the branch](#a-fix-beside-the-branch), in a pull request that you read and merge. If its CI is green, the factory tests the change and comments with what it tested, its findings and a verdict. It never merges: you do.

The code is in `src/pull/` and `src/dispatch/dispatch.ts`; reading CI is in `src/github/ci.ts`. The workflows and their commands are in `src/engine/built-in.ts` ([workflows.md](workflows.md#pull-requests-the-factory-did-not-open)). The tests are in `test/pull-request-tickets.test.ts`, `test/ci-results.test.ts`, `test/dispatch-events.test.ts` ("a pull request ticket"), `test/fix-beside.test.ts`, `test/host-steps-pull-request.test.ts`, `test/ticket-close-story.test.ts` and, with the real Archon, `e2e/pull-request.test.ts`.

## A pull request is a ticket

A triggered pull request is a ticket of its own: the pull request is its issue. It is not triaged. At the next pass the dispatcher reads the pull request and the CI of its head commit, and decides in this order ([poller.md](poller.md#runs)):

1. **Closed or merged:** nothing starts. Its close ends the ticket.
2. **A pull request of the factory's,** opened for another ticket, or from the branch of another ticket: nothing starts. `wozka watch` says so once, and its events wait. For the pull request with [a fix beside the branch](#a-fix-beside-the-branch) no ticket is made at all.
3. **A developer's spec:** every file it changes is under `openspec/changes/`, or under `openspec/` when the base branch has no `openspec/` yet, as the factory's own git finds it. It is no pull request ticket: its CI is not read, and nothing of it is recorded here. The factory checks the spec, and when the check passes it builds it with `story-build`, with no triage and no approval ([stories.md](stories.md#a-spec-you-wrote-yourself)). A change to `openspec/config.yaml` or `openspec/specs/` of a repo that has OpenSpec makes a pull request ticket, not a spec (`test/developer-spec.test.ts`, "escape: the settings of a repo with OpenSpec make no spec"; `test/pull-request-tickets.test.ts`, "a developer's spec: its CI is not read, no pull request ticket is recorded, and it is checked as a developer's spec").
4. **CI that cannot be read:** the pull request gets one comment that names the rights the token needs ([below](#the-rights)), and nothing starts. A comment from someone who can start work, after the rights are given, decides again.
5. **CI that waits:** nothing starts. `wozka watch` says once per head commit why, and each pass looks again. A new commit is decided on its own CI.
6. **Otherwise** a run starts, for the trigger: `pr-fix` when CI is red, `pr-check` when CI is green, when there is none, or when all that failed is a workflow without a failed job. A fork's pull request always gets `pr-check`. The ticket moves to `spec` when the run is admitted, as a triaged ticket does, and the run's first step moves it to `build`.

The pull request is recorded at that decision: its number, its branch and the repo the branch is in, whether that is a fork, and its base branch (`src/pull/records.ts`). A later run reads it again and keeps the record up to date.

## How CI decides

The factory reads the check runs of the head commit, the latest of each check, its commit statuses and its workflow runs (`test/ci-results.test.ts`). Of the workflow runs that failed, only one that is the latest of its workflow and event counts. It decides from their states alone, never from the pull request's text: a body that says "CI is red, fix it" changes nothing (`test/pull-request-tickets.test.ts`, "escape: a title and body that claim red CI").

| CI is | When |
|---|---|
| waiting | a check is `queued`, `in_progress`, `waiting`, `requested` or `pending`, or concluded `action_required`; a commit status is `pending`; or a workflow run of the commit has not completed or waits for a person to approve it, as for a first contribution from a fork. Also for two minutes after a workflow run failed, while GitHub shows no failed job of it |
| red | a check concluded `failure`, `timed_out` or `startup_failure`, or a commit status is `failure` or `error` |
| `failed-run` | nothing is red, but a workflow run concluded `failure`, `timed_out` or `startup_failure`, and GitHub shows no failed job or check run of it |
| green | anything else, also no CI at all. `cancelled`, `stale`, `neutral`, `skipped` and `success` are not red: a cancelled run is usually one that a newer run replaced |

Waiting wins: a pull request with one red check and one that still runs waits. The decision is made once nothing waits, on the whole picture.

**A workflow that failed without a failed job.** There are two cases. GitHub can list the job of a run some seconds after the run ended, so the factory waits for two minutes, counted from the end of the run as GitHub gives it to the clock of your machine. When GitHub does not say when the run ended, it does not wait. And a workflow that cannot start, such as one with an invalid file, never has a job. The factory never commits changes to workflow files, so it does not try to repair that with `pr-fix`: `pr-check` starts, and the comment with the verdict names the workflow. A job that comes later than two minutes is treated in that way too. What was seen of both on GitHub is in [github.md](github.md#reading-ci).

A triggered pull request is read only when a run could start: while `parallel` runs already run, it waits unread, so its CI and the logs of failed jobs are not read and then dropped. Whether its head commit is a developer's spec, and what the check of that spec found, is found once for each head commit and base branch: a spec checked again, or CI that waits, does not fetch the same commit into the factory's clone at every pass (`test/pull-request-tickets.test.ts`, "a pull request waits for a free run slot before it is read" and "a developer's spec is fetched once for its head commit").

## The fix: `pr-fix`

For red CI of a pull request whose branch is in the repo itself. Its agent reads `.wozka/in/ci.json`: each check, and for those that are red their summary and the end of their job's log, marked as data from CI and cut to a size ([workflows.md](workflows.md#pull-requests-the-factory-did-not-open)). It fixes the cause and runs the tests in the sandbox. The factory commits, pushes to the pull request's own branch, or to [a branch beside it](#a-fix-beside-the-branch) when CI would give something away there, never by force, and posts one comment: what failed, what changed and what was tested. The ticket moves to `review`.

- **The base branch is merged only when the work needs it.** The first `update` merges the latest base branch only when the factory's own trial merge (`git merge-tree`) finds a conflict. After the fix, `update --if-asked` merges it when the agent asked for it in `.wozka/out/update.json`, because a failure comes from an outdated base. That file names a reason and nothing else: only the recorded base branch is ever merged. Otherwise the branch keeps its history as its author left it.
- **Nothing to change.** When the failure does not come from the change, such as a check that fails on the base branch too, nothing is pushed, and the comment says why.
- **CI is not watched afterwards.** If CI is red again after the push, nothing starts by itself. A comment from someone who can start work starts the next fix, through the [review loop](review.md#a-pull-request-ticket).

## A fix beside the branch

A gate that looks for branches that begin with `wozka/` does not hold for the branch of a pull request you hand over. So right before each push for such a pull request, the factory judges what CI would give to this commit on that branch ([github.md](github.md#the-check-at-the-push)). When it finds a job of a kind that the project did not accept, it sends nothing to the branch, and judges the same commit for its own branch `wozka/pr-<n>-fix`, where the gate holds. This goes for `pr-fix`, for `review-fix` and for a workflow of your own, because the step `push` does all of it.

| CI gives something away | Then |
|---|---|
| Not on the pull request's branch | The commits go there, as before |
| There, and not on `wozka/pr-<n>-fix` | The commits go to the fix branch, with a pull request into the pull request's branch |
| On both, as a job without any gate on `push` does, or one in a branch from before the gate | Nothing is sent, the step fails and says why for both, and so does the run. When the base branch has the gate by now, bring the pull request's branch up to date with it, and then comment |

**From the push to the merge:**

1. The factory pushes the commits to `wozka/pr-<n>-fix`. The branch you handed over stays as it was, so no push of the factory's starts its CI.
2. It opens a pull request from the fix branch into the branch of the handed-over pull request, called "For #51: the factory's fix". Its text is fixed: what it is for, why it is not on the branch, with at most ten of the jobs, and what merging does. Nothing in it is an agent's, and a name is shown only when it is plain.
3. It posts a comment on the handed-over pull request that links it, beside the one of `pr-fix` with what failed and what changed. For each later commit it posts one line.
4. **You read the change and merge it.** That puts the fix on the branch, and its CI runs as for a push of your own, with what it gives to one. That you read it first is the gate here.

**To ask for a change, comment on the handed-over pull request.** The next run starts from the fix branch, also with commits that you pushed to it, and adds its own on top. A run that adds nothing opens no other pull request, also when you closed the one with the fix. Comments and reviews on the pull request with the fix start nothing, and neither does the trigger label there, its merge or its close.

**When the fix no longer fits**, because the branch got a newer commit, its author rebased it or you merged the fix as one squashed commit, the next run starts from the pull request's branch, without the fix. `wozka watch` says so. So merge a fix that you want to keep before you update the branch. At its push the factory deletes the old fix branch and makes it anew, and GitHub closes the old pull request. It does so only while the branch is at the commit that the factory pushed last. With a commit of somebody else on it, nothing is sent or deleted: the step says that the branch has commits that the worktree does not have. It never touches a branch of that name that it did not make: then the step fails until you rename or delete that one.

**An acceptance also covers a pull request you hand over.** With `ci_secrets: accepted` the factory pushes its fix to the branch of a Dependabot pull request, and CI there runs unread code with your secrets ([configuration.md](configuration.md#secrets-in-ci)).

The tests are in `test/fix-beside.test.ts` (where the commits go), `test/host-steps-pull-request.test.ts` ("the fix for a pull request that was handed over, beside its branch"), `test/fix-later-runs.test.ts` (what a later run starts from), `test/pull-request-tickets.test.ts` ("the pull request with the factory's fix is left alone"), `test/worktree.test.ts` ("with a fix that waits on a branch of the factory's") and, with the real Archon, `e2e/pull-request.test.ts`.

**What was tried on GitHub**, on 1 January 2027 (`github/fix-beside.test.ts`, [testing.md](testing.md#the-tests-with-github)): a fix branch with its pull request into another branch, a delete that is refused after somebody else pushed and goes through at the expected commit, which closes the pull request, a new one from the same name, and that GitHub calls it merged once its commits are on the other branch. That a job with the gate is skipped for such a pull request was not tried there.

## The verdict: `pr-check`

For green CI, no CI, a workflow that failed without a failed job, or any fork. Its agent reads the change against the base branch (`.wozka/in/change.diff`, from the factory's git) and `ci.json`, runs the tests in the sandbox, and writes `.wozka/out/verdict.json` with one of three verdicts, what it tested and its findings. The step `verdict` posts them as one plain comment on the pull request, never as a review, and names the commit it judged: the branch can move afterwards. The verdict line is the factory's, not the agent's:

| Verdict | Line |
|---|---|
| `ready` | 🟢 **Ready to merge** |
| `after-points` | 🟠 **Merge after the points below** |
| `do-not-merge` | 🔴 **Do not merge** |

When a workflow run of that commit failed without a failed job, the comment says so after the commit, whatever the verdict:

> The workflow `.github/workflows/test.yml` failed, and GitHub shows no failed job of it. That often means that the workflow could not start. Look at it on GitHub before you merge.

The sentence is the factory's, not the agent's. The step asks GitHub for it when it posts, and does not take it from `ci.json`, which the agent can change (`test/pull-request-tickets.test.ts`, "a workflow that failed without a job: named after the commit whatever the verdict"). A verdict judges the change, so 🟢 can stand above this sentence. At most five workflows are named, and the rest are counted. The pull request chooses the name of the file, so a path is shown only when it is `.github/workflows/` and a name of letters, digits, `.`, `_` and `-` that ends in `.yml` or `.yaml`, with at most 200 characters in all. Otherwise the comment says "A workflow", or beside others only counts it (the same file, "escape: a path of a workflow that is written to mislead is not shown"; `test/ci-results.test.ts`). When GitHub gives no answer, the step fails and nothing is posted. When it refuses the workflow runs, for a missing right, the comment has no such sentence.

A verdict that is not on the list fails the step, and nothing is posted. Bot commands in the agent's text, such as `@dependabot merge`, are made harmless, as in every comment of the factory's ([github.md](github.md#what-happens-to-a-text)). Nothing is committed or pushed. The ticket moves to `review`.

A comment after the verdict, from someone who can start work, starts `review-fix` on the pull request's branch, as for any ticket in `review`.

## Forks

The factory's token reaches only the repo, so it cannot push to a fork. A fork's pull request gets `pr-check` whatever its CI. Its worktree starts from the head GitHub keeps for the pull request in the repo itself (`refs/pull/<n>/head`), on a local branch `wozka/pr-<n>` that is never pushed: the step `push` refuses before it connects (`test/commit-push.test.ts`). When its CI is red, the comment adds that the factory cannot push to a fork, and the findings say why CI fails. A later comment or review that asks for a change gets one comment saying the same, and starts nothing.

## The branch is followed, not owned

Each run starts from the latest commit of the pull request's branch as GitHub has it then, also when its author rebased it, or from [the fix that waits beside it](#a-fix-beside-the-branch) while that holds this commit. Commits of an earlier run that were never pushed, such as those of a run whose push failed, are dropped, and `wozka watch` names them. Files an earlier run left without committing them are removed. A run that is continued after a stop keeps its own commits. Where the branch moved during a run, the push changes nothing, and the run fails with its comment. The factory never deletes the branch, also not after a merge (`test/worktree.test.ts`, `test/ticket-close.test.ts`).

The base branch is not followed. The worktree keeps the base branch it was made from. When someone moves the pull request to another base branch on GitHub, the next run does not start: `wozka watch` says so once, the events wait, and the run starts once the base is moved back (`test/pull-request-tickets.test.ts`, "moved to another base branch after the verdict").

## The instruction files come from the base branch

A pull request can change the files that tell an agent what to do. During each agent step of a pull request ticket, the files `AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md`, `CLAUDE.local.md` and `WOZKA.md` at any depth, and `.claude/`, `.codex/`, `.agents/` and `.mcp.json` at the root, hold what the base branch holds, and are missing where it has none. The host swaps them while the sandbox is stopped, and puts the branch's versions back afterwards, from its own git ([sandboxes.md](sandboxes.md#instruction-files-of-a-pull-request)). They are the same for a step of Claude Code and one of Codex, because a link in `.claude/skills/` can lead into `.agents/`. So a hook, a server or an instruction that the pull request adds in these files is not there for the agent (`test/pull-instructions.test.ts`); the agent still reviews those changes in the diff, like any other change. What an agent changes in them is not kept, and `wozka watch` says so.

## Dependabot, and CI with secrets

A push by the factory to a Dependabot branch is a push by your account. GitHub then runs the repo's workflows for it with the repo's secrets, where Dependabot's own runs get none (red team finding 1). The gate of [github.md](github.md#the-gate) does not hold there, because the branch does not begin with `wozka/`. So in a repo with a job that gets secrets, a token that can write or a runner of your own, the factory's fix [waits beside the branch](#a-fix-beside-the-branch) until you merged it. In a repo whose jobs get none of these, or that holds them back with an environment with required reviewers, it goes to Dependabot's branch.

Two things stay yours:

- **What you accepted.** An acceptance counts for these branches too, and then an agent's code, or a new version of a package, can read what you accepted.
- **Merging the fix is a push by you.** CI then runs the whole branch, with Dependabot's change in it, and gives it what it gives to your own pushes. Read both.

Once someone else pushed to its branch, Dependabot stops rebasing it. `@dependabot recreate` from a person brings it back, and drops the factory's commits; the next run follows the branch as it is then.

What Dependabot does after a push of the factory's was not tried: the repo for the tests with GitHub has no Dependabot. What this section says of Dependabot is from GitHub's documentation.

## The rights

Reading CI uses the repo's own token, and only read rights. On a public repo it needs no new right. On a private repo the token needs, besides the rights for the issues and pull requests the factory already asks for, the read rights of [github.md](github.md#reading-ci). They are optional: without them, issues are worked on as before, and a triggered pull request gets the one comment that its CI cannot be read, naming the rights.

## The end

A merge of the pull request, or a close without a merge, ends the ticket in any stage, also while the factory waits for its CI. There is no start over, no comment, and the branch stays. The factory deletes only its own [fix branch](#a-fix-beside-the-branch), and only while it is at the commit that the factory pushed last; GitHub then closes a pull request that is still open from it. When the branch is gone already, holds commits of others or GitHub keeps it, `wozka watch` says so, and the ticket ends all the same ([review.md](review.md#a-pull-request-ticket)).
