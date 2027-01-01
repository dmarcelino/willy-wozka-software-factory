# Proposal

## Why

The sandbox ends at the push. Once the host pushes a branch, the repo's CI runs code that an agent wrote, or that an outsider wrote and the factory pushes as the developer, before anybody has read it. The one check at that point asks a narrow question: does a job get a named secret, on a branch named `wozka/…`, against the default branch, by the workflow files of the default branch. A security audit of this repo on 31 December 2026 (commit `8312224`, kept outside the repo) found four ways past it. For each, what the check lets through was shown with the project's own functions and stand-ins; what GitHub then does with it is from GitHub's documentation and was not tried:

- **A token that can write counts as harmless** (audit finding SEC-001). A job with `contents: write`, or with no `permissions` block at all, can push to the default branch or publish a package. Then "a human merges" no longer holds for that repo.
- **Own runners are never looked at** (the check part of SEC-004). Agent code then runs inside the network of the runner.
- **The check judges another push than the one that happens** (SEC-002). A pull request that was handed over has another branch name, so a gate by name lets the job run. A hostile dependency update that ran without secrets under Dependabot runs with them once the factory pushes a correct fix. No agent has to misbehave for this. An older spec branch and a base branch other than the default are not judged either.
- **Code can be pushed beside a spec before anybody approved anything** (SEC-028), while the spec pull request says "This pull request holds only the spec."

Six of the audit's twelve attack chains pass through the push in `src/worktree/push.ts`. Judging the exact push there, on the host and outside the model's reach, is the single change with the largest effect.

## What Changes

- **A spec commit and a spec push hold only files under `openspec/`.** `story` and `spec-fix` ask for their commits as spec commits; a change outside `openspec/` refuses the commit and names the files. The push to the spec branch looks at each commit it would add, so a file that one commit adds and a later one removes is refused too.
- **BREAKING: write rights and a missing `permissions` block are findings of the CI check.** A job that can run for a factory branch and whose token has any write right, or whose rights nobody stated, keeps runs from starting, like a job with secrets. A repo that works today stops until a workflow says `permissions: { contents: read }`, the job gets a gate, or the developer accepts it.
- **BREAKING: a runner that is not GitHub's own is a finding.** `self-hosted`, a runner group, a label the factory does not know, and a `runs-on` it cannot read.
- **Each kind is accepted by its own key**, per project: `ci_rights: accepted` and `ci_runners: accepted`, beside `ci_secrets`. Both are security settings.
- **BREAKING: every push is judged at the push.** Just before it sends, the factory judges the workflow files of the commit it pushes, for the real branch name and the real base branch. A push to a branch of the factory's that fails is refused: nothing is sent, and the step fails with the file, the job and the ways out.
- **The fix of a handed-over pull request goes beside its branch when CI there would give something away.** The factory then pushes the same commit to `wozka/pr-<n>-fix`, opens a pull request from it into the handed-over branch, and says so on the handed-over pull request. A person's merge of that pull request is the approval. A later run builds on the fix while it waits. Nothing changes for a repo whose jobs give nothing to that branch: the fix goes to the branch as today, with no new human step.
- **The docs say what is checked now**, and what still is not.

### Decided by the maintainer on 31 December 2026

| Question | Decision |
|---|---|
| Which pushes are judged at the push | Every push: ticket branches, spec branches and handed-over branches |
| How the new findings are accepted | Two new keys, `ci_rights` and `ci_runners`. `ci_secrets: accepted` keeps its meaning, so nothing a developer accepted before is widened without a word |
| How far the delivery beside the branch goes | A branch, a pull request of the factory's, and later runs that build on the waiting fix |

The three changes themselves, and that the push is judged in `src/worktree/push.ts`, are the maintainer's request.

### Decided in this proposal

| Choice | Reason |
|---|---|
| Any finding that the project did not accept sends the fix beside the branch, also a finding about a runner | One rule for all three kinds. Code that nobody read on a runner inside a network is the same risk on a handed-over branch as on the factory's own |
| An accepted kind is no finding at the push either, also on a handed-over branch | With the kind accepted, CI gives the same to the `wozka/` branch, so going beside the branch would protect nothing. The docs say that an acceptance covers handed-over pull requests |
| `id-token: write` stays a finding about secrets, and is none about rights | It gets credentials of a cloud, not rights on the repo. A project that accepted it would otherwise have to accept twice. `write-all` counts for both |
| `runs-on: ${{ matrix.<key> }}` is read from the matrix when its values are written out | It is the most common form. Without it, most repos with a matrix would be refused for nothing |
| The runners of a workflow that a job calls are read when that workflow is in the same repo. One in another repo is not judged | Its file cannot be read with the repo's token. Refusing every such repo would push developers to accept runners altogether. The docs name the gap |
| The rights of a called workflow are judged at the job that calls it | GitHub caps them there. The message says to add the block to the calling job |
| The commit asks to be a spec commit with a flag, `--spec`, and the push enforces it | A developer's own workflow can lack the flag. The push to the spec branch is the same for every workflow |
| The allowed place is `openspec/`, not only the change's folder | It is what the maintainer asked for. The setup of OpenSpec writes `openspec/config.yaml`, in the same branch |
| The factory replaces a fix branch of its own that no longer fits, by deleting it only while GitHub has it at the factory's last commit | A numbered second branch would leave a stale pull request open. Nothing of anyone else is lost: commits of others on it keep it |
| Comments on the fix pull request start nothing | It is no thread of the ticket. The review loop stays on the pull request that was handed over, and the fix pull request says so |
| The requirements stay in `ci-secrets` and `pull-request-tickets` | Renaming a capability is not part of this change. `ci-secrets` already owns what CI gives to code that nobody read |
| A refused push fails the run. The check before a run starts stays as it is | The earlier check keeps most runs from being paid for and then refused. The push decides, because only there the commit, the branch and the base are known |

### Out of scope

- Workflows that something else starts, such as `workflow_run`, `issue_comment` or `workflow_dispatch` (audit finding SEC-014). They stay in the docs under what the check does not see.
- Whether the base branch is protected (SEC-015), and facts of the host at the top of a pull request (SEC-012).
- A setting that gates every CI job of a private repo, and limits on the size of a commit.
- A person's commits on a spec branch. They are taken by their net change, as before: they are on GitHub already, and the factory's push adds none of them.
- Reading the pull request's base branch from GitHub once more at the push. The base is the one recorded when the run began.
- The other findings of the audit.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `ci-secrets`: write rights, unstated rights and own runners are findings; each kind has its own acceptance; every push is judged at the push for its real branch, base and commit.
- `host-steps`: a commit can be asked for as a spec commit; the push to the spec branch adds only files of the spec; the push step can deliver beside a handed-over branch.
- `default-workflows`: `story` and `spec-fix` ask for spec commits; the fix command does not promise that CI runs again.
- `pull-request-tickets`: a fix goes to the branch or to a pull request of the factory's beside it; that pull request is left alone; a later run builds on a waiting fix.
- `ticket-worktree`: the worktree of a pull request ticket follows the fix branch while it holds the pull request's head.
- `ticket-close`: the fix branch the factory made is deleted at the end.
- `machine-configuration`: a project can hold `ci_rights` and `ci_runners`.
- `state-store`: the fix branch of a pull request ticket is kept.

### Requirements and findings covered

| Source | What this change does |
|---|---|
| Requirements, section 7, "CI jobs that use secrets wait for a human", which says of handed-over pull requests "this is not solved" | Solves it for a pull request whose branch is in the repo: the factory does not push there when a job would get secrets, write rights or an own runner |
| Requirements, section 2, "Handing over a PR allows the factory to push to that PR's branch" | Narrows it: only when the check finds nothing for that branch |
| Requirements, section 9, "Fixed host steps commit and push, only to the ticket's own branch" | Adds the fix branch of a pull request ticket, whose name the factory computes too |
| Red team finding 1, and its mitigation "Set the default `GITHUB_TOKEN` in CI to read-only" | The check now enforces what the docs only advised, with escape tests |
| Audit of 31 December 2026: SEC-001, SEC-028 | Closed, with the audit's proofs as escape tests |
| The same audit: SEC-002 | Closed for the three pushes it names. Left: a base branch that somebody moves during a run |
| The same audit: SEC-004 | The runner check only. Code on GitHub's own runners with an open network is as before |

It is no piece of `build-plan.md`. Section 13 of the requirements leaves nothing of this undecided.

## Impact

- Changed: `src/ci/judge.ts`, `read.ts`, `gates.ts`, `said.ts`; `src/worktree/push.ts`, `commit.ts`, `worktrees.ts`, `clone.ts`; `src/host-steps/host-steps.ts`; `src/engine/built-in.ts`; `src/pull/decide.ts`, `records.ts`; `src/dispatch/dispatch.ts`; `src/close/close.ts`; `src/outgoing/text.ts`; `src/config/machine.ts`, `keys.ts`; `src/control/settings.ts`; `src/mcp/tools.ts`; `src/state/store.ts`; `src/cli/` for the flag and the help.
- The state gets one new table, so an older release refuses a store that this one wrote, as with every change of its form.
- `README.md`, `docs/github.md`, `docs/pull-requests.md`, `docs/configuration.md`, `docs/poller.md`, `docs/stories.md`, `docs/workflows.md`, `docs/worktrees.md`, `docs/review.md`, `docs/state.md`, `docs/testing.md`; the local `docs/factory/requirements.md` and `red-team-review.md`, which git ignores; and the audit report in `.scratch/`, which git ignores too.
- No new dependency and no new right for the token. An environment with required reviewers on a private repo is seen only with the optional right "Actions: Read", as today.
- Repos stop that ran before: those with a job for factory branches that has no `permissions` block, a write right or an own runner. That is the decision. The message names the file, the job and the line to add.
