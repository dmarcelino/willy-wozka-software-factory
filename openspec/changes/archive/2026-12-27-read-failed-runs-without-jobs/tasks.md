# Tasks

Decisions are those in `proposal.md` and `design.md`. When a trial shows that the design is wrong, fix it within the specs and record the deviation in `design.md`; ask the maintainer only when a spec has to change. Write the tests of 1.2 and 2.1 first and see them fail on the code as it is: the finding was read in the code, not reproduced. This repo is public: names of repos and people, and raw output stay out of it.

## 1. Reading and judging CI

- [x] 1.1 Give the stand-in for GitHub a run's `workflow_id`, `event`, `path`, `check_suite_id` and `updated_at`, and a check run's `check_suite`. Defaults keep the present tests as they are. Done when `test/ci-results.test.ts`, `test/github-api.test.ts` and `test/pull-request-tickets.test.ts` pass unchanged
- [x] 1.2 Find the failed runs without a failed job in `readCi`, and judge them in `ciStateOf` (design decisions 1 and 2). Done when `test/ci-results.test.ts` has a test for each scenario of "A workflow run that failed without a failed job" and "Jobs that GitHub lists late", each with the check runs readable and with the jobs in their place, and one for a missing time, one for a run without a suite, and one for a failed check that a run for another event replaced
- [x] 1.3 Put these runs into `ci.json` and its `state`, and say in the note about refused workflow runs what is then not seen (design decisions 3 and 4). Done when a test for the scenario "In ci.json" passes, and one for the note
- [x] 1.4 Bring `docs/pull-requests.md` (the table of states, "The verdict"), `docs/github.md` ("CI of a commit") and `docs/workflows.md` (`ci.json`) up to date, with what was seen on 26 December 2026 and what was not. Done when the tests of the docs pass and each new sentence was compared with the code

## 2. What starts, and what is said

- [x] 2.1 Test the choice of the workflow, and change the line of `wozka watch` for CI that waits (design decision 2). Done when `test/pull-request-tickets.test.ts` has the two new scenarios of "CI chooses the workflow", with the pass that waits and the one after it, and one for a fork
- [x] 2.2 Name the workflows in the comment of the step `verdict`, from GitHub and not from `ci.json` (design decisions 4 and 5). Done when there is a test for each scenario of "The verdict names a workflow that failed without a failed job", both escapes with their controls, and one for more than five workflows
- [x] 2.3 Tell the agents what the kind `workflow` means, in the text the commands for pull requests share and in `pr-check` (design decision 3). Done when `test/default-workflows.test.ts` checks it

## 3. On the real GitHub, and the whole

- [x] 3.1 Ask the maintainer once whether a workflow file that is not valid may be pushed to a branch of the repo for tests, and be removed again. With the yes, read that commit with `readCi`, with the check runs refused and the token of the tests, and look at how long its state is `waiting`. Remove the branch. Done when `docs/github.md` says what GitHub answered, and nothing of it is left. Without the yes, the docs say that such runs were only read on public repos
- [x] 3.2 Run `bun run typecheck`, `bun run test:timings` and `bun run test:e2e --parallel=3`. Done when all pass and no test file takes longer than the limit in `docs/testing.md`
- [x] 3.3 Run `openspec validate read-failed-runs-without-jobs --strict`. Done when it is valid
