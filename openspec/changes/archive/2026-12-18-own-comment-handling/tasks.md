# Tasks

Decisions are those in `design.md`. Every escape test has a control that shows the danger without the protection. Names, logins, ids, tokens and addresses in tests are made up. Nothing is written to GitHub except by the contract tests in the repo the maintainer made for tests.

## 1. The maintainer's answers

- [x] 1.1 Ask the maintainer for their answer to the table "Chosen in this proposal". Done on 18 December 2026: all rows confirmed; the limits became settings, and events say what caused them. The specs and `design.md` carry both, and `openspec validate own-comment-handling --strict` passes
- [x] 1.2 Ask the maintainer whether the check before a run lives in the state store, called by piece 12 (proposal, "Where the check before a run lives"). Done on 18 December 2026: confirmed, in the state store

## 2. The machine configuration

- [x] 2.1 Add `limits` to `checkConfig` and `readLimits` to `src/config/machine.ts` (design decision 14). Done when tests in `test/machine-config.test.ts`, "limits", cover every scenario of the delta of `machine-configuration`, the defaults when the key is missing, a key under `limits` the factory does not know, and that `readLimits` reads the file again at each call
- [x] 2.2 Document `limits` in `docs/configuration.md`: the four keys, their defaults, what they are for, and that a change counts without a restart. Done when a test reads an example with `limits` from the doc and it passes the check



## 3. The state store

- [x] 3.1 Add the step of design decision 2 at the end of `STEPS`, `recordedAt` in `src/state/threads.ts`, and in `src/state/events.ts` the state `set-aside` with `setAsideIn`, and `via` and `comment` (design decision 13). Done when tests in `test/state-store.test.ts`, "what caused an event" among them, bring a store of the previous form up to date with its threads counting from their trigger and `via` and `comment_id` taken from each kind of key, refuse an unknown `via` and a comment id of another form, cover every scenario of the MODIFIED requirements of `state-store`, and show that `newEvents` no longer hands out a set-aside event while `eventsOf` lists it
- [x] 3.2 Write `src/state/breaker.ts` (design decision 3), counting against the limits it is given. Done when tests cover every scenario of "Runs, comments and pauses are kept per ticket", the hour and the day for runs and for comments, a count that starts again after `resume`, the claim on the notice taken once per pause, and two processes at the last free place, of which exactly one gets it
- [x] 3.3 Count and check the breaker in `announceComment`, and set aside an event of the comment in `confirmComment` (design decision 5). Add `openAnnouncements` and `pendingAnnouncement`. Done when tests cover "A comment counts before it is posted", a paused ticket whose announcement is refused, and a comment event and an approval that the same comment caused, both set aside by the confirm through `comment_id`, while a done event stays done
- [x] 3.4 Write `src/state/admission.ts` (design decision 1). Done when tests in `test/run-admission.test.ts` cover every scenario of the spec `run-admission`, with two processes for "Two processes, one run"
- [x] 3.5 Update `docs/state.md`: the new tables, the third state of an event, `via` and `comment` with the rule that code reads them and never the key, and what callers rely on: admit an event only with `admitRun`, announce a comment only while the ticket is not paused. Done when the docs and the specs agree

## 4. The poller

- [x] 4.1 Export `isApprovalText` from `src/poller/rules.ts`, set `via` and `comment` in every rule, and add `unsure` and the thread's own `since` to `commentDecision` and `reviewDecision` (design decisions 6, 7, 9 and 13). Done when tests in `test/poller-rules.test.ts` on plain data cover the `via` of each rule, a trigger by label and one by assignment, the unsure window at both of its ends, a comment of someone else in the window, and a comment and a review from before a thread was recorded
- [x] 4.2 Compute `unsure` and the thread's `since` in `src/poller/read.ts`, and pass `recordedAt` when a ticket's issue is recorded. Done when tests in `test/poller.test.ts` against the stand-in cover every scenario of the ADDED requirements of `github-events`, including "escape: the factory's comment changed by GitHub" with its control 10 minutes later
- [x] 4.3 Mark comments `unsure` in `src/poller/thread.ts`, and skip set-aside events in `vouchFor`. Done when tests in `test/vouched-thread.test.ts` cover every scenario of the delta of `vouched-thread`
- [x] 4.4 Name a paused ticket in `src/poller/watch.ts` (design decision 10). Done when tests in `test/watch.test.ts` cover both scenarios of "A paused ticket is named", and the line holds no text of GitHub
- [x] 4.5 Update `docs/poller.md`: the factory's own comments with late recognition, the unsure window, threads that count from when they were recorded, and the paused line. Done when each rule there names its test

## 5. The host steps

- [x] 5.1 Return GitHub's `Date` from `GitHub.openPullRequest` and `createPullRequest`, and record it as the thread's `recordedAt` in `openPullRequest` (design decision 7). Done when `test/github-api.test.ts` covers an answer with and without the header, and "A pull request found already open" passes in `test/poller.test.ts`
- [x] 5.2 Refuse a comment that reads as an approval in `postComment` (design decision 9). Done when `test/own-comments.test.ts` has "escape: an agent writes approved", with `approved` and a line break, and with a zero-width space, and the control of the word in a sentence, and nothing is counted or announced for a refused one
- [x] 5.3 Look for the first comment when the step is repeated (design decision 8). Done when `test/own-comments.test.ts` covers "A repeated step posts once", "Repeated after the comment did not arrive", and a first comment whose text GitHub changed, which is then posted again and known by its id
- [x] 5.4 Late recognition end to end: the stand-in changes the text of a posted comment with `intercept`, the poller records an event of it, and the step then confirms it. Done when `test/own-comments.test.ts`, "recognised after the poller saw it", shows the event set aside and `admitRun` refusing it, and "a comment that caused another kind of event" shows the same for an approval by comment written into the store
- [x] 5.5 The pause in `postComment`, with the limits read by `readLimits` at each call, the notice, and `noticePause` for piece 12 (design decisions 4 and 14). Done when `test/circuit-breaker.test.ts` covers every scenario of "Limits per ticket", "A paused ticket is left alone", "The pause is told once" and "The limits are read at each use" against the stand-in, with the notice refused by GitHub and a step repeated after a pause; the existing host-step tests pass without a `config.yaml`
- [x] 5.6 Update `docs/github.md`: a repeated comment step, the refused `approved`, the notice, and that the computer's clock should be set automatically. Done when every behavior in the deltas of `host-steps` and `circuit-breaker` that the developer can see is there

## 6. The command

- [x] 6.1 Write `src/cli/resume.ts` and add it to `src/commands.ts` (design decision 11). Done when `test/cli.test.ts` covers every scenario of "Only the developer ends a pause", the help of the command, and wrong usage with code 2
- [x] 6.2 Add `wozka resume` to the README's list of commands and to `docs/poller.md`. Done when the help text and the docs say the same

## 7. GitHub

- [x] 7.1 Add "a comment comes back with its fingerprint" to `github/contract.test.ts`: a comment with `\r\n`, white space at the end and U+200B, posted and read back. Done when it passes against the stand-in, and against the real GitHub when the maintainer names the test repo; if it has not run there, the summary says so

## 8. Checks

- [x] 8.1 Check each row of the table "Requirements and findings covered" in `proposal.md` against the tests. Done when every test it names exists and passes, or the row says what is not covered
- [ ] 8.2 Run `bun run test`, `bun run typecheck` and `openspec validate own-comment-handling --strict`. Done when all pass
- [x] 8.3 Record what was built in the design docs outside the public repo: requirements sections 5 and 10, red team finding 17, and piece 11 in the build plan, with what is left to pieces 12, 14, 16, 21 and 25, and the new key in configuration section 3. Done when they name the change `own-comment-handling` and claim nothing that was not tested

## Workflow follow-up

- Commit with Conventional Commits, for example `feat(poller): set aside the factory's own comments and pause a ticket in a loop`.
- Archive the change once the maintainer has reviewed it.
