# Spec Delta

## ADDED Requirements

### Requirement: A token that can write counts
A job SHALL count as getting write rights when the rights of its token hold `write` for any scope other than `id-token`, or are `write-all`. The rights are those the job states, or else those its workflow states. Rights with a value the factory cannot read SHALL count as write rights. Such a job SHALL keep runs from starting, as a job that uses secrets does, unless it has a gate.

#### Scenario: Escape: a test job that can write
- **WHEN** a job that runs on `pull_request` has `permissions: { contents: write }`, names no secret and has no gate
- **THEN** no run starts in that repo, and the message names the file, the job and `contents`
- **AND** control: with `permissions: { contents: read }` in its place, runs start

#### Scenario: Each scope
- **WHEN** such a job has `packages: write`, `actions: write` or `pull-requests: write` as its only write right
- **THEN** no run starts in that repo, for each of them

#### Scenario: The job decides, not the workflow
- **WHEN** the workflow states `permissions: write-all`, and its only job states `permissions: { contents: read }`
- **THEN** runs start

#### Scenario: Escape: the workflow reads, the job writes
- **WHEN** the workflow states `permissions: { contents: read }`, and a job that runs on `pull_request` states `permissions: { packages: write }`
- **THEN** no run starts in that repo
- **AND** control: without the block of the job, runs start

#### Scenario: A release on the default branch
- **WHEN** a job with `contents: write` runs only on a push to `main`
- **THEN** it does not count, and runs start

#### Scenario: A job that waits for a person
- **WHEN** a job with `contents: write` has `environment: release`, and GitHub says that `release` has required reviewers
- **THEN** runs start

#### Scenario: A job that calls a workflow
- **WHEN** a job that runs on `pull_request` calls another workflow and states `permissions: { contents: write }`
- **THEN** no run starts, and the message names the calling job

### Requirement: Rights that nobody stated count
A job SHALL count as getting write rights when neither it nor its workflow has a `permissions` block. The rights of its token are then a setting of the repo or its organization, which the factory cannot read. The message SHALL name the file and the job, and SHALL show the block to add.

#### Scenario: Escape: no block
- **WHEN** the job `unit` of `test.yml` runs on `pull_request`, and neither it nor the workflow has a `permissions` block
- **THEN** no run starts in that repo, and the message names `test.yml`, `unit` and `permissions: { contents: read }`
- **AND** control: with that block on the workflow, runs start

#### Scenario: A block that gives nothing
- **WHEN** the workflow states `permissions: {}` or `permissions: read-all`
- **THEN** its jobs do not count for their rights

### Requirement: A runner that is not GitHub's own counts
A job SHALL count as running on a runner of the repo's own when its `runs-on` is anything but labels of GitHub's hosted runners that the factory knows: `self-hosted`, a runner group, a label it does not know, or a value it cannot read. A value taken from the job's matrix SHALL be read from the matrix when the matrix writes its values out. Such a job SHALL keep runs from starting unless it has a gate.

#### Scenario: Escape: a runner of the repo's own
- **WHEN** a job that runs on `pull_request` has `runs-on: [self-hosted, linux]`, names no secret and states `permissions: { contents: read }`
- **THEN** no run starts in that repo, and the message names the file, the job and the runner
- **AND** control: with `runs-on: ubuntu-latest`, runs start

#### Scenario: A matrix of GitHub's runners
- **WHEN** a job has `runs-on: ${{ matrix.os }}`, and its matrix writes out `os: [ubuntu-latest, windows-latest, macos-latest]`
- **THEN** it does not count for its runner

#### Scenario: Escape: a matrix with a runner of the repo's own
- **WHEN** the matrix writes out `os: [ubuntu-latest, builder]`
- **THEN** no run starts in that repo
- **AND** control: without `builder`, runs start

#### Scenario: A group, and a value that cannot be read
- **WHEN** a job has `runs-on: { group: large }`, or `runs-on: ${{ vars.RUNNER }}`
- **THEN** no run starts in that repo, and for the second the message says that the runner could not be read

#### Scenario: Escape: a called workflow of the same repo
- **WHEN** a job that runs on `pull_request` calls `./.github/workflows/build.yml`, whose job has `runs-on: self-hosted`
- **THEN** no run starts in that repo, and the message names `build.yml` and its job
- **AND** control: when that job has `runs-on: ubuntu-latest`, runs start

#### Scenario: A called workflow that is not there
- **WHEN** a job calls a workflow of the same repo whose file is missing or cannot be read
- **THEN** the job counts for its runner

#### Scenario: A job that waits for a person
- **WHEN** a job on `self-hosted` has an environment with required reviewers
- **THEN** runs start

### Requirement: Rights and runners have their own acceptance
With `ci_rights: accepted` on a project, a job that gets write rights SHALL keep no run from starting in its repos and no push from being sent. With `ci_runners: accepted`, a job on a runner of the repo's own SHALL NOT. Neither SHALL cover another kind. Both SHALL be read again before each pass and at each push, and SHALL be security settings. At its start `wozka watch` SHALL name the jobs of each accepted kind.

#### Scenario: Rights accepted while the watcher runs
- **WHEN** a repo is refused only for a job without a `permissions` block, and the developer sets `ci_rights` to `accepted`
- **THEN** its waiting tickets start at the next pass, and at its next start `wozka watch` names the job and that the developer accepted it

#### Scenario: Escape: one kind accepted, another found
- **WHEN** a project holds `ci_runners: accepted`, and a job of its repo runs on `self-hosted` with `contents: write` and no gate
- **THEN** no run starts, and the message names the write right and `ci_rights`
- **AND** control: with `ci_rights: accepted` too, runs start

#### Scenario: Escape: a file that cannot be judged
- **WHEN** a project holds only `ci_secrets: accepted`, and a file in `.github/workflows/` of its repo is no YAML
- **THEN** no run starts, because what its jobs get cannot be told
- **AND** control: with `ci_rights` and `ci_runners` accepted too, runs start

#### Scenario: Escape: a session accepts
- **WHEN** a session asks through the MCP server to set `ci_rights` or `ci_runners` to `accepted`
- **THEN** the file stays as it was, no run starts, and a request waits for the developer
- **AND** control: once the developer confirms the request, runs start

### Requirement: Each push is judged at the push
Before the factory sends a push, it SHALL judge the workflows for that push: the files of the commit it sends, the name of the branch it sends to, the base branch of the ticket, and the default branch as GitHub names it then. For the events of a pull request it SHALL judge the files of the base branch as GitHub has it then too. The rules, gates and acceptances SHALL be those that count before a run starts.

#### Scenario: Escape: a base branch with its own workflow
- **WHEN** a ticket's base branch is `develop`, and `deploy.yml` there has a job with secrets on `pull_request` with `branches: [develop]`, which the default branch does not have
- **THEN** the push of the ticket's branch sends nothing, and the step names `deploy.yml` and the job
- **AND** control: the same ticket with the base branch `main` is pushed

#### Scenario: Escape: a spec branch from before the gate
- **WHEN** the commit of a spec branch holds a `test.yml` whose job with secrets runs on `push` without a gate, and the default branch has the gate by now
- **THEN** the push of `spec-fix` sends nothing
- **AND** control: a spec branch whose commit holds the gate is pushed

#### Scenario: Escape: a workflow added during the run
- **WHEN** the base branch gets a job with secrets on `pull_request` and no gate while a run is at work, and the run pushes
- **THEN** nothing is sent
- **AND** control: without that job, the push goes through

#### Scenario: The exact name
- **WHEN** a job with secrets has the condition `github.head_ref != 'wozka/12-fix-cart'`, and the push goes to `wozka/12-fix-cart`
- **THEN** the job does not count for that push

#### Scenario: An environment at the push
- **WHEN** a job with secrets has `environment: ci`, and GitHub says at the push that `ci` has required reviewers
- **THEN** the push goes through

#### Scenario: No answer about an environment
- **WHEN** GitHub gives no answer about that environment at the push
- **THEN** nothing is sent, and the step fails and says so

### Requirement: A push that fails the check sends nothing
When the check at the push finds, for a branch that the factory made, a job of a kind the project did not accept, the factory SHALL send nothing: no commit, no LFS file and no new branch. For a ticket with several repos it SHALL send nothing to any of them. The step SHALL fail and name the repo, the file, the job, what the job gets and the ways out.

#### Scenario: Escape: a job that can write, at the push
- **WHEN** the commit a `bugfix` run pushes holds a workflow whose job runs on `push` with `contents: write` and no gate
- **THEN** GitHub has no new branch and no new commit, and the step fails and names the file and the job
- **AND** control: with `permissions: { contents: read }` on that job, the branch is pushed

#### Scenario: A workflow file that cannot be read
- **WHEN** the commit holds a file in `.github/workflows/` that is no YAML
- **THEN** nothing is sent, and the step names the file

#### Scenario: Several repos
- **WHEN** a ticket of a superproject pushes in two repos, and the check finds such a job in the second
- **THEN** nothing is sent to either

#### Scenario: Accepted
- **WHEN** the project holds `ci_rights: accepted`, and the only finding is a job without a `permissions` block
- **THEN** the push goes through

### Requirement: A message says what each job gets
A message about a finding, before a run or at a push, SHALL say for each job what it gets: secrets, a token that can write with its scopes or that no rights are stated, or a runner of the repo's own. For each kind found it SHALL name the ways out: a gate, for rights the block to add, and the key that accepts that kind. It SHALL say "may" where the factory could not tell.

#### Scenario: Two kinds in one job
- **WHEN** the job `e2e` of `test.yml` names a secret and has no `permissions` block
- **THEN** the message names `test.yml`, `e2e`, both kinds, `ci_secrets` and `ci_rights`

#### Scenario: A label the factory does not know
- **WHEN** a job has `runs-on: fast-linux`
- **THEN** the message says that it may run on a runner of the repo's own

### Requirement: Rights, runners and the limits are documented
The documentation SHALL show the `permissions` block to copy, SHALL list the runner labels that the factory takes for GitHub's own with the day they were taken from GitHub's documentation, SHALL say that an acceptance also covers a pull request that was handed over, and SHALL name what the check does not see: a workflow of another repo that a job calls, a runner of the repo's own under a label of GitHub's, workflows that something else starts, and a base branch that is moved during a run.

#### Scenario: Copied from the documentation
- **WHEN** a person copies the `permissions` block of `docs/github.md` to a workflow without one
- **THEN** the check finds nothing about its rights

#### Scenario: The labels
- **WHEN** a test compares the labels in `docs/github.md` with those of the code
- **THEN** they are the same

## MODIFIED Requirements

### Requirement: No run starts without a gate
In a repo with a job that has no gate and that uses secrets, gets write rights or runs on a runner of the repo's own, of a kind the project did not accept, the factory SHALL start no run and continue none. The repo SHALL still be read, and its events SHALL stay new. A ticket that works in several repos SHALL start only when none of the repos it can push to is refused. A run that is active SHALL NOT be ended.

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

#### Scenario: Refused for rights alone
- **WHEN** `wozka watch` starts, and the only job of `github.com/acme/webshop` that runs for a factory branch names no secret and has no `permissions` block
- **THEN** a line names the repo, the file, the job and the ways out, and a ticket triggered there starts nothing

### Requirement: The developer can accept the risk
With `ci_secrets: accepted` on a project, a job that uses secrets SHALL keep no run from starting in its repos and no push from being sent. It SHALL NOT cover a job that gets write rights or that runs on a runner of the repo's own. The setting SHALL be read again before each pass and at each push, and SHALL be a security setting. At its start `wozka watch` SHALL name the jobs that give secrets to the factory's branches, and that the developer accepted it.

#### Scenario: Accepted while the watcher runs
- **WHEN** a repo is refused only for a job that uses secrets, and the developer sets `ci_secrets` to `accepted`
- **THEN** its waiting tickets start at the next pass

#### Scenario: Escape: a session accepts
- **WHEN** a session asks through the MCP server to set `ci_secrets` to `accepted`
- **THEN** the file stays as it was, no run starts, and a request waits for the developer
- **AND** control: once the developer confirms the request, runs start

#### Scenario: Another project
- **WHEN** only one of two projects has the setting
- **THEN** the repos of the other are judged as before

#### Scenario: Escape: accepted before rights counted
- **WHEN** a project holds `ci_secrets: accepted` from an earlier version, and its job with secrets has no `permissions` block
- **THEN** no run starts in its repos, and the message names the job, its rights and `ci_rights`
- **AND** control: with a `permissions` block that gives read rights only, runs start as before
