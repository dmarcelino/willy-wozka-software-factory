# Tasks

Decisions are those in `design.md`. Every escape test has a control that shows the danger without the protection. Names, logins, ids, tokens, Project titles and addresses in tests are made up. Nothing is written to GitHub except by the contract tests in the repo and Project the maintainer made for tests.

## 1. The maintainer's answers

- [x] 1.1 Ask the maintainer for their answer to the table "Chosen in this proposal", in particular: a host step called by workflows rather than a move by the engine, the names `started` and `review`, the field's option order as the order for "never backwards", no comment when nothing fits, labels left out, and the optional Projects right with its organization-wide reach. Done when each row is marked confirmed or changed in `proposal.md`, the specs and `design.md` follow the answers, and `openspec validate ticket-status --strict` passes. Done on 18 December 2026: every row confirmed; labels left out, with the maintainer's concern that a label of the factory's reads as the developer's approval or trigger

## 2. Facts of GitHub

- [ ] 2.1 With the real GitHub and the repo for tests, try the two operations of design decision 2 with a fine-grained token, on a Project of an organization with and without "Projects: Read and write", and on a Project of a personal account. Done when `docs/github.md` says what `projectItems` answers in each case and whether a personal account's Project can be moved, the **(unverified)** marks in `proposal.md` and `design.md` are replaced by what was found, and the specs still hold (if a personal account's Project cannot be moved, task 1.1's question about labels goes back to the maintainer before task 4)

## 3. The machine configuration

- [x] 3.1 Add `projects[].status` with `started` and `review` to `checkConfig` in `src/config/machine.ts`, and `readStatusNames(path, repo)` that reads it at each call with the defaults (design decision 4). Done when `test/machine-config.test.ts` covers every scenario of the delta of `machine-configuration`, a list with a name of 101 characters and one with a line break refused, and a project without `status` getting the defaults
- [x] 3.2 Document the key in `docs/configuration.md`: the two moments, the defaults, lists, an empty list to switch one off, and that a change counts from the next move. Done when a test reads the doc's example with `status` and it passes the check

## 4. GitHub's Projects

- [x] 4.1 Add the operations `TicketProjects` and `MoveTicket` to `src/github/api.ts`, and the check that turns a GraphQL `errors` list into a `GitHubError` (design decision 2). Done when `test/github-api.test.ts` covers an answer with items, an answer with `errors` of type `FORBIDDEN` and `NOT_FOUND` read as refused, an answer without `data`, and more than 20 items named
- [ ] 4.2 Teach `test/stand-in-github.ts` Projects: Projects with a `Status` field and ordered options, items of issues, and the two operations by name; any other operation is an error that names it (design decision 8). Add both calls to `test/github-contract.ts`. Done when the contract tests pass against the stand-in, and against the real GitHub with `bun run test:github` and a Project for tests

## 5. The step

- [x] 5.1 Write the rule of design decision 3 in `src/host-steps/status.ts` as a function on plain data. Done when `test/ticket-status.test.ts` covers every scenario of the requirements "The Status field of each Project the issue is on" and "Never backwards" on plain data, and names compared without case or surrounding spaces
- [x] 5.2 Write the step `moveStatus` in `src/host-steps/host-steps.ts` inside `step(...)`, with `checkToken` first, and its result of design decision 5. Add `status` with `--to` to `src/cli/host-step.ts`. Done when `test/ticket-status.test.ts` against the stand-in covers every scenario of "Two moments, each mapped to a status", "Workflows ask for a move with a host step", "Nothing fits is not a failure", "Only tickets that are GitHub issues" and "A failed call fails the step", and `test/host-steps.test.ts` shows the step waiting for the ticket's agent as the others do
- [x] 5.3 Escape tests in `test/ticket-status.test.ts` for "Only the ticket's own issue is changed" (design decision 6): an item of another issue in the stand-in's answer, a `.wozka/status.yaml` in the worktree, and `--to done`, `--to ""` and `--to` with a status name. Done when each fails with its protection removed and passes with it, and each has its control
- [x] 5.4 Tests for `github-token`: a token without the Projects right moves nothing and the other steps work; a classic token is refused before anything is sent. Done when `test/ticket-status.test.ts` covers both scenarios of "The Projects right is optional"

## 6. Docs

- [x] 6.1 Update `docs/github.md`: five steps that write, the step `status` with its result, the two GraphQL calls in the table of calls, the optional right "Projects: Read and write" with its reach over the whole organization and what was found in task 2.1, that a Project's own automations react to a move, and that `Closes #12` closes the issue only when the pull request is merged into the default branch. Update the list of steps in `docs/sandboxes.md`. Done when `test/github-docs.test.ts` finds the right and its reach, and the scenario of "The reach of the Projects right is documented" holds
- [x] 6.2 Record what was built in the design docs outside the public repo: requirements sections 3, 9 and 13 (item 11), configuration sections 3 and 9, and piece 13 in the build plan, with what is left to pieces 14 to 18, 20 and 21. Done when they name the change `ticket-status` and claim nothing that a test does not show

## 7. Integration

- [ ] 7.1 Run the unit suite, and `bun run test:github` with the repo and Project for tests, on the maintainer's Mac. Done when both pass and the counts are in the summary of the change

## Workflow follow-up

- Archive the change with `openspec archive ticket-status` after the maintainer's review, and commit it as `docs(openspec): archive ticket-status`.
