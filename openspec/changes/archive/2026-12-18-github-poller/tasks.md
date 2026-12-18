# Tasks

Decisions are those in `design.md`. Every escape test has a control that shows the danger without the protection. Names, logins, ids, tokens and addresses in tests are made up. Nothing is written to GitHub except by the contract tests in the repo the maintainer made for tests, and the poller itself never writes.

## 1. Facts and the maintainer's answers

- [x] 1.1 Ask the maintainer for their answer to the table "Chosen in this proposal", and whether a second GitHub account with a token for the test repo is available. Done when the answers are in `proposal.md`, or when the summary says which tasks wait for them. Only 8.2 waits for the second account
- [x] 1.2 Extend `test/github-contract.ts` with the reading calls of design decision 2, and the facts marked "not documented" in its table: the order and reach of the repo's event list, that ids only grow, `assigner` against `actor`, `user.type` of a bot, the 304 answer, `x-poll-interval`, and the call for a user's rights with the factory's token. Done when the contract passes on the stand-in after group 2, and each fact has a row with its result in `design.md` once it has run against GitHub (8.2)
- [x] 1.3 When a result contradicts the design, stop and ask the maintainer. Done when nothing in `design.md` and the specs was shown to be wrong, and `openspec validate github-poller --strict` passes

## 2. The stand-in and the client

- [x] 2.1 Teach `test/stand-in-github.ts` people other than the token's holder, numeric ids for people, issues and events, and the lists of design decision 2 with pages, `etag` and 304, and a way for a test to add a label, an assignment, a comment, an edit, a review, a merge or a close as a given person. Done when tests cover every scenario of "The stand-in imitates the events", and an unknown call still fails with its name
- [x] 2.2 Add `list` and the other reading calls to `src/github/api.ts` (design decision 9). Done when tests show pages up to the limit, a 304, `x-poll-interval`, a wait that GitHub asks for, no repeat of a failed call, and that no reading call carries a body or a method other than `GET`
- [x] 2.3 Describe the reading calls and their limits in `docs/github.md`, and the stand-in's new parts in `docs/testing.md`. Done when both name every call the poller makes

## 3. The machine configuration

- [x] 3.1 Write `src/config/machine.ts` and add `config` and `tickets` to `src/layout.ts` (design decision 10). Done when tests in `test/machine-config.test.ts` cover every scenario of the spec `machine-configuration`, including the file's mode
- [x] 3.2 Write `docs/configuration.md` with the keys, the defaults and an example with made-up values. Done when a test reads the example from the doc and it passes the check, and the example in the error for a missing file is the same

## 4. The state store

- [x] 4.1 Add the step of design decision 6 at the end of `STEPS`, and write `src/state/events.ts` and `src/state/threads.ts`. Done when tests in `test/state-store.test.ts` cover every scenario of the ADDED requirements of `state-store`, with two processes where the scenario names them, and a text in place of a key is refused
- [x] 4.2 Record the pull request as a thread in `openPullRequest`. Done when tests cover every scenario of "A pull request is recorded for its ticket", and the existing tests of host steps pass
- [x] 4.3 Update `docs/state.md` with the three tables and what callers rely on: an event is done once, and where reading stopped moves with its events. Done when the docs and the specs agree

## 5. The rules

- [x] 5.1 Write `src/poller/rules.ts` for triggers in both modes (design decision 3). Done when tests in `test/poller-rules.test.ts` on plain data cover every scenario of "Label plus assignee triggers", "Label only triggers", "A ticket is triggered once" and "Whose action it is, by id"
- [x] 5.2 Add comments, the factory's own comments, bots, approvals, reviews, merges and closes (design decision 4). Done when tests cover every scenario of "Comments of people who can start work", "The factory's own comments start nothing", "The approval rule", "Reviews from people with write access", "Merges and closes" and "No text of GitHub decides anything but its own rules"
- [x] 5.3 Escape tests for section 10 of the requirements: a label, an assignment, a comment, an approval label and a review by someone who is not on the list, each with its control by the developer that does record an event. Done when they pass against the stand-in in `test/poller.test.ts`

## 6. Reading and the vouched record

- [x] 6.1 Write `src/poller/read.ts`: one pass over one repo, the first pass, pages, where reading stopped in the same transaction as the events (design decision 2). Done when tests against the stand-in cover every scenario of "The poller is the only source of events", "An event is recorded once", "Nothing from before", "Nothing is missed between two runs" and "Few calls, and GitHub's limits respected", with a kill between two pages
- [x] 6.2 Write `src/poller/thread.ts` (design decision 7). Done when tests in `test/vouched-thread.test.ts` cover every scenario of the spec `vouched-thread`, with a kill while writing, the file's mode, and an escape test that a comment of someone else after the trigger is held back, with its control by the developer
- [x] 6.3 Write `docs/poller.md`: what is read, the rules, the vouched record, what is held back, the known gap of the first record, and the risk of two machines. Done when each rule there names its test

## 7. The command

- [x] 7.1 Write `src/poller/watch.ts` and `src/cli/watch.ts`, and add the command to `src/cli.ts` (design decision 8). Done when tests in `test/watch.test.ts` cover every scenario of the spec `event-watch`: the lock, `--once`, `--json`, the checks at the start, the sweep, Ctrl-C, a failed pass, and a newer state store
- [x] 7.2 Add `wozka watch` to the README and to the help. Done when `wozka help watch` shows what the README says, which a test compares

## 8. Integration check

- [x] 8.1 Run the type check, the unit tests, the end-to-end tests and the sandbox suite on a compiled build. Done when all pass, or when the summary says what did not run and why
- [x] 8.2 Run the contract against the real GitHub, and `wozka watch --once` on the test repo after a label, an assignment, a comment and a merge by the developer, and with the second account the escape tests of 5.3. Done when all pass and the facts of 1.2 have their rows, or when the summary says that it waits for 1.1
- [x] 8.3 Check each row under "Requirements and findings covered" in `proposal.md`. Done when every row names its test, or says what is not covered
- [x] 8.4 Record the decisions and results in `docs/factory/`: `requirements.md` sections 3, 4, 5, 10 and 13, `configuration.md` sections 3 and 10, `red-team-review.md` findings 3, 4, 5 and 17, and `build-plan.md`. Done when no passage there contradicts what was built. These files are not in the public repo, so they are not part of a commit

## Workflow follow-up

- Archive the change once the maintainer has reviewed it, as with the earlier pieces.
