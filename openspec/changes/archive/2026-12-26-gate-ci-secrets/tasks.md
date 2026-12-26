# Tasks

Decisions are those in `proposal.md` and `design.md`. When a trial shows that the design is wrong, fix it within the specs and record the deviation in `design.md`; ask the maintainer only when a spec has to change. Each escape test has its control. In fixtures and docs use made-up repos and names. The design docs are in `docs/factory/` of the maintainer's main checkout and git ignores them.

## 1. The warning, and files that are never committed

- [x] 1.1 Add "Secrets in CI" to `docs/github.md` and a line to `README.md`: each push of the factory runs the repo's CI with its secrets, before anybody read the code, and `GITHUB_TOKEN` should have read rights only. Point to it from `docs/pull-requests.md`, where the warning is about Dependabot only. Done when all three say it for every ticket
- [x] 1.2 Refuse the files of design decision 7 in `assertAllowed`, from one list in `src/ci/`. Done when `test/commit-push.test.ts` refuses one name of each row, also in another spelling and as a deletion, commits `docs/gitlab-ci.yml` and `scripts/setup.sh`, and accepts what a merge of the base branch brings; `test/superproject-host-steps.test.ts` covers a submodule; and `docs/worktrees.md` has the list, compared with the code in a test

## 2. The judge

- [x] 2.1 Write the evaluator of conditions with three answers (design decision 2). Done when tests cover each operator and function, `unknown` on both sides of `&&` and `||`, texts in another letter case, `${{ }}` around a part of the text, and a text that cannot be parsed, which is unknown
- [x] 2.2 Write the patterns of triggers (design decision 3). Done when a table of patterns is tested, among them `main`, `*`, `**`, `wozka/**`, `release/**`, `w*`, `feature/*`, `!wozka/**` and `branches-ignore`, and each trigger as a text, a list and a map
- [x] 2.3 Write the judge of a workflow: secrets, permissions, `needs`, called workflows, environments (design decisions 2 to 4). It takes the texts of the files, the base branch and what is known of the environments, and makes no call. Done when each scenario of the delta for `ci-secrets` about secrets, gates and what cannot be judged has a test, each escape with its control
- [x] 2.4 Put the gate into `docs/github.md` with how the approval works, that a skipped job counts as passed for a required check, the environment as the other way, and what the check does not see (`proposal.md`, out of scope, and the risks in `design.md`). Done when a test takes the YAML from the docs and the judge accepts it, and the same with `contains(…labels…)` is refused

## 3. No run without a gate

- [x] 3.1 Add `workflowFiles`, the look at one environment and the list of the root to `src/github/api.ts`, to the stand-in and to `test/github-contract.ts`. Done when `test/github-api.test.ts` covers no folder, an unchanged list, a link, a file over 1 MB, a refusal, no answer, and an environment with and without reviewers
- [x] 3.2 Add `ci_secrets` to `src/config/machine.ts` and `src/config/keys.ts`, with `docs/configuration.md` and the help of `wozka config` in `README.md`. Done when tests cover the delta for `machine-configuration`, and the escape test with a session: the MCP server makes a request and the file stays
- [x] 3.3 Write `CiGates` and use it in `src/poller/watch.ts` and `src/dispatch/dispatch.ts` (design decisions 5 and 6). Done when tests with the stand-in cover the scenarios of "The workflows of the base branch are read", "No run starts without a gate", "The developer can accept the risk" and "Other CI systems are named", a Jira ticket before and after its repo is chosen, a run that waits to be continued, and that no line is said twice
- [x] 3.4 Test for each workflow of the factory with a `push` whether `update` comes before it (`design.md`, risks). Done when the test names `story` and `spec-fix` as the only ones without it, or `design.md` records what was found in their place, and `docs/github.md` says what that means for a ticket that began before the gate was added
- [x] 3.5 Show the finding before the question in `wozka config` and `wozka requests confirm` (design decision 6). Done when tests cover "Said when a repo is added" for `projects`, `repo`, `repos` and `submodules`, and the answer of the MCP server names no job
- [x] 3.6 Describe the check in `docs/poller.md`: when it looks, what it says, and that the events wait. Done when the message in the docs is the one of the code, in a test
- [x] 3.7 Set up the other tests: the stand-in has no workflows by default, so they go on as before. Done when `bun run test` and `bun run test:e2e` pass without a change to what they expect

## 4. The factory never opens the gate

- [x] 4.1 Add a test that lists every call the stand-in for GitHub got during a ticket from its trigger to a round of review. Done when it fails for a call that adds a label, starts a workflow or approves a deployment, with a control that makes such a call

## 5. On the real GitHub

- [x] 5.1 Write `github/ci-gate.test.ts`: it pushes to a branch `wozka/contract-…`, opens a pull request, adds the label, pushes again, and each time reads whether the job was skipped or ran. It runs with `WOZKA_TEST_GITHUB_CI_GATE=1` only. The workflow has to be on the default branch of the repo for tests, and a person has to add it, because the token cannot: write it in `docs/testing.md`, with a made-up secret. Done when the test exists, is reported as skipped without the variable, and leaves no branch behind
- [x] 5.2 Ask the maintainer once to add that workflow and the made-up secret to the repo for tests, and to give the token "Actions: Read". Then run it. Done when it passed and `docs/github.md` says when the gate was tried. Without that, the docs say that the gate was not tried on GitHub

## 6. Together

- [x] 6.1 Judge the workflows of this repo with the check, as a file in the tests. Done when the result for `release.yml` and `sandbox.yml` is written into the test with its reason
- [x] 6.2 Add a dated line to the local `docs/factory/requirements.md` (section 7), `configuration.md` and `red-team-review.md` (finding 1): what was built, what was decided about the proposed gate, and what is left. Done when none of them says that the gate and the setup check are missing
- [x] 6.3 Run `bun run typecheck`, `bun run test:timings`, `bun run test:e2e` and `openspec validate gate-ci-secrets --strict`. Done when all pass and no test file takes over four minutes
