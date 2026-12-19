# Tasks

Decisions are those in `design.md`. Every escape test has a control that shows the danger without the protection. Names, logins, ids, tokens, labels and addresses in tests are made up. Nothing is written to GitHub except by the contract tests in the repo the maintainer made for tests.

## 1. The maintainer's answers

- [x] 1.1 Ask the maintainer for their answer to the table "Chosen in this proposal" in `proposal.md`, row by row, and show the wording of the fixed comments of design decision 11. Done when each row is marked confirmed or changed in `proposal.md`, the specs and `design.md` follow the answers, and `openspec validate triage-and-routing --strict` passes

## 2. The state store

- [x] 2.1 Add the step of design decision 9 to `STEPS` in `src/state/store.ts`: `run.continues` (unique), `run.routed_to`, `run.routed_by`, and the table `notice`. Done when `test/state-store.test.ts` opens a store of the previous step and of none, and a second `continues` of the same run is refused by the database
- [x] 2.2 Give `admitRun` the options `continues` and `covers` (design decision 9). Done when `test/run-admission.test.ts` covers every scenario of "A run is continued at most once" and "One admission covers earlier waiting comments" of the delta of `run-admission`, the existing scenarios still pass, and two processes asking to continue the same run admit one
- [x] 2.3 Add the routing record (route and stage `spec` in one transaction with the end of the run) and the notices said. Done when tests in `test/state-store.test.ts` show that a kill between ending the run and routing leaves neither half, and a notice of the same ticket, kind and fingerprint is said once
- [x] 2.4 Update `docs/state.md`: the new fields, continuing a run, covering comments, notices. Done when it names each and the tests that show them

## 3. The machine configuration

- [x] 3.1 Add `projects[].triage` with `rules` (`when: { label }`, `workflow`) and `default` to `checkConfig` in `src/config/machine.ts`, and `readTriage(path, repo)` that reads it at each call with the default `story`. Done when `test/machine-config.test.ts` covers every scenario of the delta of `machine-configuration`, including `jira_type` and a name with a path refused with the key and the repo
- [x] 3.2 Document the key in `docs/configuration.md`. Done when a test reads the doc's example with `triage` and it passes the check

## 4. Labels in the vouched record

- [x] 4.1 In `src/poller/thread.ts`, read the issue's events when the record is taken at a comment too, and record each label on the issue with whether its latest addition was by someone who can start work, and whether the ticket is a pull request (design decision 12). Done when `test/vouched-thread.test.ts` covers every scenario of the delta of `vouched-thread` against the stand-in for GitHub, and the tests in `test/poller.test.ts`, "few calls, and GitHub's limits", count the new call
- [x] 4.2 Update `docs/poller.md` and `docs/github.md` (the call at a comment). Done when both name the labels in the record and the call

## 5. Repo workflows as a third source

- [x] 5.1 Extend `writeSource` in `src/engine/workflows.ts` with the kept tree of the latest approval of the repo's `.archon/` content that matches the base branch (design decision 10). Done when `test/workflow-source.test.ts` covers every scenario of the delta of `workflow-source`, with the escape "an unapproved repo workflow" and its control, and a repo workflow that fails `checkWorkflow` refused with its name
- [x] 5.2 Update `docs/engine.md`, "The workflows of a run", with the third source and its order. Done when the table lists it and names the test

## 6. The triage sandbox and the engine

- [x] 6.1 In `src/sandbox/ticket-sandbox.ts` and the driver, rename the writable folder of a triage to `answer`, add `input` mounted read-only (the driver's `readOnly` becomes a list), and empty `answer` while the sandbox is stopped before each triage (design decision 5). Done when `sandbox/ticket.test.ts` on a Mac with sbx ready covers every scenario of the delta of `ticket-sandbox`, with the escape "writing to the input" as root and its control, and `test/` covers the sandbox made again for an old `empty` folder with the stand-in for sbx
- [x] 6.2 Make host steps refuse a triage's copy (design decision 4). Done when `test/host-steps.test.ts` has the escape "a triage that reaches for a host step" and its control in a worktree
- [x] 6.3 Add the triage start to `src/engine/` (design decision 4), and the option that leaves raising the signal again to the owner (design decision 2). Done when `test/engine.test.ts` with the stand-in Archon covers "A triage start", a triage refused by `NotApproved` recorded as refused with `not-approved`, a triage start while a work run of the ticket is active refused as `active`, and the option, and `test/engine-boundary.test.ts` still passes
- [x] 6.4 Update `docs/engine.md` and `docs/sandboxes.md`: the triage start, its folders, and that host steps refuse a triage. Done when both describe them and name the tests

## 7. Triage: input, answer, choice

- [x] 7.1 Write `src/triage/choice.ts` on plain data (design decision 8). Done when `test/workflow-choice.test.ts` covers every scenario of "The layers of the choice", "A forcing label is the trigger label, a colon, and the workflow", and, on plain data, the escapes of "Only labels added by someone who can start work count" with their controls
- [x] 7.2 Write `src/triage/input.ts` (design decision 6) and the list of workflows that can be chosen. Done when `test/triage.test.ts` covers "Triage reads only what the factory gives it" with the escape of a held-back comment and an edit and their controls, "Marked data with a size cap", and "The workflows that can be chosen" of `workflow-choice`
- [x] 7.3 Write `src/triage/answer.ts` (design decision 7). Done when `test/triage.test.ts` covers "The answer is a fixed form, read as data" with the escapes of a link, a file over 64 KB, a name with a path, a workflow not on the list, both and neither, each with its control
- [x] 7.4 Split `postComment` into the part that takes a text and the host step that reads its file (design decision 7). Done when the existing tests in `test/host-steps.test.ts`, `test/own-comments.test.ts` and `test/circuit-breaker.test.ts` pass unchanged, and a test posts a text through the new part with its fingerprint announced and counted

## 8. Triage from start to end

- [x] 8.1 Add the workflow `triage` and its command to `src/engine/built-in.ts` (design decision 5). Done when `test/workflow-source.test.ts` checks it with `checkWorkflow`, it has no tag `ticket`, and the developer's `triage.yaml` replaces it
- [x] 8.2 Write `src/triage/triage.ts` and `src/triage/notices.ts`: one triage, its comments, its stage moves, routing, and ending a closed ticket (design decisions 9 and 11). Done when `test/triage.test.ts`, with the stand-ins for GitHub, Archon and Claude, covers every scenario of `ticket-triage`, of "The choice is said in the ticket" and "The chosen workflow starts" of `workflow-choice`, of "Unapproved content is told on the ticket" of `engine-runs`, and of "Triage settings are read at each triage" of `machine-configuration`, with the escapes of `workflow-choice` run end to end against the stand-in for GitHub
- [x] 8.3 Write `docs/triage.md`: the layers, the forcing labels, rules, tagging a workflow `ticket`, the input and answer form for a replacement triage, the comments the ticket gets, and the risks of design. Done when a test reads the doc's example answer with `answer.ts` and its example workflow passes `checkWorkflow`

## 9. The dispatcher in `wozka watch`

- [x] 9.1 Write `src/dispatch/dispatch.ts` with the table of design decision 3. Done when `test/dispatch.test.ts` covers every scenario of `ticket-dispatch`, continuing a stopped run, and a routed run that finds the machine full started at a later pass with no second comment
- [x] 9.2 Call the dispatcher from `passes` in `src/poller/watch.ts`, hold the runs, and end them on a signal (design decision 2). Done when `test/watch.test.ts` covers every scenario of the delta of `event-watch`, including Ctrl-C during a triage ending with code 0 and the run continued at the next start, and `--once` starting no run
- [x] 9.3 Update `docs/poller.md` ("Nothing acts on the events yet" goes), `docs/engine.md` ("No command uses the engine yet" goes) and the README where it says so. Done when no doc says that nothing starts runs, and `docs/poller.md` names the lines for runs

## 10. Integration

- [x] 10.1 Add `e2e/triage.test.ts`: with the real Archon, the stand-in for GitHub and a program in the place of the model, a trigger that ends with questions, an answer that routes to a stand-in workflow `bugfix` tagged `ticket`, and that workflow started in a worktree. Done when it passes on the maintainer's Mac, with the counts in the summary of the change
- [x] 10.2 With sbx ready, run `sandbox/` and check that the triage agent reads `../input/triage.json` and writes `../answer/` in the real sandbox, and cannot write the input as root. Done when the suite passes on the maintainer's Mac
- [x] 10.3 Run the unit suite and `bun run test:github` with the repo for tests. Done when both pass, or `test:github` is named as not run with why, and the counts are in the summary of the change
- [x] 10.4 Record what was built in the design docs outside the public repo: requirements sections 3, 5, 6, 10 and 13 (items 2, 12 and 15), configuration sections 3, 7 and 10 (item 5), and piece 14 in the build plan, with what is left to pieces 15 to 20 and 23. Done when they name the change `triage-and-routing` and claim nothing that a test does not show

## Workflow follow-up

- Archive the change with `openspec archive triage-and-routing` after the maintainer's review, and commit it as `docs(openspec): archive triage-and-routing`.
