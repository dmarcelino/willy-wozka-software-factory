# Design

## Context

See proposal.md for the reasons. Facts that shape the approach, from the run of the release workflow for a pull request on 1 January 2027:

- It ran nine jobs for the unit tests (three platforms, three parts), three for the build with the end-to-end tests, two for the keyring, and `assemble`.
- Sum of the durations of the unit tests: 105 minutes on Linux arm64, 124 on Linux x64, 254 on macOS.
- The tests keep the processor busy. `test/dispatch-stories.test.ts` used 94 seconds of processor time in 95 seconds on a Mac, half of it in the kernel, because the tests start many programs. So more test files at a time on one runner do not help, and more runners do.
- With three parts on Linux arm64, an even spread of the files gives 8.7 minutes. The jobs took 8.4 to 10.0. With 6 parts the same calculation gives 4.4 minutes.
- The end-to-end tests took 11.7 minutes on Linux x64 at three files at a time. Spread evenly over 3 jobs, the calculation gives 4.1 minutes, which is the duration of `e2e/codex.test.ts` alone. Each job also builds the Archon package, in about 40 seconds.
- The tests in `e2e/superproject-archon.test.ts` and `e2e/engine-git.test.ts` run partly at the same time. Add up the time a file takes, never the durations of its tests.
- `test/release-workflow.test.ts` and `test/sandbox-ci.test.ts` read the workflows, and state which jobs, triggers, rights and secrets they have.

## Goals / Non-Goals

**Goals:**

- The checks of a pull request end in under 10 minutes, counted from the start of the first job to the end of the last. About 6 is expected.
- One description of "everything on all platforms", used by the night and the release, so that the two cannot drift apart.

**Non-Goals:**

- No faster tests. The change `sbx-stand-in-in-process` tries that.
- No change to what a version tag has to pass.

## Decisions

### 1. Four workflows, and one that two of them share

| File | Starts for | Jobs |
|---|---|---|
| `ci.yml` (new) | `pull_request`, push to `main` | `typecheck`, `unit` (6 parts, `ubuntu-24.04-arm`), `e2e` (3 parts, `ubuntu-24.04`), `keyring` (`ubuntu-24.04`) |
| `platforms.yml` (new) | `workflow_call` only | `unit`, `build`, `keyring` and `assemble` of today's `release.yml` |
| `nightly.yml` (new) | `schedule`, `workflow_dispatch` | `changed`, then `platforms.yml` |
| `release.yml` | tags `v*` only | `platforms.yml`, then `sandbox`, then `draft` |
| `sandbox.yml` | push to `main`, `pull_request` with the label | as today |

Files that a job of a called workflow uploads are there for the other jobs of the same run, so `sandbox` and `draft` still get what `assemble` kept.

*Alternative:* one workflow with a condition on each job. Skipped jobs would stay in the list of every pull request, and it would be hard to see what runs when.

### 2. The parts

`unit` in `ci.yml` runs `bun run test:ci --shard=<part>/6`, and `e2e` runs `bun run test:e2e --parallel=3 --shard=<part>/3`. Bun spreads the files by the recorded durations when it has them. The unit tests have `test/timings.json`. The end-to-end tests get `e2e/timings.json`, which the script `test:e2e` reads. It is written by a local run with `--update-timings`.

Each part of `e2e` builds the Archon package itself. The tests need its work folder as well as the package, and handing both over would add a job that all parts wait for.

In `platforms.yml` the parts stay as they are: three for the unit tests, and the end-to-end tests in the job that builds. There the tested package is the one that is published, and nobody waits for it.

Each job of `ci.yml` has `timeout-minutes: 15`.

### 3. arm64 for the unit tests, x64 for the rest

arm64 was the quicker of the two Linux runners in that run, and its jobs differed less from each other. With the end-to-end tests on x64, a pull request still tries both.

### 4. The gate of the night

The job `changed` asks GitHub for the last successful run of `nightly.yml` on `main` and compares its `head_sha` with `GITHUB_SHA`:

```bash
last="$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/nightly.yml/runs?branch=main&status=success&per_page=1" --jq '.workflow_runs[0].head_sha // ""')"
```

- The commit is the checksum: it differs when any file does. Docs count too, because unit tests read them.
- A night that is left out passes, and is then itself the last successful one. That is right, because it is for the same commit.
- A failed request fails the job, and with it the run. The next night tries again.
- It looks at `main` only, so a run started by hand on another branch counts for nothing.
- The job gets `actions: read` and no other right. It is the only one with `github.token`.

The schedule is not on the full hour, because GitHub then delays or drops runs.

*Alternative:* commits of the last 24 hours. A dropped night would lose a change, and a failed one would be forgotten.

### 5. The label starts the suite, the approval protects the token

`sandbox.yml` gets `pull_request: types: [opened, synchronize, reopened, labeled]`. The first job starts for a pull request of this repo that has the label `sandbox`, and, when a label was added, only when it was that one. All other jobs need it.

GitHub ends the earlier run of a concurrency group before it looks at the condition of a job. So a label that is not `sandbox` must not be in the group of the pull request: such a run gets a group of its own, by its `run_id`.

The environment `sandbox-approval` stays. The factory's token can add a label, so a label can never replace the approval.

*Alternative:* `workflow_dispatch` on the branch. The environment accepts only `refs/pull/*/merge` and `v*`, and would have to be opened for branches.

### 6. What agents run

`AGENTS.md` gets a section "Tests":

> - While you work, run `bun run typecheck`, `test/engine-boundary.test.ts`, and the test files for what you changed and for behaviour that the change could break. Name the files. Do not use `bun test --changed`: it selects most of the suite for a file in `src/`, and nothing for a stand-in, a driver or a doc.
> - After a change of a stand-in, a driver or a helper in `test/`, search for the tests that use it. After a change of docs, run `test/*-docs.test.ts`.
> - Do not run all unit tests or all end-to-end tests locally: CI does, for each pull request and each push to `main`. The exception is code that behaves differently on macOS, which CI tries only at night: how programs are started, credentials, and install and update. Then run all unit tests once on a Mac, at the end.
> - Say which tests you ran and what is left to CI. The work is done when CI passes, not when the pull request is open. When CI fails, run only the test that failed.

It follows the guidance of another repo of the maintainer. That one asks for a full local run at the end of every change, because its CI never runs on macOS. Here the night does.

Finished changes end with a task that runs `bun run test:timings` and `bun run test:e2e`, and an agent copies that into the next one. So `openspec/config.yaml` gets a rule for tasks: the last task runs the type check, the tests of the changed parts and `openspec validate`, and names what CI runs. `bun run test:timings` belongs in a task only when the change adds many tests to a file.

## Risks / Trade-offs

- [A fault on macOS reaches `main`] → The night finds it, and a tag runs everything. `docs/testing.md` says that a failed night is repaired before new work starts.
- [Nobody looks at a failed night] → GitHub sends its usual message for a failed scheduled run. Nothing more is built.
- [A pull request changes what a sandbox does, and nobody adds the label] → The suite runs for `main` after the merge. `docs/testing.md` names the changes that need the label.
- [`ci.yml` and the sandbox suite of `main` start 18 jobs together, and GitHub limits how many run at a time] → A newer push ends the older checks. How many this repo may run was not looked up.
- [The expected times come from one run and a calculation] → Task 2.4 measures them on GitHub. Above 10 minutes, the number of parts changes, within the specs.
- [GitHub switches a schedule off after 60 days without activity in a public repo] → `docs/testing.md` says so, and how to switch it on.

## Migration Plan

One pull request. Its own checks are the first try of `ci.yml`, and with the label of `sandbox.yml`. `nightly.yml` can be started only once it is on `main`: then start it by hand. To go back, revert the merge. Nothing on GitHub but the label has to be undone.

## Decisions during implementation

- **D1, the first `e2e/timings.json`.** It comes from a local run on 2 January 2027 of the three parts at the same time, so 9 test files ran at a time and not 3. Each part wrote a file of its own, and the three were put together. 131 tests passed, 4 were skipped. With it, Bun gives the three parts 5, 7 and 8 of the 20 files. Only how the files compare matters for that.
- **D2, the conditions of `sandbox.yml` are tried, not only read.** `test/sandbox-ci.test.ts` evaluates the condition of the first job and the concurrency group as JavaScript, for a push, each kind of event of a pull request, another label and a fork. Only GitHub can show that it reads them the same way: task 4.3.
- **D3, `bun run test:e2e:timings` writes `e2e/timings.json`.** Design decision 2 named `--update-timings` alone, but Bun keeps the durations of files that are gone. After a file was renamed, the unit test that compares the two would have stayed red. The script drops them, as `bun run test:timings` does, and checks no limit.
- **D4, the checks on GitHub (task 2.4).** On 2 January 2027 the first run of `ci.yml` on this change's pull request took 5 min 49 s, from the start of the first job to the end of the last. The longest `e2e` part took 5 min 49 s and the longest `unit` part 4 min 51 s. No job waited more than 5 s for a runner. So the number of parts stays. One unit test failed in that run: `test/ci-judge.test.ts` names the workflow files of this repo, and three were new. It names them now.
- **D5, the label `sandbox` (task 4.3).** Tried on the same pull request on 2 January 2027. Without the label, the run of `sandbox.yml` was skipped. With it, a run started, built its release and then waited for the approval. Adding the label `documentation` started a run that was skipped, and the waiting one went on.
