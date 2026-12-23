# Tasks

Decisions are those in `proposal.md` and `design.md`. Every escape test has a control that shows the danger without the protection. Names, logins, ids, tokens and addresses in tests are made up. When a trial shows that the design is wrong, fix it within the specs and record the deviation in `design.md`; ask only when a spec must change.

## 1. The experiment

Nothing else is built before 1.1 and 1.2 have an answer (design decision 1).

- [x] 1.1 Try the pinned Archon in a folder with worktrees of two other repos in the folders of its submodules, each from a bare clone without a remote address and ahead of the pinned commit. Use host steps, and a script in the place of the model. Try: clean and changed submodules, a second ticket, a run after the first ticket's removal, and an empty folder of a submodule that is not listed. Done when `e2e/superproject-archon.test.ts` holds each answer, `archon project list` shows one project per ticket, and `design.md` says what was seen. If Archon refuses such a run or changes files in a submodule, stop and tell the maintainer.
- [x] 1.2 In the same file, try when Archon's git looks into the submodules' folders: a program that the settings of a planted repo name, before, during and after an agent step. Done when the escape "another repo in a submodule's folder" is shown on the real Archon with its control, and `design.md` says whether Archon looks during an agent step.
- [x] 1.3 In the same file, try `.archon/config.yaml` in a submodule. Done when it covers "Only the superproject's engine files count", with the escape "a submodule with settings for the engine" and its control.
- [x] 1.4 Try with the real sbx to hide three `.git` files at different depths, one git of the sandbox's own per folder, and the outer one leaving out the inner folders. Done when `sandbox/superproject.test.ts` holds it, or `design.md` records the fallback of decision 1. It needs sbx signed in on the maintainer's Mac. When sbx is not ready, build the fallback, which needs no new ability of sbx, and say in the summary that this was not tried.

## 2. Configuration and state

- [x] 2.1 Add `submodules` to `src/config/machine.ts`, `src/config/keys.ts`, `src/control/settings.ts` and `src/mcp/tools.ts`, with an entry found by submodule. Done when `test/machine-config.test.ts` covers the delta of `machine-configuration`, `test/config-change.test.ts` the escape "a session adds a repo" with its control, and a file of today gives the same settings as before.
- [x] 2.2 Add the store step and `worktreesOf` (design decision 3). Done when `test/state-store.test.ts` covers the delta of `state-store`, with a store of the previous version brought up to date, and every test that uses `findWorktree` passes unchanged.
- [x] 2.3 Update `docs/configuration.md` and `docs/state.md`, and begin `docs/superprojects.md` with the example of an entry. Done when the tests that read the first two pass, and a new test checks that the example in the third is a valid configuration.

## 3. Worktrees

- [x] 3.1 Write `src/worktree/gitmodules.ts` and `planParts` (design decision 2). Done when `test/gitmodules.test.ts` covers "Only listed submodules are used", "The places come from the base branch" and "A place that cannot be used stops the ticket", with the escapes "a submodule that is not listed", "an agent changes the file", "a file of the developer" and "a path that leaves the folder" and their controls.
- [x] 3.2 Let `ensureWorktree` and `removeWorktree` work on every part (decision 4). Done when `test/superproject-worktree.test.ts` covers "Each repo has its own worktree in one folder", "The repos of a ticket stay the same" and "All worktrees are removed at the end", with a kill after each step, and two tickets of one superproject side by side.
- [x] 3.3 Reach a submodule's folder through folders only, and make a broken one again. Done when the same file covers "A submodule's folder is reached through folders only", with the escape "a link in the place of a parent folder" and its control.
- [x] 3.4 Let `updateWorktree` merge every part, and refuse a moved submodule. Done when the same file covers "Each repo is brought up to date" and "A base branch that moves a submodule", with a conflict in two repos at once and a kill between two merges.
- [x] 3.5 Extend the check `host git` of the smoke test (`src/worktree/smoke-checks.ts`) with a ticket of a superproject: planted programs in a submodule's folder do not run, and an unlisted submodule's folder still has to stay empty. Done when `test/smoke-test.test.ts` passes and the check shows first that plain git runs them.
- [x] 3.6 Update `docs/worktrees.md` and `docs/superprojects.md` on the folder, the branches and what is refused. Done when the tests that read `docs/worktrees.md` pass, and its line on submodules under "What does not work yet" says only what is still true.

## 4. Sandbox

- [x] 4.1 Hide, check and restore each `.git` file, and give the sandbox a git per repo (decision 5). Done when `test/ticket-sandbox.test.ts` covers the delta of `ticket-sandbox`, "Each `.git` file is guarded" and "The agent's git works in each repo" as far as a stand-in can, and `sandbox/superproject.test.ts` covers them with the real sbx, with the escape and its control.
- [x] 4.2 Put the tools and sites of all repos together in `src/sandbox/needs.ts` (decision 6). Done when `test/sandbox-needs.test.ts` covers "One sandbox with the tools and sites of all" and "Versions that differ are not guessed", with the escape "a submodule's sites" and its control.
- [x] 4.3 Copy the submodules' code for triage, and add the repos to its input. Done when `test/triage.test.ts` covers "Triage reads the submodules' code", and that an answer with a repo is refused as today.
- [x] 4.4 Update `docs/sandboxes.md`, `docs/triage.md` and `docs/superprojects.md`, with the note that a site approved with full access for one repo is open to the code of all. Done when the tests that read the first two pass.

## 5. Host steps

- [x] 5.1 Check tokens and visibility of all repos before a run (decision 7). Done when `test/superproject-start.test.ts` covers the delta of `engine-runs` and "No private submodule in a public superproject", with the escape "private code in a public ticket" and its control.
- [x] 5.2 Commit and push every part. Done when `test/superproject-host-steps.test.ts` covers "One commit per changed repo", "The submodules' pointers are left alone", "Each changed repo is pushed" and "Submodules that are only read", with the escapes "a pointer set by an agent", "a secret in one repo" and "private work in a public repo" and their controls, and a kill between two repos in each step.
- [x] 5.3 Write `change.diff` and `conflict.json` for all repos, and `.wozka/in/repos.json`. Done when the same file covers "The review sees one change" and "The agent is told which repos there are".
- [x] 5.4 Open one pull request per changed repo, with its links (decision 8). Done when the same file covers "One pull request per changed repo" and "The pull requests of a ticket link each other", `test/outgoing-text.test.ts` the footers, and the delta of `ticket-work` is covered with a second pull request that GitHub refuses.
- [x] 5.5 Keep the spec in the superproject, link every code pull request when the spec's is closed, and build a developer's spec in all repos. Done when `test/spec-approval.test.ts` covers "The spec is in the superproject", with the escape "code beside the spec" and its control, and `test/spec-cli.test.ts` covers "A developer's spec builds in every repo".
- [x] 5.6 Say in the comment of `pr-check` that the submodules' code was not there. Done when `test/pull-request-tickets.test.ts` covers "A pull request handed over in a superproject".
- [x] 5.7 Update `docs/github.md`, `docs/sandboxes.md` (the table of host steps) and `docs/superprojects.md`. Done when they name the tests, and the tests that read them pass.

## 6. Poller, review and end

- [x] 6.1 Read the submodules' repos without triggers (decision 9). Done when `test/superproject-poller.test.ts` covers the delta of `github-events`, with the escapes "an issue in a submodule's repo" and "write access to the superproject only" and their controls, and that a submodule for reading only is not read.
- [x] 6.2 Name the repo in the vouched record, version 3 of the file, with versions 1 and 2 still read. Done when `test/vouched-thread.test.ts` and `test/jira-thread.test.ts` cover the delta of `vouched-thread`.
- [x] 6.3 Give a fix run the reviews of all pull requests, and post each reply where it belongs. Done when `test/superproject-review.test.ts` covers "One fix run for all pull requests" and "Replies go to the right pull request", with the escape "the same id in another repo" and its control, and the delta of `host-steps` on replies.
- [x] 6.4 Add `pull-request --missing` and the step in `review-fix` (decisions 8 and 12), and the line in `wozka watch` for an own `review-fix` without it. Done when the same file covers "A fix run can open a missing pull request", and `test/default-workflows.test.ts` the steps of `review-fix`.
- [x] 6.5 Settle a merged one, drop a closed one, and end with the last (decision 10). Done when `test/superproject-close.test.ts` covers "A merge of one leaves the others open", "A close of one leaves the others open", "The ticket ends with its last pull request" and the deltas of `ticket-dispatch` and `ticket-close`, each also with an active run and with a kill halfway.
- [x] 6.6 Close the issue (decision 11), with the call in `src/github/api.ts` and the stand-in. Done when the same file covers "The issue is closed when all are merged", and `github/contract.test.ts` holds the call against the stand-in.
- [x] 6.7 Update `docs/poller.md`, `docs/review.md` and `docs/superprojects.md`: what each merge and close does, and that Dependabot's pull requests in a submodule's repo cannot be handed over. Done when they name the tests.

## 7. Workflows

- [x] 7.1 Add the shared paragraph on `.wozka/in/repos.json` to the factory's commands in `src/engine/built-in.ts`. Done when `test/default-workflows.test.ts` checks it in each command that has an agent work on code, and `docs/workflows.md` tells a developer with own workflows what changes.

## 8. Integration

- [x] 8.1 Write `e2e/superproject.test.ts`, with the real Archon, the stand-ins for GitHub and a script in the place of the model: a `bugfix` that changes a submodule and the superproject, two pull requests, a review on one that leads to a change in a third repo, merges one after the other, the closed issue, and nothing left on the machine. A second test does a story with its spec in the superproject. Done when it passes on the maintainer's Mac, with the counts in the change's summary.
- [x] 8.2 Run the new calls against the real GitHub with `bun run test:github`. It needs the maintainer's repo for tests, and for links between repos a second one with a token. Ask once, at the start of the run. Without the second, try closing an issue only, and say in the summary what was not tried: links between repos, and pull requests in two.
- [x] 8.3 Run the `sandbox/` suite with a release built from the change, and measure how long the first opening of a ticket with three repos takes. Done when it passes and `docs/superprojects.md` has the figure with the machine it is from. When sbx is not ready, done when the summary says that it did not run.
- [x] 8.4 Run `bun run typecheck`, `bun run test`, `bun run test:timings` and `openspec validate superprojects --strict`. Done when all pass and no test file takes longer than four minutes.
- [x] 8.5 Update piece 22 of the build plan, sections 7, 8, 9, 10 and "Unverified" of `docs/factory/requirements.md`, sections 3 and 4 of `docs/factory/configuration.md`, finding 2 of `docs/factory/red-team-review.md`, `docs/testing.md` and the README. Done when each names the change and claims no more than the tests show, and the sketch in `configuration.md` has the list `submodules`.

## Workflow follow-up

- Archive the change with `openspec archive superprojects` once the maintainer has reviewed it.
