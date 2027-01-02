# Willy Wozka Software Factory

A "Spec In, PR Out" factory: a ticket goes in, a pull request comes out, a human merges. TypeScript on Bun, built on Archon (workflow engine) and Docker Sandboxes (sbx).

## Design docs

The design lives in `docs/factory/`. Read the relevant doc before proposing or implementing a change.

| Doc | Role |
|---|---|
| `requirements.md` | Current reference: requirements and decisions as they stand |
| `configuration.md` | Current reference: machine configuration, triage, `WOZKA.md` |
| `build-plan.md` | What is built in the first round, in which layers and order |
| `red-team-review.md` | Security findings and the decisions taken on them |
| `review-decisions.md`, `design-review.md` | Records of their date: options considered |
| `spike-2-github.md`, `orchestrator-evaluation.md` | Records: spike results and how the engine was chosen |

Rules for reading them:

- Where docs disagree, `requirements.md` wins, then `configuration.md`. The reviews and spike reports are history.
- The docs refer to each other as `claude/<name>.md`; that is `docs/factory/<name>.md` here.
- Markers matter: **(proposed)**, **(leaning)**, **(unverified)** and **(open)** are not decisions. Do not build on them without asking.
- Section 13 of `requirements.md` lists what is undecided. Ask before deciding any of it.

## Working with OpenSpec

- Planned work goes through OpenSpec (`openspec/changes/`): one change per piece of `build-plan.md` (pieces are numbered 1 to 26), not one change for a whole layer.
- Follow the build plan's suggested order: layer 1 first, starting with its experiments.
- Each proposal names the requirement sections and red team findings it implements.
- Security decisions in section 10 of `requirements.md` each need an escape test; include it in the change's tasks.

## Commits and pull requests

- Commit messages and PR titles you write follow Conventional Commits: `type(scope): description`. Types: `feat`, `fix`, `refactor`, `test`, `docs`, `build`, `ci`, `chore`.
- The scope is optional and names the area changed, e.g. `cli`, `state`, `worktree`, `sandbox`, `guard`, `poller`, `engine`, `triage`, `jira`, `openspec`.
- Write the description in the imperative, lowercase, with no trailing period. Examples: `feat(guard): refuse unapproved .archon content`, `docs(openspec): archive worktree-manager`.
- Leave git's generated merge messages as they are.

## Tests

- While you work, run `bun run typecheck`, `test/engine-boundary.test.ts`, and the test files for what you changed and for behaviour that the change could break: `bun --no-env-file test --preload ./test/cleanup.ts ./test/<name>.test.ts`. Name the files. Do not use `bun test --changed`: it selects most of the suite for a file in `src/`, and nothing for a stand-in, a driver or a doc.
- After a change of a stand-in, a driver or a helper in `test/`, search for the tests that use it. After a change of docs, run `test/*-docs.test.ts`.
- Do not run all unit tests or all end-to-end tests locally: CI does, for each pull request and each push to `main`. The exception is code that behaves differently on macOS, which CI tries only at night: how programs are started, credentials, and install and update. Then run all unit tests once on a Mac, at the end.
- Say which tests you ran and what is left to CI. The work is done when CI passes, not when the pull request is open. When CI fails, run only the test that failed.

`docs/testing.md` describes all suites and what runs when.

## Public repo

- This repo is public. Keep secrets, tokens, internal details (company settings, findings about specific machines), hostnames, internal URLs, IPs, account ids, personal paths, and real names, emails and domains out of code, fixtures, docs, commit messages and PR descriptions.
- In examples use made-up values, such as `ana@acme.example`.
- Machine settings belong in the machine configuration outside the repo, credentials in the OS keychain (`configuration.md`, section 3).

## Rules

Never claim more than is true.
