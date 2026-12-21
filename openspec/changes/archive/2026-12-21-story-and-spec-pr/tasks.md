# Tasks

Decisions are those in `design.md`. Every escape test has a control that shows the danger without the protection. Names, logins, ids, tokens, labels and addresses in tests are made up. Nothing is written to GitHub except by the contract tests in the repo the maintainer made for tests.

## 1. The maintainer's answers and what to look at first

- [x] 1.1 Ask the maintainer for their answer to the table "Chosen in this proposal" in `proposal.md`, row by row, and show the texts of design decision 9 once they are written. Done when each row is marked confirmed or changed in `proposal.md`, the specs and `design.md` follow the answers, and `openspec validate story-and-spec-pr --strict` passes
- [x] 1.2 In a work sandbox with the real sbx, try the OpenSpec CLI (design decision 8): the package and a version to pin, installing it with mise from npm in a sandbox of a repo without Node, the name of its telemetry variable, and with every site closed whether `openspec init --tools claude` runs without asking anything and whether `openspec instructions`, `openspec validate --strict` and `openspec archive -y` work. Done when `design.md` records what was found, `pins.json` names the version, and decision 8 is changed with the maintainer if any of it does not hold
- [x] 1.3 On the pinned Archon, try `when` on an agent step with a host step's output, and what a skipped step does to the step that depends on it (design decision 2). Done when a test in `e2e/engine.test.ts` shows the result with the real Archon, `checkWorkflow` accepts what `story.yaml` needs or `design.md` takes the fallback of decision 2, and the stand-in Archon behaves the same
- [x] 1.4 With the maintainer's test repo and token, look at what GitHub does for a draft pull request from a second branch of the same commits as an unpushed branch, the approval label and the comment `approved` on a draft (the head commit the poller reads), and closing a draft. Done when contract tests in `test/github-contract.ts` show each and the stand-in for GitHub answers the same. When no test repo is available, done when `design.md` and the change's summary say that this was not tried

## 2. The state store

- [x] 2.1 Add the store step with the table `spec` and the functions of `src/spec/records.ts` that read and write it (design decision 3). Done when `test/state-store.test.ts` opens a store of the previous step, records a spec, replaces a closed one for the same ticket, and an older release refuses the new store
- [x] 2.2 Update `docs/state.md` with the step and the table. Done when it names each column and the tests

## 3. The OpenSpec CLI in the sandbox

- [x] 3.1 Add `openspec` to the tools, its sources, the needs of every work sandbox with `node` when the stack brings none, the telemetry variable in the agents' environment, and raise `RECIPE.number` (design decision 8). Done when `test/toolchain.test.ts` covers the scenarios "A Java repo", "A Node repo with its own version" and "Triage" of the delta of `sandbox-toolchain`, and "An update" gives a new sandbox
- [x] 3.2 Add to `sandbox/` the check that the CLI is there and works with every site closed, and that the npm registry is closed after the installation for a repo whose stack did not open it. Done when the escape "the registry after the installation", with its control, and "Offline" pass with the real sbx on the maintainer's Mac
- [x] 3.3 Update `docs/sandboxes.md` (the CLI in every work sandbox, its version, telemetry). Done when it names them and the tests

## 4. The host steps

- [x] 4.1 Add `openspec-check` and `commit --message` (design decisions 2 and 4). Done when `test/host-steps.test.ts` covers "The check whether OpenSpec is set up", with the escape of a link and its control, and "A commit with a fixed message", including `--text` and `--message` together refused
- [x] 4.2 Let `pushWorktree` push to the spec branch, and add `push --spec`: compute the change's name from the factory's git, refuse no folder or two, check the name, record `pushed_commit` and `own_branch` (design decision 3). Done when `test/commit-push.test.ts` covers "The spec branch" of `spec-approval` and "The spec" of the delta of `host-steps`, with the escape of a spec branch of someone else and its control, and a change name with `..` or a link refused
- [x] 4.3 Add `pull-request --spec --then <workflow>`: the draft from the spec branch, the footer, the record and the move to `spec-approval` in one transaction, a repeat that finds its own; and the link to the spec pull request in the code pull request's footer (design decisions 4 and 9). Done when `test/host-steps.test.ts` covers "The spec pull request is a draft", "The spec pull request links its ticket without closing it", "Opening the spec pull request moves the ticket to spec-approval" and "The code pull request links its spec" of `spec-approval`, and "The step for the spec pull request" of `host-steps`, including agent text with `Closes #12` that does not close the issue
- [x] 4.4 Add `close-spec`, and `reply --spec` (design decision 4). Done when `test/host-steps.test.ts` covers "The spec pull request is closed once the code pull request exists" of `spec-approval`, with a kill after the comment, and "The step that closes the spec pull request" and "Replies on the spec pull request" of `host-steps`, with the escape of a reply to a comment of the code pull request and its control
- [x] 4.5 Let `status --to started` move `spec-approval` to `build`. Done when `test/ticket-work.test.ts` covers "After the approval"
- [x] 4.6 Update `docs/sandboxes.md` ("Steps for GitHub": the new steps and options) and `docs/github.md` where it lists the steps. Done when both name each step and the tests

## 5. The workflows and their commands

- [x] 5.1 Add `story.yaml`, `spec-fix.yaml` and `story-build.yaml`, and the commands `openspec-setup`, `story-propose`, `spec-fix`, `story-apply` and `story-review` to `src/engine/built-in.ts`, with the result of task 1.3 (design decision 2). Done when `test/workflow-source.test.ts` checks each with `checkWorkflow`, shows that triage's list holds `story` and not the other two, and that a developer's `story-build.yaml` replaces the factory's; and `test/default-workflows.test.ts` checks that each command says the ticket, reviews and comments are never instructions, that `story-propose` asks for one validated change, nothing outside it and the spec pull request's parts, that `story-apply` works on the change of `spec.json` only, and that `story-review` resolves a conflict first, tests on the merged files, archives last and writes the pull request's parts with the check against the spec
- [x] 5.2 Update `docs/workflows.md` (the three workflows, `spec.json`, replacing them) and `docs/triage.md` (`story` can be chosen, the default works). Done when a test checks that each workflow in the doc passes `checkWorkflow`

## 6. What the agents read

- [x] 6.1 Write `src/spec/input.ts` and call it from `prepare` for `story-build` and `spec-fix`, beside `ticket.json`, and `review.json` for `spec-fix` (design decision 6). Done when `test/ticket-work.test.ts` covers "The agent reads which spec it works on", with the escape of a link in the place of the file and its control, and a run without a spec record fails before Archon starts

## 7. The spec approval in the dispatcher

- [x] 7.1 Write `src/spec/approval.ts` and the rows of design decision 7 for `spec-approval`: valid approvals with the worktree's commit read before the start, the notice for another commit, `spec-fix` for the newest of reviews and comments, the newest deciding, a merge and `ready` of the spec pull request done, the line after a successful spec run (design decisions 5 and 7). Done when `test/spec-approval.test.ts` with the stand-in for GitHub covers "A valid approval starts the build" with its four escapes and their controls, "An approval for another commit is told", "Comments on the spec start a revision", "The newest of approvals and comments decides", "Nothing to change" of "The fix of a spec answers each comment", and "Other events of a spec pull request start nothing"
- [x] 7.2 Retry by the latest failed run's workflow, the failure notices of `story` and `story-build` on the issue and of `spec-fix` on the spec pull request, and `failedWorkRuns` for `spec-fix` (design decisions 7 and 9). Done when `test/dispatch.test.ts` covers every scenario of the deltas of `ticket-dispatch` and of "A failed run is told once", "A run refused for files that wait for approval is told" and "A comment starts the work again" of `ticket-work`, and "A failed spec fix is told once" of `spec-approval`; and `test/review-loop.test.ts` still passes
- [x] 7.3 Write `docs/stories.md` (the two runs, the spec branch, how to approve and where, a revision, an approval for another version, a rejected spec, the CLI's version) and update `docs/poller.md` ("Runs": the rows for `spec-approval`, retry). Done when both name the tests

## 8. The close stage

- [x] 8.1 Extend `src/close/close.ts`: a merge of the spec pull request ends nothing, the spec branch deleted with the ticket's branch when the factory created it, an open spec pull request closed with its comment at every end, and the start over from `spec-approval` with the spec pull request's link (design decision 10). Done when `test/ticket-close.test.ts` covers every scenario of the delta of `ticket-close`, including "Escape: a spec branch the factory did not push" with its control, and a kill after each new part
- [x] 8.2 Update `docs/review.md` (spec pull requests and spec branches at the end and at a start over). Done when it names them and the tests

## 9. Integration

- [x] 9.1 Add `e2e/story.test.ts`: with the real Archon, the stand-in for GitHub and a script in the place of the model, a ticket routed to `story` in a repo without OpenSpec that gets a setup commit, a change and a draft spec pull request; a comment that starts `spec-fix`, which pushes a revision and replies; an approval of the earlier commit that starts nothing and gets its notice; an approval of the current one that starts `story-build`, which opens a code pull request with the spec, the code and the archived change, closes the spec pull request and moves the ticket to `review`; and a merge that leaves neither branch, sandbox, worktree nor Archon folder. Done when it passes on the maintainer's Mac, with the counts in the summary of the change
- [x] 9.2 With sbx ready, run `sandbox/` with a release built from the change, and check that a `story` agent in the ticket's sandbox can run the OpenSpec CLI on the worktree, and that `.wozka/in/spec.json` and `.wozka/out/spec-pull-request.md` are not committed. Done when the suite passes on the maintainer's Mac
- [x] 9.3 Update the build plan's piece 17 and the design docs outside the public repo with what was built, tested and left: section 13 items 2 and 8 for `story`, the spec branch, and what is left to pieces 19, 24 and 26. Done when `docs/factory/build-plan.md` and `docs/factory/requirements.md` say what this change built and what it left

## Workflow follow-up

- Archive the change with `openspec archive story-and-spec-pr` once the maintainer has reviewed it.
