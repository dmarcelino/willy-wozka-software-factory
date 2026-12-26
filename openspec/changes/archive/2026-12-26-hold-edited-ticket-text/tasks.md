# Tasks

Write each escape test first and see it fail on the code as it is: the finding was read in the code, not reproduced. If one passes without a change, stop and tell the maintainer. When a trial shows that the design is wrong, fix it within the specs and record the deviation in `design.md`. The design docs are in `docs/factory/` of the maintainer's main checkout and git ignores them.

## 1. What GitHub says about edits

- [x] 1.1 Show the fault: in `test/vouched-thread.test.ts`, an outsider edits the issue after the trigger and before the first pass. Extend `test/stand-in-github.ts` so that a test can edit a text and change a title as a given person, at a given time. Done when the test fails on the code as it is, because the record holds the outsider's text
- [x] 1.2 Add `textEdits` to `src/github/api.ts` (design decision 1), the actor of `renamed` to `src/poller/items.ts`, and the operation `TextEdits` to the stand-in. Done when `test/github-api.test.ts` covers an issue and a pull request, no edit, several editors, an editor who is not named, more than 100 edits, a refusal, no answer and "too many requests"
- [x] 1.3 Add the same facts to `test/github-contract.ts` and run `bun run test:github` with the repo for tests: who edited, their order, the entry for the created text, a pull request, a change of the title, and how a comment's time compares with the issue's last change. Done when they pass with a fine-grained token, and `docs/github.md` says what was tried. An edit by somebody else needs the second account; without it that test is reported as skipped. Without access to the repo for tests, say in the docs that a fine-grained token was not tried

## 2. The first record

- [x] 2.1 Write `textChanges` (design decision 2) with tests on plain data for each row of its table, the same second included. Done when `test/poller-rules.test.ts` or a file beside it covers every row
- [x] 2.2 Use it in `takeRecord`, with `unconfirmed` (design decision 3). Done when `test/vouched-thread.test.ts` covers each scenario of the delta for `vouched-thread`, each escape with its control, the test of 1.1 passes, and the test "the first record takes the text as read" is replaced
- [x] 2.3 Update `docs/poller.md`: "The gap of the first record", what is held back, and what is left of the gap, which is a change before the trigger that the developer did not see. Add the call to the table in `docs/github.md`. Done when no doc says any more that the first record takes the text as read

## 3. The ticket waits

- [x] 3.1 Add the step `unconfirmed` to `src/dispatch/dispatch.ts`, the notice `text-changed` and its two texts (design decision 4). Done when tests of the dispatcher cover each scenario of the delta for `ticket-dispatch`, also for a pull request ticket, for which no CI is read, and for a ticket in `review`
- [x] 3.2 Refuse an unconfirmed record in the input of a triage and in `prepareWork`. Done when a test for each calls it with such a record and gets an error, and no file is written
- [x] 3.3 Show it in `src/control/status.ts`. Done when `test/status-cli.test.ts` covers the delta for `factory-status`, in text and in JSON, also while the watcher does not run
- [x] 3.4 Describe the hold in `docs/poller.md` under "Runs" and under "Known limits", with the two ways it can be a false alarm: a bot that edits, and a repo whose edits GitHub does not show. Done when the texts of the two comments in the docs are those of the code, in a test

## 4. Together

- [x] 4.1 Add one test through `wozka watch` with the stand-in: a label on Friday, a rewrite on Saturday, the start of the watcher on Monday, the notice, the developer's comment, and the triage. Done when the input of the triage holds the confirmed text and never the unconfirmed one
- [x] 4.2 Update the local `docs/factory/requirements.md` (section 10, the known gap) and `red-team-review.md` (finding 3) with a dated line. Done when neither says that the first record takes the text as read
- [x] 4.3 Run `bun run typecheck`, `bun run test:timings`, `bun run test:e2e` and `openspec validate hold-edited-ticket-text --strict`. Done when all pass and no test file takes over four minutes
