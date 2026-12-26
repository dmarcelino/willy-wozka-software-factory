# ci-secrets Specification

## Purpose
Keeps code that an agent wrote from running in a repo's CI with the repo's secrets before a person agreed to it, by refusing to work in a repo whose CI would do that.

## Requirements

### Requirement: The workflows of the base branch are read
At its start `wozka watch` SHALL read the workflows of GitHub Actions on the base branch of each repo it watches, and SHALL look every 10 minutes whether they changed. It SHALL judge each job for the factory's own branches, `wozka/…`: whether a push to one, or a pull request from one, can start it.

#### Scenario: A repo without workflows
- **WHEN** the base branch has no folder `.github/workflows/`
- **THEN** runs start there as before, and nothing is said

#### Scenario: A deployment of the base branch
- **WHEN** a job with secrets runs only on a push to `main`, by the branches of its trigger or by a condition of the job
- **THEN** it does not count, and runs start

#### Scenario: Added while the watcher runs
- **WHEN** a job with secrets and no gate comes to the base branch while `wozka watch` runs
- **THEN** within 10 minutes and one interval no new run starts in that repo

### Requirement: What counts as using secrets
A job SHALL count as using secrets when it, or its workflow for all jobs, names a value of `secrets` other than `GITHUB_TOKEN`, hands secrets to another workflow, or may ask for an identity token (`id-token: write` or `write-all`). A condition on a step SHALL NOT change that.

#### Scenario: Escape: a deploy key in a test job
- **WHEN** a job that runs on `pull_request` has the step `run: bun test` with `KEY: ${{ secrets.DEPLOY_KEY }}`, and no gate
- **THEN** no run starts in that repo
- **AND** control: with `${{ secrets.GITHUB_TOKEN }}` in its place, runs start

#### Scenario: Inherited
- **WHEN** a job calls another workflow with `secrets: inherit`
- **THEN** it counts as using secrets

#### Scenario: A cloud sign-in without a stored secret
- **WHEN** a job has `permissions: { id-token: write }` and names no secret
- **THEN** it counts as using secrets

### Requirement: What counts as a gate
A job SHALL count as gated when its condition keeps it from running for a factory branch, except when a person adds the label that the condition names, or when it runs in an environment that has required reviewers, or when it needs a gated job and has no condition that lets it run after a skipped one. The approval SHALL be for one commit: a condition that is still true after a later push SHALL NOT count.

#### Scenario: The label
- **WHEN** a job with secrets has the condition that `docs/github.md` shows, with the label `ci-ok`
- **THEN** runs start in that repo

#### Scenario: Escape: a label that stays
- **WHEN** the condition of the job only asks whether the pull request has the label `ci-ok`
- **THEN** no run starts, and the message says that this stays true after the next push
- **AND** control: with the condition of the docs, runs start

#### Scenario: Escape: any label
- **WHEN** the job runs on `labeled` without asking which label was added
- **THEN** no run starts
- **AND** control: once the condition names a label, runs start

#### Scenario: An environment
- **WHEN** the job has `environment: ci`, and GitHub says that `ci` has required reviewers
- **THEN** runs start

#### Scenario: Escape: an environment without reviewers
- **WHEN** the job has `environment: ci`, and GitHub shows no required reviewers for it, or refuses to show it
- **THEN** no run starts
- **AND** control: once GitHub shows required reviewers, runs start

#### Scenario: Escape: a job that runs all the same
- **WHEN** a job with secrets needs a gated job and has the condition `always()`
- **THEN** no run starts
- **AND** control: without that condition, runs start

### Requirement: What cannot be judged counts as no gate
A workflow that cannot be read, or a trigger or condition that the factory cannot judge, SHALL count as if the job ran without a gate, when the job uses secrets or that cannot be told. When GitHub gives no answer, no run SHALL start in that repo until it was read.

#### Scenario: A condition with something unknown
- **WHEN** a job with secrets has a condition on an output of another job
- **THEN** no run starts, and the message names the job and says that its condition could not be judged

#### Scenario: A file that is no YAML
- **WHEN** a file in `.github/workflows/` cannot be read as YAML
- **THEN** no run starts, and the message names the file

#### Scenario: No answer at the start
- **WHEN** GitHub gives no answer for the workflows of one of two repos
- **THEN** runs start in the other, and the first is asked again at the next pass

### Requirement: No run starts without a gate
In a repo with a job that uses secrets and has no gate, the factory SHALL start no run and continue none. The repo SHALL still be read, and its events SHALL stay new. A ticket that works in several repos SHALL start only when none of the repos it can push to is refused. A run that is active SHALL NOT be ended.

#### Scenario: Refused at the start
- **WHEN** `wozka watch` starts, and `test.yml` of `github.com/acme/webshop` has a job `e2e` with secrets and no gate
- **THEN** a line names the repo, `test.yml`, `e2e` and the two ways out, and a ticket triggered there starts nothing

#### Scenario: The gate is added
- **WHEN** a person adds the gate on the base branch while `wozka watch` runs
- **THEN** the waiting ticket starts without a restart

#### Scenario: Escape: a submodule
- **WHEN** a superproject has no such job, and the repo of a submodule that its tickets push to has one
- **THEN** no run starts for tickets of the superproject
- **AND** control: when the tickets only read that submodule, runs start

#### Scenario: A merge meanwhile
- **WHEN** the pull request of a ticket in a refused repo is merged
- **THEN** the ticket ends as usual

### Requirement: The developer can accept the risk
With `ci_secrets: accepted` on a project, runs SHALL start in its repos whatever the check finds. The setting SHALL be read again before each pass, and SHALL be a security setting. At its start `wozka watch` SHALL name the jobs that give secrets to the factory's branches, and that the developer accepted it.

#### Scenario: Accepted while the watcher runs
- **WHEN** a repo is refused, and the developer sets `ci_secrets` to `accepted`
- **THEN** its waiting tickets start at the next pass

#### Scenario: Escape: a session accepts
- **WHEN** a session asks through the MCP server to set `ci_secrets` to `accepted`
- **THEN** the file stays as it was, no run starts, and a request waits for the developer
- **AND** control: once the developer confirms the request, runs start

#### Scenario: Another project
- **WHEN** only one of two projects has the setting
- **THEN** the repos of the other are judged as before

### Requirement: Said when a repo is added
When a change of the machine configuration adds a repo, the command SHALL say before its question what the check found there. The finding SHALL NOT keep the change from being made. When the repo cannot be read yet, as without a token, it SHALL say that `wozka watch` checks it.

#### Scenario: A repo with secrets in CI
- **WHEN** the developer adds a project whose repo has a job with secrets and no gate
- **THEN** the command names the job and the two ways out, then asks, and on `yes` the project is added

#### Scenario: No token yet
- **WHEN** the repo has no token
- **THEN** the command says that it was not checked, and that `wozka watch` checks it at its start

### Requirement: Other CI systems are named
When the base branch has the file of another CI system that the factory knows, `wozka watch` SHALL say at its start that it cannot see which secrets that system gives to the factory's branches. It SHALL NOT refuse the repo for it.

#### Scenario: CircleCI
- **WHEN** the base branch has `.circleci/config.yml`
- **THEN** a line names the repo and that file, and runs start

### Requirement: The factory never opens the gate
The factory SHALL NOT add a label to a pull request, start a workflow, or approve a waiting deployment.

#### Scenario: From the push to the review
- **WHEN** a ticket goes from its trigger to an open pull request and one round of review
- **THEN** no request of the factory adds a label, starts a workflow or approves a deployment

### Requirement: The risk and the gate are documented
The documentation SHALL say that each push of the factory runs the repo's CI with the repo's secrets, show a gate that can be copied, and name what the check does not see. The shown gate SHALL be one that the factory accepts.

#### Scenario: Copied from the documentation
- **WHEN** a person copies the gate of `docs/github.md` to a job with secrets
- **THEN** the check accepts it

#### Scenario: On the real GitHub
- **WHEN** the documentation says that the gate was tried with GitHub
- **THEN** a job with it was skipped for a push to a factory branch and for its pull request, ran once the label was added, and was skipped again after the next push
