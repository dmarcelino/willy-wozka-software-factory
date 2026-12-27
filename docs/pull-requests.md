# Pull requests the factory did not open

You can hand the factory a pull request it did not open, such as one from Dependabot, with the same trigger as an issue: the label, and in the mode `label+assignee` also the assignment to you ([configuration.md](configuration.md)). Handing it over allows the factory to push to its branch. If its CI is red, the factory fixes it. If its CI is green, the factory tests the change and comments with what it tested, its findings and a verdict. It never merges: you do.

The code is in `src/pull/` and `src/dispatch/dispatch.ts`; reading CI is in `src/github/ci.ts`. The workflows and their commands are in `src/engine/built-in.ts` ([workflows.md](workflows.md#pull-requests-the-factory-did-not-open)). The tests are in `test/pull-request-tickets.test.ts`, `test/ci-results.test.ts`, `test/dispatch-events.test.ts` ("a pull request ticket"), `test/ticket-close-story.test.ts` and, with the real Archon, `e2e/pull-request.test.ts`.

## A pull request is a ticket

A triggered pull request is a ticket of its own: the pull request is its issue. It is not triaged. At the next pass the dispatcher reads the pull request and the CI of its head commit, and decides in this order ([poller.md](poller.md#runs)):

1. **Closed or merged:** nothing starts. Its close ends the ticket.
2. **A pull request of the factory's,** opened for another ticket, or from the branch of another ticket: nothing starts. `wozka watch` says so once, and its events wait.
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

For red CI of a pull request whose branch is in the repo itself. Its agent reads `.wozka/in/ci.json`: each check, and for those that are red their summary and the end of their job's log, marked as data from CI and cut to a size ([workflows.md](workflows.md#pull-requests-the-factory-did-not-open)). It fixes the cause and runs the tests in the sandbox. The factory commits, pushes to the pull request's own branch, never by force, and posts one comment: what failed, what changed, what was tested, and that CI runs again. The ticket moves to `review`.

- **The base branch is merged only when the work needs it.** The first `update` merges the latest base branch only when the factory's own trial merge (`git merge-tree`) finds a conflict. After the fix, `update --if-asked` merges it when the agent asked for it in `.wozka/out/update.json`, because a failure comes from an outdated base. That file names a reason and nothing else: only the recorded base branch is ever merged. Otherwise the branch keeps its history as its author left it.
- **Nothing to change.** When the failure does not come from the change, such as a check that fails on the base branch too, nothing is pushed, and the comment says why.
- **CI is not watched afterwards.** If CI is red again after the push, nothing starts by itself. A comment from someone who can start work starts the next fix, through the [review loop](review.md#a-pull-request-ticket).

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

Each run starts from the latest commit of the pull request's branch as GitHub has it then, also when its author rebased it. Commits of an earlier run that were never pushed, such as those of a run whose push failed, are dropped, and `wozka watch` names them. Files an earlier run left without committing them are removed. A run that is continued after a stop keeps its own commits. Where the branch moved during a run, the push changes nothing, and the run fails with its comment. The factory never deletes the branch, also not after a merge (`test/worktree.test.ts`, `test/ticket-close.test.ts`).

The base branch is not followed. The worktree keeps the base branch it was made from. When someone moves the pull request to another base branch on GitHub, the next run does not start: `wozka watch` says so once, the events wait, and the run starts once the base is moved back (`test/pull-request-tickets.test.ts`, "moved to another base branch after the verdict").

## The instruction files come from the base branch

A pull request can change the files that tell an agent what to do. During each agent step of a pull request ticket, the files `AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md`, `CLAUDE.local.md` and `WOZKA.md` at any depth, and `.claude/`, `.codex/`, `.agents/` and `.mcp.json` at the root, hold what the base branch holds, and are missing where it has none. The host swaps them while the sandbox is stopped, and puts the branch's versions back afterwards, from its own git ([sandboxes.md](sandboxes.md#instruction-files-of-a-pull-request)). They are the same for a step of Claude Code and one of Codex, because a link in `.claude/skills/` can lead into `.agents/`. So a hook, a server or an instruction that the pull request adds in these files is not there for the agent (`test/pull-instructions.test.ts`); the agent still reviews those changes in the diff, like any other change. What an agent changes in them is not kept, and `wozka watch` says so.

## Dependabot, and CI with secrets

**Each push of the factory runs the repo's CI with its secrets, before anybody has read the code.** That holds for every ticket and not only here: [github.md](github.md#secrets-in-ci) has a gate for it, and `wozka watch` starts nothing in a repo without one. That gate looks for branches that begin with `wozka/`, so it does not hold for the branch of a pull request you hand over. Look at what such a pull request would run in CI before you hand it over.

A push by the factory to a Dependabot branch is a push by your account. GitHub then runs the repo's workflows for it with the repo's secrets, where Dependabot's own runs get none (red team finding 1). The factory refuses changes to `.github/workflows/` as for any ticket, but the gate that keeps secrets from such runs is the repo's to add: a required approval for workflows on Dependabot's branches, or workflows that do not use secrets on `pull_request`. The factory does not add it.

Once someone else pushed to its branch, Dependabot stops rebasing it. `@dependabot recreate` from a person brings it back, and drops the factory's commits; the next run follows the branch as it is then.

What Dependabot does after a push of the factory's was not tried: the repo for the tests with GitHub has no Dependabot. What this section says of Dependabot is from GitHub's documentation.

## The rights

Reading CI uses the repo's own token, and only read rights. On a public repo it needs no new right. On a private repo the token needs, besides the rights for the issues and pull requests the factory already asks for, the read rights of [github.md](github.md#reading-ci). They are optional: without them, issues are worked on as before, and a triggered pull request gets the one comment that its CI cannot be read, naming the rights.

## The end

A merge of the pull request, or a close without a merge, ends the ticket in any stage, also while the factory waits for its CI. There is no start over, no comment, and the branch stays ([review.md](review.md#a-pull-request-ticket)).
