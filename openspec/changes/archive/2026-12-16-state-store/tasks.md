# Tasks

## 1. The store

- [x] 1.1 Add the path `state.db` to `src/layout.ts`. Write `src/state/store.ts`: open, the settings of decision 1, and transactions. Done when tests show mode 600, a missing file that becomes an empty store, a second process that waits and gets its turn, one that gives up after the time limit without having changed anything (with a short limit in the test), and that `src/lock.ts` is unchanged
- [x] 1.2 Bring a store up to date with a list of steps (decision 2). Done when tests with a longer list of their own show that data is kept, that a process killed during a step leaves the store as it was and the next attempt completes, that a newer store is refused and unchanged, and that an open connection of the older form fails at its next call
- [x] 1.3 Create or change the form only without `update.json` (decision 3). Done when tests show the refusal for a missing and for an older store with every step the journal can name, that a store of the same form works normally then, and that the message names `wozka update`
- [x] 1.4 Turn the errors of SQLite into the messages of decision 9. Done when tests cover a file with other content, a store with a damaged page and one in use, and show that the file is byte for byte the same afterwards

## 2. What it holds

- [x] 2.1 Write `src/state/tickets.ts` (decision 4). Done when tests cover every scenario of "A ticket is recorded once" and "A stage changes only from the expected one", with two real processes that move the same ticket at the same moment, repeated several times, and an unknown stage in the file
- [x] 2.2 Write `src/state/comments.ts` (decision 5). Done when tests cover every scenario of "The factory's own comments are recognised", including a process that is killed between announcing and confirming, and two equal comments that are recognised and confirmed in every order
- [x] 2.3 Write `src/state/approvals.ts` (decision 6). Done when tests cover every scenario of "An approval is for exactly one content", and another spelling of the repo's name in upper and lower case
- [x] 2.4 Write `src/state/usage.ts` (decision 7). Done when tests cover every scenario of "Usage is kept per ticket", and a ticket with two models
- [x] 2.5 Refuse a fingerprint or content that is not a SHA-256. Done when a test passes the text of a comment to each call that takes one, and the text is nowhere in the file afterwards
- [x] 2.6 Write `docs/state.md`: what the store holds and does not hold, how to add a step and a file, the rule of decision 3 for a process that is refused, and that a program running as the developer can change it. Done when its example step works as written in a test

## 3. Updates

- [x] 3.1 Add the check `state store` to the smoke test, with the option `--state` (decision 8). Done when tests show that it passes with a copy and without one, and fails for a damaged copy and for one of a newer form
- [x] 3.2 Copy the store for the test in `src/transition.ts`. Done when tests with stand-in releases show that an update with a store passes it on, leaves it as it was and leaves no copy, that one without a store makes none in the factory's folder, that a damaged store stops the update before the switch, and that a change another process has not finished is not in the copy
- [x] 3.3 Extend the tests that kill an update at each step: with a store in place, it holds the same afterwards, also when the factory goes back to the previous version. Done when all of them pass
- [x] 3.4 Bring `docs/smoke-test.md` up to date: the check, what a check gets, and `--state` under "What two versions agree on". Done when the example check there still passes as written

## 4. Integration check

- [x] 4.1 Run the type check, the unit tests, and the end-to-end tests with the real Archon on a compiled build. Done when all pass, and an update between two real builds with a store in place reports the check `state store` as passed
- [x] 4.2 Run the sandbox suite on the same build. Done when it passes, or when the summary says that it did not run and why
