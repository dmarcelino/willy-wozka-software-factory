# Tasks

Decisions are those in `proposal.md` and `design.md`. When the trial shows that the design is wrong, fix it within the specs and record the deviation in `design.md`; ask the maintainer only when a spec has to change. This repo is public: names of repos, accounts and machines stay out of it. Raw output goes to `.scratch/`.

## 1. Say what is true today

- [x] 1.1 Mark Jira, the GitHub App and Codex as experimental in `README.md`, `docs/jira.md`, `docs/github-app.md` and `docs/codex.md` (design decision 5). Done when a test compares the README with the three pages, and fails when one mark is removed
- [x] 1.2 Correct the status in `README.md`: what the factory does, that no release was published, and that no ticket has gone the whole way with real parts. Done when the sentence "It does not work on tickets" is gone and each statement in its place names the page or test it rests on

## 2. The trial

- [x] 2.1 Ask the maintainer once for what only they can give: the use of their Claude plan for about ten tickets, a private repo for tests without secrets in CI, a token for it, sbx signed in, and their reviews. Done when the answer is in `design.md`, without names. Without it, go on with groups 3.3 and 4.1 to 4.3, leave the rest of 2 and 3 open, and say in the README that the trial did not take place
- [x] 2.2 Build a release on the machine (`docs/releasing.md`, "Build one locally"), install it into a folder of its own, and prepare the program with its faults in the repo for tests. Done when `wozka watch` of that installation says that it watches the repo
- [x] 2.3 Run tickets 1 to 4 (design decision 1) and tell the maintainer what they used. Done when each has a row in the table of `design.md`, failed runs included
- [x] 2.4 Run tickets 5 to 10, with the maintainer's review of ticket 9 and approval of ticket 10. Done when each has its rows, and the table says which pull requests were merged
- [x] 2.5 Go through what broke. Fix what the specs already ask for, each with a test that fails first, and repeat that ticket. List the rest in `design.md` under "Left for other changes", one line each. Done when every failed run in the table has a fix or a line there, and nothing in this change names the repo, an account or the machine

## 3. The budget

- [x] 3.1 Work out the defaults by the rule of design decision 3. Done when the calculation is in `design.md`, with the figures it uses
- [x] 3.2 Change `DEFAULT_BUDGET` and its comment. If a number differs from today's, add the changed requirement "What it holds so far" of `machine-configuration` to the specs of this change. Copy it from the main specs after `gate-ci-secrets` was archived, because that change has the same requirement. Done when `test/usage-budget.test.ts` and the tests of the configuration pass with the new numbers, and `openspec validate try-real-tickets --strict` passes
- [x] 3.3 Replace "The defaults are a guess" in `docs/usage.md` by the figures, and correct `docs/configuration.md`. Without the trial, say there on which day the defaults were still a guess. Done when the numbers in both docs are those of the code, in a test

## 4. The run with every part real

- [x] 4.1 Write the check of what is missing, and `test:real` (design decision 4, steps 1 and 2). Done when tests in `test/` with stand-ins cover each missing part, several at once, and a repo that the developer's configuration names, each time without a call that makes something
- [x] 4.2 Write `real/ticket.test.ts` (steps 3 to 7). Done when the same code, run in `test/` against the stand-ins, passes for a good ticket and fails for a failed run, a question of triage, a wrong line, another changed file and a branch that is left, and cleans up in each case
- [x] 4.3 Describe it in `docs/testing.md`: the command, what it needs, that it uses the plan, and what it leaves. Add it to `docs/releasing.md` as a step after the sandbox suite and before publishing, with what to do when it fails. Done when a test finds the command in both docs and the script in `package.json`, and no workflow in `.github/workflows/` starts it
- [x] 4.4 Run it on the release of 2.2, twice, with the maintainer's permission of 2.1. Done when it passed twice in a row, its time and tokens are in `design.md` and in `docs/testing.md`, and nothing was left on GitHub or in sbx. If a run failed, its reason is in `design.md` first

## 5. Together

- [x] 5.1 Bring the README up to date with the trial: how many real tickets, of which kinds, on which day. Done when it claims nothing that the table does not show
- [x] 5.2 Add a dated line to the local `docs/factory/build-plan.md` ("Usage per ticket", and that new features wait for the end of the trial) and `requirements.md` (section 13, item 17). Git ignores them; they are in the maintainer's main checkout. Done when neither calls the figures missing if they were measured
- [x] 5.3 Run `bun run typecheck`, `bun run test:timings`, `bun run test:e2e` and `openspec validate try-real-tickets --strict`. Done when all pass and no test file takes over four minutes
