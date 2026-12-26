# Proposal

## Why

No ticket has gone from its trigger to a pull request with every part real. The tests use a stand-in for at least one of Archon, sbx, the model and GitHub, and the parts were tried with the real ones one at a time. So nobody knows whether the whole works, what a ticket costs, or how long it takes. The defaults of the budget are a guess and say so.

The README is wrong in both directions. It says that the factory does not work on tickets, and it describes Jira, the GitHub App and Codex without a word that none of them was tried with the real service.

It is finding 3 of the design audit of 24 December 2026. The maintainer chose its option B, "Real Trial Plus an All-Real Release Check", on 25 December 2026.

## What Changes

- **About ten real tickets** on a repo made for tests, with the real Archon, sbx, Claude and GitHub: trivial changes, bugfixes, one of them with a round of review, and a story. For each, the tokens, the share of the plan, the time and what failed are written down.
- **The defaults of the budget are set from those figures**, and the docs name them.
- **One automated run with all real parts**, `bun run test:real`, from the trigger to the pull request and the end of the ticket. It runs only when asked for.
- **That run is a step of the release instructions**, so it is repeated before every release.
- **The README says what works and what was tried.** Jira, the GitHub App and Codex are marked "experimental" until each has passed once against the real service.
- **No new features until the trial has ended.** Fixes of what the audit or the trial found, and `linux-support`, which is under way, go on.

Decided by the maintainer on 25 December 2026: all of the above.

Decided in this proposal:

| Choice | Reason |
|---|---|
| The marks in the README come first | They are true today and need no trial |
| Ten tickets: four trivial, five bugfixes, one story | Trivial changes and bugfixes are cheap and show the spread. A story is at least two runs and one approval |
| The trial uses the files of a release built on the machine | It tries the installation too. No release was published yet |
| The maintainer reviews and merges | A person merges. The factory's rules about who counts are tried with a real person |
| A fault found is fixed here only when the specs already ask for the right behaviour, with a test that fails first. Another one becomes a change of its own | The trial would otherwise never end |
| The default shares leave room for the largest run measured, and are never above today's 80 | A run that began goes on when the share is reached |
| The automated run uses one small ticket and lets triage choose | Triage is one of the parts to try. A story would cost more and needs an approval |
| It fails when a part is missing, and is not skipped | It has a command of its own, so whoever starts it wants it to run |

Out of scope: trials with Jira, a GitHub App or Codex, whose own suites exist; superprojects; a run in CI, which has no credential for Claude.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `test-harness`: one run with all real parts, only on request, that leaves nothing behind.
- `factory-release`: that run comes before publishing, and parts never tried with the real service are marked.
- `usage-budget`: the defaults come from measured runs, and the documentation names the figures.

### Requirements and findings covered

| Source | What this change does |
|---|---|
| Requirements, section 13, item 17, how the factory is tested | Adds the run with all real parts |
| Build plan, "Usage per ticket", its open point: the figures of real tickets | Measures them and sets the defaults |

It covers no red team finding and changes no decision of section 10. It is no piece of `build-plan.md`; it completes piece 25, the usage budget.

## Impact

- New: the folder `real/` and the script `test:real`. Changed: `README.md`, `docs/testing.md`, `docs/releasing.md`, `docs/usage.md`, `docs/configuration.md`, `docs/jira.md`, `docs/github-app.md`, `docs/codex.md`, and `DEFAULT_BUDGET` in `src/config/machine.ts`.
- When the figures ask for other defaults, the numbers in the spec `machine-configuration`, "What it holds so far", change too. `gate-ci-secrets` changes the same requirement, so task 3.2 says in which order.
- **Cost:** the trial and each automated run use the maintainer's Claude plan. How much is not known: that is what the trial measures.
- **Order:** `gate-ci-secrets` and `hold-edited-ticket-text` come before the factory works in a repo that others can write to or that has secrets in CI. The trial needs neither, on a private repo for tests without secrets.
