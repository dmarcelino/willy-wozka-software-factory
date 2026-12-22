# Tasks

Decisions are those in `proposal.md` and `design.md`. Every escape test has a control that shows the danger without the protection. Names, logins, ids, tokens, labels and addresses in tests are made up. Nothing is written to GitHub except by the contract tests in the repo the maintainer made for tests.

## 1. What to try first

- [x] 1.1 With the maintainer's test repo, try two things against the real GitHub (design decision 2):
  - fetching a commit by its id after its branch moved on, and after a force push made it unreachable
  - the head commit the poller reads with a trigger label on a pull request

  Use the test repo and token that exist for the contract tests. When they are not there, ask the maintainer for them.

  Done when contract tests in `test/github-contract.ts` show each answer and the stand-in for GitHub answers the same. If a commit cannot be fetched by id, take the fallback within the specs: the check fails with "the commit is no longer on GitHub". Record the deviation in `design.md`. Without a test repo, done when `design.md` and the change's summary say that this was not tried.
- [x] 1.2 With the host's git, check two things in a test clone:
  - `git worktree add --lock -b <branch> <path> <commit>` starts a new branch at a fetched commit that no local branch holds
  - `git status --porcelain=v2 -z --untracked-files=all` names a link, a new folder's files and a deletion, as decision 7 reads them

  Done when `test/git.test.ts` shows both. If either does not hold, change the approach within the specs and record it in `design.md`.

## 2. The record and the light check

- [x] 2.1 Add the store step: `spec.by_developer`, `spec.source_ref`, `spec.taken_at`, an empty `spec.thread`, the event kind `handed-over` and the via `terminal` (design decision 3). Done when `test/state-store.test.ts` does the following:
  - opens a store of the previous step and records a developer's spec with and without a thread
  - records a `handed-over` event
  - shows that an older release refuses the new store
- [x] 2.2 Write `src/spec/developer.ts` (design decision 4):
  - `isSpecChange`
  - `checkSpec`
  - `changeOf`, moved from `src/worktree/push.ts`
  - `beginDeveloperSpecIn`

  Done when `test/developer-spec.test.ts` covers "A spec pull request is a developer's spec" and "The light check of a spec" of `developer-spec`, with these escapes, each with its control:
  - "the settings of a repo with OpenSpec"
  - "a link in the change"
  - "a change named with a path"
  - a submodule in the change

  It also covers a change over 1 MB, and `test/commit-push.test.ts` still passes with the shared `changeOf`.
- [x] 2.3 Make `spec.json` name the developer and leave out a missing pull request, and make `isPullTicket` false for a developer's spec. Done when `test/ticket-work.test.ts` covers "The spec input of a developer's spec", and `test/pull-request-tickets.test.ts` shows that a developer's spec gets no `pull_request_ticket` row.

## 3. The worktree

- [x] 3.1 Add `Wanted.start` to the worktree manager: a new own branch from a fetched commit, falling back to the commit's id when the ref moved, refused with `branch` or `follow`, and never following later (design decision 5). Done when `test/worktree.test.ts` covers the delta of `ticket-worktree`:
  - "A spec pull request of the repo"
  - the escape "a spec pull request from a fork named like a branch of the repo", with its control
  - "The commit is not the one fetched"
  - "The worktree of a terminal spec"
- [x] 3.2 Update `docs/worktrees.md` (the branch from a spec's commit, the terminal spec's branch). Done when it names the tests.

## 4. A spec pull request in the dispatcher

- [x] 4.1 Record the head commit with a trigger on a pull request in `src/poller/read.ts`, from the read that gives approvals their commit. Done when `test/poller.test.ts` shows the commit on the trigger event of a pull request and none on an issue's, with no extra call to the stand-in for GitHub.
- [x] 4.2 Turn the row "only a spec" of `src/pull/decide.ts` and `pullStep` into a developer's spec (design decision 2):
  - the check on the commit to build
  - the check comment claimed per event and commit, with the events done and the ticket left in `triage`
  - the step that admits `story-build`, writes the record and moves the ticket to `spec` in the admission's callback
  - the start comment in `prepare`

  Done when `test/developer-spec.test.ts` with the stand-in for GitHub covers:
  - "A failed check is said and checked again on a comment", with the escape "a comment of someone who cannot start work" and its control
  - "The spec built is the vouched commit", with the escape "a push after the trigger" and its control
  - "The start of the build is said", once also after a continued run
  - "No approval for a developer's spec"

  `test/pull-request-tickets.test.ts` covers the delta of `pull-request-tickets`, and the old test "a developer's spec is said once and its events stay new" is replaced.
- [x] 4.3 Send a developer's spec from `spec` on to the rows of an issue's ticket: `againStep` after a failure, and the review loop on its code pull request. Done when `test/dispatch.test.ts` covers the delta of `ticket-dispatch` for a spec pull request:
  - "A developer's spec"
  - "A developer's spec that fails its check"
  - "A developer's spec closed before its code"
  - "A developer's spec closed by the factory"

  It also shows that a review of a colleague with write access on the code pull request starts `review-fix`.
- [x] 4.4 Update `docs/pull-requests.md` (spec pull requests are no longer left alone) and `docs/poller.md` ("Runs": the rows for a developer's spec). Done when both name the tests.

## 5. The host steps and the agent input

- [x] 5.1 Change `pull-request` for a developer's spec (design decision 6): the factory's own branch, the spec thread never taken as the code pull request, and the footer with `Spec: #n` and no closing words. Done when `test/host-steps.test.ts` covers:
  - "The code pull request of a developer's spec", with the escape "the spec pull request found by its branch" and its control
  - both scenarios of "What a developer's spec's pull request says" of `default-workflows`
- [x] 5.2 Refuse a push to the spec's branch for a developer's spec, and push a fork's spec to the factory's own branch. Done when `test/commit-push.test.ts` covers "The push of a developer's spec goes to the factory's branch", with the escape "a fork's spec" and its control.
- [x] 5.3 Let `close-spec` close a developer's spec pull request and answer `nothing` for a terminal spec, and let `status` answer `no-issue` for a terminal spec and move a developer's spec from `build` to `review` at `--to review`. Done when:
  - `test/host-steps.test.ts` covers "The spec pull request of a developer's spec is closed" and "Comments of a developer's spec go on its spec pull request"
  - `test/ticket-status.test.ts` covers the delta of `ticket-status`, with the escape "an issue named in the spec" and its control
- [x] 5.4 Write no `ticket.json` for a terminal spec and remove one left there, and tell a failed build of a developer's spec (design decision 11). Done when `test/ticket-work.test.ts` covers "The ticket of a developer's spec", with the escape "a ticket file left in the worktree" and its control, and "A failed build of a developer's spec is told".
- [x] 5.5 Update `THE_SPEC`, `story-apply` and `story-review` in `src/engine/built-in.ts` (design decision 8). Done when `test/default-workflows.test.ts` checks:
  - that the commands name `by: "developer"`
  - that they say that without `ticket.json` the spec is the whole request
  - that the apply step validates first

  `test/workflow-source.test.ts` still passes `checkWorkflow` for `story-build`, and a developer's `story-build.yaml` replaces the factory's for a developer's spec.
- [x] 5.6 Update `docs/workflows.md` (`story-build` for a developer's spec, `spec.json`'s `by`, no `ticket.json`) and `docs/sandboxes.md` where it lists the steps. Done when both name the tests.

## 6. The terminal commands

- [x] 6.1 Write `src/cli/spec.ts` with `start` and add it to `src/cli.ts` (design decision 7). Done when `test/spec-cli.test.ts`, with the stand-in sbx, covers "The terminal route starts a spec":
  - "Started", with `wozka shell spec-export-orders` opening the sandbox
  - "Name in use", an ended ticket's name included
  - "A repo not configured"
  - a failed sandbox that leaves no worktree and no live ticket

  `test/cli.test.ts` covers "The commands explain themselves".
- [x] 6.2 Add `hand-off`. Done when `test/spec-cli.test.ts` covers "The terminal route hands a spec over", with these escapes, each with its control:
  - "a file outside the spec"
  - "a link in the spec"
  - "a changed `.git` file"

  It also covers "A failed check", "Handed over again after a failed build", "The code pull request is open", "`wozka watch` is not running", and a refusal while a run is active and without an author.
- [x] 6.3 Add `drop`. Done when `test/spec-cli.test.ts` covers "A terminal spec is dropped" and a refusal while a run is active.
- [x] 6.4 Let the dispatcher start `story-build` for a `handed-over` event, again after a failure, with notices of a ticket without a thread said in `wozka watch` only. Done when `test/dispatch.test.ts` covers "A spec handed over from the terminal" and "A spec handed over again after a failed build", and `test/review-loop.test.ts` covers "The code pull request is the record of a terminal spec".
- [x] 6.5 Update `docs/stories.md`:
  - a developer's spec by both routes
  - the light check and its comment
  - which commit is built
  - the three commands
  - `wozka shell` for writing a spec
  - that an issue cannot be linked yet

  Done when it names the tests and a test checks that every `wozka spec` command it shows exists with that usage.

## 7. A person's commits on the factory's spec branch

- [x] 7.1 Write `src/spec/take.ts` and call it before `specStep` judges an approval or starts `spec-fix` (design decision 9), with `judgeApproval` comparing with `taken_at` for a taken head. Done when `test/spec-approval.test.ts` covers the delta of `spec-approval`:
  - "A person edits the spec" and "Taken once"
  - "Approval of a person's commit that was taken"
  - the escapes "an approval given before a person's commit was seen", "a commit outside the change" and "a rewritten branch", each with its control
  - a commit that adds a link inside the change folder, which is not taken
- [x] 7.2 Update `docs/stories.md` (pushing to the factory's spec branch: what is taken, what is refused, how to go on). Done when it names the tests.

## 8. The close stage

- [x] 8.1 Add the end of a developer's spec to `src/close/close.ts` and the dispatcher's close rows (design decision 10). Done when `test/ticket-close.test.ts` covers "A developer's spec ends without a start over", with the escape "the developer's spec branch" and its control, "The spec pull request's events after the code", and a kill during the end.
- [x] 8.2 Keep a story's spec branch whose head is not the recorded commit. Done when `test/ticket-close.test.ts` covers "A spec branch with commits of others is kept", with the escape "commits the factory did not take" and its control, and "A taken commit".
- [x] 8.3 Update `docs/review.md` (the ends of a developer's spec, the spec branch kept). Done when it names the tests.

## 9. Integration

- [x] 9.1 Add `e2e/developer-spec.test.ts`, with the real Archon, the stand-in for GitHub and a script in the place of the model:
  - a spec pull request that fails its check and passes after a push and a comment
  - its build, with a code pull request on `wozka/<n>-<title>` that holds the spec commits, the code and the archived change, links the spec and closes nothing
  - the spec pull request closed with its comment and its branch left
  - a merge that removes the sandbox, worktree, code branch and Archon's folders
  - a terminal spec started, handed over and built, with its code pull request and no spec pull request

  Done when it passes on the maintainer's Mac, with the counts in the change's summary.
- [x] 9.2 With sbx ready, run `sandbox/` with a release built from the change, adding a test that `wozka spec start` makes a sandbox that `wozka shell` opens and that a file written in it reaches the worktree. Done when the suite passes on the maintainer's Mac. When sbx is not ready, done when the summary says that it did not run.
- [x] 9.3 Update the build plan's piece 19 and section 2 of `docs/factory/requirements.md` with what was built, tested and left: linking an issue, the MCP server's commands (21), and a rewritten spec branch. Update piece 21's line so that it no longer lists the CLI commands built here. Done when `docs/factory/build-plan.md` and `docs/factory/requirements.md` say what this change built and what it left.

## Workflow follow-up

- Archive the change with `openspec archive developer-spec` once the maintainer has reviewed it.
