# Willy Wozka Software Factory

A "Spec In, PR Out" factory: a ticket goes in, a pull request comes out, a human merges. TypeScript on Bun, built on Archon (workflow engine) and Docker Sandboxes (sbx).

<!-- ## Design docs -->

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

- One OpenSpec change per piece of `build-plan.md` (pieces are numbered 1 to 26), not one change for a whole layer.
- Follow the build plan's suggested order: layer 1 first, starting with its experiments.
- Each proposal names the requirement sections and red team findings it implements.
- Security decisions in section 10 of `requirements.md` each need an escape test; include it in the change's tasks.

## Public repo

This repo is public. Internal details (company settings, findings about specific machines, tokens, paths) stay out of committed files.
