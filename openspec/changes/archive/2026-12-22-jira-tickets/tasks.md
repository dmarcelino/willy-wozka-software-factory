# Tasks

Decisions are those in `proposal.md` and `design.md`. Every escape test has a control that shows the danger without the protection. Names, logins, ids, tokens, labels, sites and addresses in tests are made up. Nothing is written to Jira except by the contract tests, in the Jira project the maintainer names for tests; its site, key and people never go into the repo.

## 1. What to try first

These tasks need a real Jira project, a token with the three scopes of `proposal.md`, and an issue type without required fields. Ask the maintainer for them once, at the start of the run. Without them, build the stand-in from the facts in `design.md`, go on, and say in `design.md` and in the change's summary what was not tried. When a trial shows that the design is wrong, fix it within the specs and record the deviation in `design.md`; ask only when a spec must change.

- [x] 1.1 Write `src/jira/token.ts` and the reading half of `src/jira/api.ts` (design decision 1), with `test/stand-in-jira.ts` and `test/jira-contract.ts` for `tenant_info`, `myself`, search with `reconcileIssues`, issue, history, comments, transitions, rights, roles and user search. Done when `test/jira-api.test.ts` passes the shared suite against the stand-in, and `bun run test:jira` passes the same against the real project or its absence is recorded.
- [x] 1.2 Try what the history shows: labels and assignee set at creation, two labels added at once, a label with a colon such as `wozka:bugfix`, a label removed and added again, a change of type, component and description, and whether each moves `updated`. Done when contract tests hold each answer and the stand-in gives the same.
- [x] 1.3 Try what Jira keeps of a comment: whether the canonical text of design decision 7 is the same after posting each part of the format, the longest comment it takes, a comment property set in the same call, and what a refused comment answers. Done when contract tests hold it, and `design.md` says which fingerprint is used.
- [x] 1.4 Try the search: a relative time in minutes, how long a new label takes to show, and an open issue with `reconcileIssues`. Try the id of an issue moved to another project, when the maintainer has a second project for it. Done when contract tests hold it, and the overlap in design decision 3 is confirmed or changed.
- [x] 1.5 Try the rights: what an account without "Administer Projects" gets for rights and roles, and what a user search gives for a hidden address. Done when contract tests hold it, or the summary names what no account was there for.

## 2. Configuration and state

- [x] 2.1 Add `jira`, `repos`, `tracker`, `inform`, `tickets`, the new form of `people` and the new rules to `src/config/machine.ts`, with an entry found by repo or by site and project. Done when `test/machine-config.test.ts` covers the delta of `machine-configuration`, with the escape of `jira-token` "a site with another address" and its control, and a file of today gives the same settings as before.
- [x] 2.2 Add the store step, `src/state/jira.ts` and `repoOf` (design decision 2), and use `repoOf` wherever a ticket's tracker was taken for its repo. Done when `test/state-store.test.ts` covers the delta of `state-store` and a store of the previous version brought up to date, and a new test finds no use of `ticket.tracker` as a repo left in `src/`.
- [x] 2.3 Update `docs/configuration.md` and `docs/state.md`. Done when the tests that read these two documents pass, and the new keys, tables and forms of ids are in them. `docs/configuration.md` keeps its two `yaml` blocks; the example with Jira goes in `docs/jira.md`.

## 3. The token and the people

- [x] 3.1 Finish the texts for a missing, refused and expired token, and the wait when Jira asks for one. Done when `test/jira-token.test.ts` covers `jira-token`, with the escapes "a redirect" and "an answer that repeats the token" and their controls.
- [x] 3.2 Write `src/jira/people.ts` (design decision 4). Done when `test/jira-people.test.ts` covers "The checks of a Jira site at the start" and "Answers of people who can inform", with these escapes, each with its control:
  - "a display name that looks like the address"
  - "someone who can only comment"
  - "a service desk customer"
  - an app
  - a role whose members Jira does not tell
- [x] 3.3 Write `docs/jira.md`: the token, its scopes, reach and expiry, the configuration with an example, who can start work and who can inform, and the known limits in the risks of `design.md`. Done when `test/jira-docs.test.ts` checks that the command equals the code's, that the scopes are those in the code, and that the example is a valid configuration.

## 4. Reading Jira

- [x] 4.1 Write `src/jira/adf.ts` for reading. Done when `test/jira-adf.test.ts` covers each part of the format, an unknown part, a mention, a card, a picture, and nesting deeper than the limit.
- [x] 4.2 Write the rules in `src/poller/jira/rules.ts`, with `setterOf` (design decision 5). Done when `test/jira-poller-rules.test.ts` covers "A Jira issue is triggered as a GitHub issue is", "Who set a value comes from the change history" and "People are compared by account id" on plain data, with all their escapes and controls.
- [x] 4.3 Write the pass in `src/poller/jira/read.ts` (design decision 3). Done when `test/jira-poller.test.ts` covers the rest of `jira-events`, with the escapes "nothing is approved in Jira" and "an internal comment" and their controls, a search that lags, a restart between two issues, and more comments and changes than one page.
- [x] 4.4 Write the record of a Jira ticket (design decision 6), version 2 of the file, with version 1 still read. Done when `test/jira-thread.test.ts` covers the delta of `vouched-thread` for Jira, with each escape and its control, and `test/vouched-thread.test.ts` passes unchanged for GitHub.
- [x] 4.5 Read both sources in `wozka watch`: the start checks, the lines and the JSON for a Jira ticket, `JiraError`, and pauses of Jira tickets. Done when `test/jira-watch.test.ts` covers the delta of `event-watch`, and that a Jira site that does not answer stops nothing on GitHub.
- [x] 4.6 Update `docs/poller.md` and the README's text of `wozka watch` with the command's help. Done when both name Jira's lists, rules and limits, and the tests that compare the README with the help pass.

## 5. Answering in Jira

- [x] 5.1 Write `Outgoing.jiraComment` and its writer (design decision 7), and the pattern for Smart Commits (decision 11). Done when `test/outgoing-jira.test.ts` covers the delta of `outgoing-text`, with the escapes "a mention", "an image and a preview" and "a Smart Commit" and their controls, and a text at the limit.
- [x] 5.2 Add posting to the client, and let `postOnIssue`, `noticePause`, the notice of a failed run and the notice of a pull request closed without a merge go to the ticket's tracker. Done when `test/jira-host-steps.test.ts` covers "Comments on a Jira issue", and that a comment for another issue is refused. The old tests in `test/host-steps-pull-request.test.ts` that expect a refusal for `PLAT-7` are replaced.
- [x] 5.3 Add the link to the pull request, and the key at the end of commit messages. Done when `test/jira-host-steps.test.ts` covers "A pull request is linked on the Jira issue", and `test/commit-push.test.ts` covers "The commits of a Jira ticket name it".
- [x] 5.4 Move Jira issues in the host step `status` (design decision 8). Done when `test/jira-status.test.ts` covers the delta of `ticket-status`, with the escape "a name that means done" and its control, and `test/ticket-status.test.ts` passes with the scenario for `PLAT-7` replaced.
- [x] 5.5 Update `docs/jira.md` (what is posted, statuses), `docs/github.md` ("Only tickets on GitHub") and `docs/review.md` (a Jira ticket whose pull request is closed). Done when they name the tests.

## 6. Triage and routing

- [x] 6.1 Add rules on issue types, components and repos to the choice. Done when `test/workflow-choice.test.ts` covers the delta of `workflow-choice`, with the escapes "a type set by someone else after the trigger" and "a forcing label in Jira by someone else" and their controls.
- [x] 6.2 Triage a Jira ticket of an entry with one repo, answers by people who can inform included. Done when `test/jira-triage.test.ts` covers the Jira scenarios of "A trigger starts triage" and "An answer starts triage again", and the agent's input holds no text of a held-back comment.
- [x] 6.3 Triage among several repos (design decision 9): the copies, the guard for each, the input, the answer with a repo, and the route. Done when `test/triage-repos.test.ts` covers "Triage among several repos" and "The choice of the repo", with the escape "a repo that is not on the list" and its control. `test/ticket-sandbox.test.ts` covers a sandbox used again only for the same repos and commits.
- [x] 6.4 Update the command of the factory's triage in `src/engine/built-in.ts`, and `docs/triage.md`. Done when `test/triage.test.ts` still checks the examples in the document, and it says what a developer's own `triage.yaml` has to do for several repos.

## 7. From the route to the end

- [x] 7.1 Run a routed Jira ticket through the dispatcher: the worktree in the chosen repo, `ticket.json` with the key, comments that start the work again, and reviews on GitHub. Done when `test/jira-dispatch.test.ts` shows `PLAT-7` from the trigger to a run of `review-fix`, with the stand-ins for GitHub, Jira and Archon.
- [x] 7.2 End a Jira ticket (delta of `ticket-close`): a merge, a move to "Done" in each stage, a close without a merge, and the repo forgotten at a start over. Done when `test/jira-close.test.ts` covers it, and that the merge sends no transition to Jira.

## 8. Required tickets

- [x] 8.1 Create an issue once (design decision 10), with the check of the fields at the start. Done when `test/required-tickets.test.ts` covers "An issue is created once", "What a created issue holds" and "Without a ticket the work does not start", with a kill between creating and recording.
- [x] 8.2 Call it before `story-build` of a developer's spec and before `pr-fix`, and use the linked issue for the pull request, the commits and the status. Done when `test/required-tickets.test.ts` covers "Work without a ticket gets one" and "What a linked issue is for", with the escape "an issue named in a pull request" and its control.
- [x] 8.3 Add `--ticket` to `wozka spec start`. Done when `test/spec-cli.test.ts` covers "Linking an existing issue", and that a refused key leaves no ticket, worktree or sandbox.
- [x] 8.4 Update `docs/jira.md` and `docs/stories.md`. Done when they say which work gets an issue, and that a comment on a linked issue starts nothing.

## 9. Integration

- [x] 9.1 Write `e2e/jira.test.ts`, with the real Archon, the stand-ins for GitHub and Jira, and a script in the place of the model: a ticket in a project with two repos, a question answered by a colleague, `bugfix` in the chosen repo, the statuses, and the merge. Done when it passes on the maintainer's Mac, with the counts in the change's summary.
- [x] 9.2 Run the poller, a comment and the statuses against the real Jira project in `jira/poller.test.ts`, and the escapes about other people with a second account when there is one. Done when it passes and the test issues are deleted, or the summary says what did not run.
- [x] 9.3 Run the `sandbox/` suite with a release built from the change, with a triage of two copies in it, and check that no sandbox holds the Jira token. When sbx is not ready, done when the summary says that it did not run.
- [x] 9.4 Run `bun run typecheck`, `bun run test`, `bun run test:timings` and `openspec validate jira-tickets --strict`. Done when all pass and no test file takes longer than four minutes.
- [x] 9.5 Update `docs/testing.md` with the tests for Jira, piece 20 of the build plan, and sections 2, 3 and 10 of `docs/factory/requirements.md`, section 10, item 6, of `docs/factory/configuration.md` and finding 5 of `docs/factory/red-team-review.md` with what was built, tested and left. Done when each names the change and claims no more than the tests show.

## 10. After the code review

- [x] 10.1 Fix what the code review found: a wait of GitHub holds for its repo only, tickets that cannot be read do not keep newer ones from being read, pull requests of two repos are told apart, and what is written on one in a repo the ticket left starts nothing (D19 and D20). Done when each has a test that fails without the fix.
- [x] 10.2 Allow one open piece of work per issue (D21): `--ticket` and the trigger label. Done when `test/spec-cli.test.ts` covers "An issue that is worked on", `test/jira-poller.test.ts` covers "Labelled while it is linked to a spec", and the unit and end-to-end tests pass.

## Workflow follow-up

- Archive the change with `openspec archive jira-tickets` once the maintainer has reviewed it.
