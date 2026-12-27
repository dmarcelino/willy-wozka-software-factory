# Proposal

## Why

GitHub can say that a workflow run failed and list no failed job for it. The factory reads the runs, but judges CI by jobs, check runs and commit statuses only, so it calls such a CI green. There are two cases:

- **The jobs come late.** GitHub gave the job of a run a time of creation up to 9 seconds after the end of the run (seen in 3 of 11 runs of the test of `gate-ci-secrets`, 26 December 2026). A pull request that is read in that moment gets `pr-check` in place of `pr-fix`.
- **There never is a job.** A workflow that cannot start, such as one with an invalid file, fails without a job. Seven such runs on two public repos, read on 26 December 2026, had no job and no check run. The factory then says nothing of the failure.

It is the third finding in "Left for other changes" of `try-real-tickets`. It was found by reading the code, and not seen in a ticket.

## What Changes

- A workflow run that failed, and of which no failed job or check run is found, no longer counts as nothing.
- For two minutes after such a run ended, the CI waits. The next pass of `wozka watch` looks again.
- After that, when nothing else is red, `pr-check` starts: it tests the change and gives its verdict. When something else is red, `pr-fix` starts, as today.
- `ci.json` lists the failed workflow, and its `state` is then not `green`.
- The comment with the verdict always names the failed workflow, in a sentence of the factory's own.

### Decisions

Decided by the maintainer on 26 December 2026:

| Question | Decision |
|---|---|
| What starts when a workflow failed without a job and nothing else is red? | `pr-check`, and the comment always names the workflow. Rejected: `pr-fix`, because the factory never commits changes to workflow files and so often cannot repair the cause; and waiting for a person, because the pull request stays stuck when the cause is on the base branch |

Decided by this proposal:

| Question | Decision and reason |
|---|---|
| How long are late jobs waited for? | Two minutes. The longest delay seen was 9 seconds. The wait costs at most two minutes, and only for a failed run without a failed job |
| Does a run that succeeded or was skipped wait for its jobs too? | No. Its conclusion already says that nothing failed |
| Which of several runs of a workflow counts? | The latest for each workflow and event, as the latest counts for each check |

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `ci-results`: the state of a commit's CI takes failed workflow runs without a failed job into account, waits for jobs that come late, and shows such a run to the agent.
- `pull-request-tickets`: which workflow starts for such a CI, and what the comment with the verdict says.

### Requirements and findings covered

| Source | What this change does |
|---|---|
| `try-real-tickets`, `design.md`, "Left for other changes", third point | Closes it |
| Design decisions 4 and 5 of `existing-pull-requests` | Extends what counts as red, green and waiting |

It is no piece of `build-plan.md`. It decides nothing of section 10 of `requirements.md`. The name of a workflow comes from the pull request, so what the comment shows of it gets an escape test.

## Impact

- `src/github/ci.ts`, `src/pull/ci-state.ts`, `src/pull/decide.ts`, `src/pull/notices.ts`, `src/host-steps/host-steps.ts` (the step `verdict`), `src/dispatch/dispatch.ts` (one line of `wozka watch`), `src/engine/built-in.ts` (what the agents are told of `ci.json`).
- The stand-in for GitHub: a run's workflow, event, suite and time of its end.
- `docs/pull-requests.md`, `docs/github.md`, `docs/workflows.md`.
- One more request to GitHub in the step `verdict`. No new right for the token, no new setting, no change of the database.
- A repo with its own copy of `pr-check` or `pr-fix` keeps its own text for the agent. The comment names the workflow there too.
