# Proposal

## Why

The factory pushes a ticket's branch to the repo itself, with the developer's account, so GitHub runs the repo's CI for it with the repo's secrets. The code on that branch was written by an agent and read by nobody. One line in a test or a script can send every secret of CI away, before the pull request is opened. The sandbox does not help, because CI runs on GitHub's machines.

It was decided on 15 December 2026 that CI jobs with secrets wait for a human (`docs/factory/requirements.md`, section 7; red team finding 1, critical). Of that, only the refusal of changes in `.github/workflows/` was built. It is finding 1 of the design audit of 24 December 2026. The maintainer chose its option A, "Check at Setup and Refuse", on 25 December 2026.

## What Changes

- **BREAKING: no run starts in a repo whose CI would give secrets to the factory's branches without waiting for a person.** The factory reads the workflows of GitHub Actions on the base branch when `wozka watch` starts, and looks for changes while it runs. It names each job and what to do. A repo that works today stops until a gate is added or the developer accepts the risk.
- **A gate is recognised in two forms**: a condition on the job that keeps it from running for the factory's branches until somebody adds a label to the pull request, and a GitHub environment with required reviewers.
- **The developer can accept the risk for a project**, with `ci_secrets: accepted` in the machine configuration, for example when the secrets are for tests only. `wozka watch` says so at each start.
- **`wozka config` says what the check found** when a repo is added.
- **More files that decide what CI runs are never committed**: `.github/actions/` and the files of other known CI systems.
- **The docs warn about every ticket**, not only about Dependabot, and show the gate to copy.

Decided by the maintainer on 25 December 2026: refuse, with a gate or a recorded acceptance as the ways out; the wider refusal of commits; the warning in the docs.

Decided in this proposal:

| Choice | Reason |
|---|---|
| The gate is a condition in the repo's own workflow, added by a person | It was proposed on 15 December 2026, and the chosen option builds on it. The factory's token cannot change workflow files, and required reviewers on an environment need GitHub Enterprise for a private repo |
| The factory takes the label's name from the condition, `ci-ok` in the docs | No setting to keep the same in two places |
| An environment with required reviewers counts as a gate too | It is the better gate where GitHub offers it, as for a public repo. Without it such a repo would have to accept a risk that it does not have |
| `contains(github.event.pull_request.labels.*.name, …)` is no gate | The label stays after the next push, so code that nobody approved would run. The decision of 15 December 2026 says that the approval is for one commit |
| Being unable to judge a workflow counts as no gate | A mistake then leads to a refusal that somebody sees |
| `GITHUB_TOKEN` alone does not count as a secret, `id-token: write` does | Every job has the first. The second gets credentials of a cloud. The docs say to give the first read rights only |
| The repo is still read while it is refused | Nothing is lost: the events wait, as they do when an app cannot post |
| The workflows are looked at again every 10 minutes, not only at the start | A watcher runs for days. The question costs nothing while nothing changed, and an added gate then counts without a restart |
| Other CI systems are named and not judged | The factory cannot see what secrets they give to a branch. Refusing would stop repos for a file that may be unused |

Out of scope:

- **Pull requests handed to the factory.** Their branch is not the factory's, so the gate by branch does not cover them. Section 7 of the requirements calls this not solved, and `docs/pull-requests.md` keeps saying so.
- Workflows on the base branch that a finished run starts (`workflow_run`), or a comment (`issue_comment`). They run code of the base branch, unless they fetch the pull request's. The docs name them.
- Setting the label or adding the gate from the factory.

## Capabilities

### New Capabilities

- `ci-secrets`: whether the CI of a repo gives secrets to code of the factory's branches before a person agreed, and what the factory does about it.

### Modified Capabilities

- `host-steps`: more files that decide what CI runs are never committed.
- `machine-configuration`: a project can hold `ci_secrets`.

### Requirements and findings covered

| Source | What this change does |
|---|---|
| Requirements, section 7, "CI jobs that use secrets wait for a human" | Builds it for the factory's own branches, with the check at setup |
| Red team finding 1 | The gate and the setup check, on which its severity depends, with escape tests |

It is no piece of `build-plan.md`: no piece owned this decision.

## Impact

- New: `src/ci/` for reading and judging workflows. Changed: `src/github/api.ts`, `src/poller/watch.ts`, `src/dispatch/dispatch.ts`, `src/worktree/commit.ts`, `src/config/machine.ts`, `src/config/keys.ts`, `src/control/config-change.ts`, `src/cli/config.ts`, `src/cli/requests.ts`.
- `README.md`, `docs/github.md`, `docs/configuration.md`, `docs/worktrees.md`, `docs/pull-requests.md`, `docs/poller.md`, `docs/testing.md`; the local `docs/factory/requirements.md`, `configuration.md` and `red-team-review.md`, which git ignores.
- No new dependency. No new right for the token, but on a private repo an environment is recognised only with the optional right "Actions: Read".
