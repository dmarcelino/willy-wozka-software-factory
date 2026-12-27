# Design

## Context

- `readCi` in `src/github/ci.ts` reads the workflow runs of a commit, then its check runs. When GitHub refuses those, as on every private repo with a fine-grained token, it reads the jobs of each run in their place.
- `ciStateOf` in `src/pull/ci-state.ts` looks at a workflow run only for whether it still runs or waits for a person. Its conclusion is not used. The red ones are looked for in the check runs and the statuses.
- `decidePull` in `src/pull/decide.ts` is asked at each pass, every 30 seconds unless the machine configuration says otherwise. `waiting` starts nothing and leaves the events new.
- `.wozka/in/ci.json` is in the worktree, so what runs in the sandbox can change it. The step `verdict` runs later, in a process of its own, and today reads no CI.

**Seen on 26 December 2026**, read only:

| What | Result |
|---|---|
| 11 runs of one workflow with one job, on the private repo for tests | In 3, all of them skipped, the job's `created_at` was 7 to 9 seconds after the run's `updated_at`. In the other 8 it was earlier or the same |
| 6 runs with `startup_failure` and 1 with `failure`, on two public repos | No job, and no check run in the run's suite. For the one with `failure`, `name` was the path of the file |
| Fields of a run | `workflow_id`, `event`, `path`, `check_suite_id`, `updated_at` |

Not seen: whether check runs come late too, and how long the delay can get. `created_at` need not be the moment from which GitHub lists the job; the test of `gate-ci-secrets` did find no job for a run that had ended.

## Goals / Non-Goals

**Goals:**
- One place that finds these runs, used by the decision, by `ci.json` and by the comment.
- What the comment says does not depend on what the agent did.

**Non-Goals:**
- A commit whose CI GitHub has not created yet. It has no run at all, and still counts as "no CI".
- Finding out why a workflow did not start. GitHub's API gives no text for it that was found; the page of the run shows it.
- Repairing workflow files. The factory never commits them.
- The gate test and `ci-secrets`, which read other things.

## Decisions

### 1. `readCi` finds the runs, and matches them to jobs before it drops any

`CiRead` gets `failedRuns`: for each run its `id`, `name`, `path`, `conclusion` and `endedAt`, from `updated_at`. A run is in it when:

1. it is the latest, by `id`, of its `workflow_id` and `event` among the runs of the commit;
2. it is `completed` with a conclusion in `RED_CONCLUSIONS`;
3. no red job of it was read. Where jobs were read, they were read for this run. Where check runs were read, they belong to it when their `check_suite.id` is the run's `check_suite_id`.

Point 3 uses the check runs before `latest` keeps one per name. Otherwise a failed check that a run for another event replaced would make its own run look as if it had no failed job.

A run without a `workflow_id` stands for itself. A run without a `check_suite_id` is matched to no check run, so it is named. That errs on the side of telling.

Rejected: calling every failed run red. It is one line, but starts `pr-fix` for what the factory cannot repair, which the maintainer decided against. Rejected: asking for the jobs of each failed run also when check runs were read. It costs a request for each, and in the runs that were looked at the check runs said the same.

### 2. The state

`ciStateOf` gets the time as an argument, with the present as its default, so that tests need no clock. In this order:

| Found | State |
|---|---|
| Something runs or waits | `waiting`, as today |
| A failed run without a failed job that ended less than two minutes ago | `waiting`, not for a person |
| A red check run or status | `red` |
| A failed run without a failed job | `failed-run`, new |
| Otherwise | `green` |

The second row is before `red` for the reason that waiting wins today: the decision is made on the whole picture. The agent of `pr-fix` then gets the log of the late job too.

A time that is missing or cannot be read does not wait: a CI that waits for good would never be decided. A run is then told as failed, never as green. The time is GitHub's and the clock is the machine's. A clock that is minutes ahead shortens the wait, and one that is behind makes it longer by as much.

`decidePull` takes `pr-fix` for `red` and `pr-check` for the rest, so `failed-run` needs no row there. The line of `wozka watch` for CI that waits says "has not finished", which is not true for a run that just ended. It becomes: "its CI has not finished, or ended a moment ago and GitHub may not list all its jobs yet".

### 3. What the agent gets

`ci.json` lists each of `failedRuns` among `checks`, with `kind: "workflow"`, its name, `status: "completed"` and its conclusion. `state` is `failed-run` when nothing else is red. The name is data from CI, as the names of checks are.

The text about `ci.json` that the built-in commands for pull requests share says what the kind means: the workflow failed and no failed job was found, often because its file is not valid; the factory does not commit changes in `.github/workflows/`, so say what is wrong in place of changing it. `pr-check` is told to look for the cause, as for red CI.

### 4. The comment asks GitHub again

The step `verdict` reads the failed runs of the commit it names, through the same function, and passes them to `verdictText`. After the commit comes:

> The workflow `.github/workflows/test.yml` failed, and GitHub shows no failed job of it. That often means that the workflow could not start. Look at it on GitHub before you merge.

Several are named in one sentence, at most five, and then "and 3 more". There is no wait of two minutes here: the sentence says what GitHub shows at that moment, and is true then too.

When GitHub refuses the workflow runs, the comment has no such sentence, and `ci.json` has the note it has today. That note also says from now on that a workflow which failed without a job is not seen. When GitHub gives no answer, the step fails before it posts, as with its other requests.

Rejected: reading `ci.json`, which the agent can change. Rejected: keeping the runs in the database when the run is admitted. It needs a new version of the database for one sentence, and would be older than the comment.

### 5. The path, and not the name

The name of a workflow is free text from the pull request, and the comment is the factory's. So the comment shows the path, and only when it matches `^\.github/workflows/[A-Za-z0-9._-]+\.ya?ml$` and has at most 200 characters. Otherwise it says "A workflow". The whole comment still goes through the rules for outgoing text.

## Risks / Trade-offs

- **Jobs that come later than two minutes** → The run counts as failed without a failed job: `pr-check` starts in place of `pr-fix`, and the comment names the workflow. It is not called green.
- **A repeated step whose CI changed in between** → A step finds its earlier comment by its text. When the factory was killed after GitHub took the comment, and a workflow was run again before the step is repeated, the sentence differs and a second comment is posted. Accepted: both are true for their time, and it needs both events in the same moment.
- **A verdict 🟢 above a sentence about a failure** → The verdict judges the change, and the maintainer chose to tell and not to block. The sentence asks to look before the merge.
- **A workflow that always fails to start, such as one broken on the base branch** → Each verdict in that repo names it, until somebody repairs it. That is wanted.
- **More check runs than were read** → A failed one can be among the rest. The run is then named, although it has a failed job that the factory did not see. Before this change such a CI was green.

## Decisions during implementation

Made in the unattended run of 26 December 2026.

**D1. The step `verdict` asks GitHub only what it needs.** Design decision 4 says that the step reads the failed runs "through the same function" as the rest, and the proposal says that this costs one more request. Both are not possible with `readCi`, the function that reads the whole CI: it makes at least three requests, and it gives nothing at all when GitHub refuses the commit statuses. So there is a second, small function, `readFailedRuns`. It asks for the workflow runs, and only when one of them failed also for the check runs, or for the jobs of the failed runs. It uses the same helper functions as `readCi` to choose the latest run and to match failed jobs, so both find the same runs. When GitHub shows the runs but refuses the jobs of one, that run is named. Rejected: calling `readCi`, because a missing right for commit statuses would then hide the sentence, and the specs allow that only when the workflow runs cannot be read. Source: the specs and the proposal. To undo: the step calls `readCi`.

**D2. Workflows that cannot be named are counted.** Design decision 5 says that the comment says "A workflow" in place of a path that is not plain, and design decision 4 that at most five are named, "and 3 more". They do not say what happens when some paths are plain and some are not. The comment names the plain ones, at most five, and counts all others in "and 2 more". When none is plain it says "A workflow" or "3 workflows". A workflow file that failed for two events of one commit, such as `push` and `pull_request`, is named once. Rejected: leaving out the ones that are not plain, because then the comment hides a failure. How often: Rare, a mix needs a file with an unusual name. To undo: change `failedWorkflowsText`.

**D3. The rest of the line of `wozka watch`.** Design decision 2 gives the first half of the new line. The old second half, "Nothing starts until it has", no longer fits it, so it is now "Nothing starts until that is over". Rejected: keeping the old half, because it speaks only of CI that has not finished. How often: Common, each time that CI waits. To undo: change the line in `src/dispatch/dispatch.ts` and `docs/poller.md`.

**D4. The stand-in for GitHub keeps the latest check of each suite.** It kept only one check run for each name of a commit. With that, no test could show a failed check that a run for another event replaced, which task 1.2 asks for. It now keeps one for each name and check suite. That the real GitHub does the same was not tried. The factory itself still keeps one for each name, so its decisions do not depend on it. Rejected: a special answer for this one test, because it would test less of the code. To undo: change `latestChecks` in `test/stand-in-github.ts`.

**D5. No invalid workflow file was pushed to the real GitHub.** Task 3.1 needs the maintainer's yes for that, and an unattended run does not ask in between. `docs/github.md` has the text that the task gives for a run without the yes: such runs were only read on public repos. The task stays open until the maintainer answers. Rejected: taking the general permission to use the repo for tests as that yes, because the task asks for this push by name. To undo: nothing to undo.

**Answer to D5, 27 December 2026.** The maintainer said yes, so this replaces D5. One workflow file whose job has no `runs-on` was pushed to a new branch of the private repo for tests, and the branch was deleted afterwards. The push used the maintainer's own sign-in, because the token of the tests may not change workflow files; the CI was read with that token. The run ended at once with `failure`, no job and no check run. `readCi` gave `waiting` until two minutes after its end and `failed-run` from then on, and `readFailedRuns` found the same run. `docs/github.md` says so. The entry of the run stays in the list of runs of that repo.

## Left for other changes

- **Two jobs of the same name can hide a failure.** The factory keeps the latest check run of each app and name, whatever workflow it belongs to. When the check runs can be read, and two workflows each have a job `build`, of which the older check run failed and the newer one passed, the CI is green. This change does not name that run either, because it has a failed job. With the jobs in the place of the check runs, the same CI is red. It was so before this change, and was found by reading the code, not seen in a ticket. Repairing it changes what "the latest per check" means in the spec `ci-results`.
