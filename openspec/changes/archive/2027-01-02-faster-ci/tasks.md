# Tasks

The decisions are those in `proposal.md` and `design.md`. Write each decision taken during the work in `design.md` under "Decisions during implementation".

## 1. What all platforms run

- [x] 1.1 Move `unit`, `build`, `keyring` and `assemble` from `release.yml` to `.github/workflows/platforms.yml`, which starts by `workflow_call` only, and call it from `release.yml` (design decision 1). `assemble` runs on `ubuntu-24.04`. `release.yml` starts for tags `v*` only. Done when `test/release-workflow.test.ts` reads both files and shows: every platform is built and tested, `sandbox` and `draft` need the called workflow, they publish what `assemble` kept, every action is pinned, only `draft` can write, and only the sign-in of `sandbox` gets a secret.
- [x] 1.2 Change `docs/releasing.md`: a tag runs the same as the night, and then waits for the approval. Done when no sentence says that a pull request builds a release, and `test/platform-docs.test.ts` passes.

## 2. The checks of a pull request and of main

- [x] 2.1 Add `--timings=e2e/timings.json` to the script `test:e2e`, and write the file with a local run of `bun run test:e2e --parallel=3 --update-timings` with an Archon package (`docs/releasing.md`, "Build one locally"). Done when it names each file of `e2e/` that ran a test, and `bun run test:e2e --parallel=3 --shard=1/3`, `2/3` and `3/3` list each file exactly once.
- [x] 2.2 Write `.github/workflows/ci.yml` (design decisions 1 to 3). Done when `test/ci-workflows.test.ts` shows: it starts for pull requests and pushes to `main`; no runner has macOS; the parts of `unit` are 1 to 6 and those of `e2e` 1 to 3, and the commands name the same numbers; each job ends after 15 minutes; a newer run ends the older one; the rights are `contents: read`; and it has no environment and no secret.
- [x] 2.3 Change `docs/testing.md`: what runs for a pull request, for `main`, at night and for a tag, in one table; the parts; `e2e/timings.json` and when to write it again. Correct the sentence that most time goes to waiting: the tests start many programs, and that keeps the processor busy. Done when the table and the workflows name the same jobs and platforms.
- [x] 2.4 Look at the checks of this change's own pull request. Pushing it needs the maintainer's yes. Done when `design.md` has the time from the start of the first job to the end of the last, and that of the longest `unit` and `e2e` part. Above 10 minutes, change the number of parts or their runner, within the specs, and record it.

## 3. The night

- [x] 3.1 Write `.github/workflows/nightly.yml` with the job `changed` (design decision 4). Done when `test/ci-workflows.test.ts` runs the script of that job with a stand-in for `gh` and shows: the same commit gives `run=false`; another commit, and no successful run yet, give `run=true`; an error of `gh` fails the step; and a run started by hand asks nothing and runs everything. The test also shows that only `changed` has `actions: read` and `github.token`.
- [x] 3.2 Add to `docs/testing.md`: when the night runs, when it is left out, how to start it by hand, that a failed night is repaired before new work starts, and that GitHub switches the schedule off after 60 days without activity. Done when each is there.

## 4. The label for the sandbox suite

- [x] 4.1 Change the trigger, the condition of the first job and the concurrency group in `sandbox.yml` (design decision 5). Done when `test/sandbox-ci.test.ts` shows the types of the trigger, that the first job needs the label and the repo itself, that a label with another name is not in the group of the pull request, and, unchanged, that a pull request goes to the environment `sandbox-approval`.
- [x] 4.2 Change `docs/testing.md`, "The sandbox suite in CI" and "Before you approve a run": the label, that it replaces no approval, and which changes need it: `src/sandbox/`, the files in `src/` that call sbx, `sandbox/`, `scripts/sandbox-ci.ts`, the version of sbx in `pins.json`, and `sandbox.yml`. Done when both sections say so.
- [x] 4.3 Make the label `sandbox` on GitHub, after the maintainer's yes, and try it on this change's pull request: without the label no job waits; with it the run waits for the approval; another label leaves that run alone. Done when `design.md` says what was seen, with the date. Without a yes, or without the pull request, `design.md` says that it was not tried.

## 5. What agents run

- [x] 5.1 Add the section "Tests" of design decision 6 to `AGENTS.md`. Done when `CLAUDE.md`, a link to it, shows it, and each file and command it names exists.
- [x] 5.2 Add the rule for the last task to `rules.tasks` in `openspec/config.yaml`. Done when `openspec instructions tasks --change faster-ci --json` shows it.

## 6. Together

- [x] 6.1 Run `bun run typecheck`, `test/ci-workflows.test.ts`, `test/release-workflow.test.ts`, `test/sandbox-ci.test.ts`, `test/engine-boundary.test.ts`, `test/*-docs.test.ts` and `openspec validate faster-ci --strict`. CI runs the rest. Done when all pass.

## Workflow follow-up

- After the merge, start `nightly.yml` by hand on `main` and look at each platform. Then look at the next night: without a new commit it runs no test.
- The next version tag is the first try of `release.yml` with the called workflow.
