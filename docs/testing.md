# Testing

There are six suites. They differ in what they need.

| Command | Folder | Needs | Runs in CI |
|---|---|---|---|
| `bun run test` | `test/` | Bun and the git of your system. `git-lfs` for some tests | As `bun run test:ci`: [below](#what-runs-in-ci) |
| `bun run test:e2e` | `e2e/` | The Archon package: [releasing.md](releasing.md), "Build one locally" | Yes: [below](#what-runs-in-ci) |
| `bun run test:sandbox` | `sandbox/` | sbx ready, and the files of a release | In a workflow of its own, on Linux: [below](#the-sandbox-suite-in-ci) |
| `bun run test:github` | `github/` | A repo on GitHub made for tests, and a token for it. Skipped unless you name the repo | No |
| `bun run test:jira` | `jira/` | A Jira project made for tests, and a token for its site. Skipped unless you name the project | No |
| `bun run test:real` | `real/` | Everything real: the files of a release, sbx, your Claude plan, and a repo on GitHub made for tests. [Below](#the-run-with-every-part-real) | No |

`bun run test` runs eight test files at a time, each in a process of its own (`--parallel=8`). The tests start many programs, git above all and the stand-ins for sbx and Archon, and that keeps the processor busy. So CI, whose runner has few cores, runs the same tests four files at a time with `bun run test:ci`, and spreads them over several jobs (`--shard`), which together run every file. It runs `bun run test:e2e` three files at a time. A test that sets no limit of its own may take 30 seconds there, and 5 on your machine, because the runner with macOS is slow. A test must therefore not count on a file that ran before it, nor on anything outside its own temporary folders, nor on how many files run beside it: a test that fails only under load waits for a fixed time somewhere, and is fixed to wait for its condition instead.

The slowest files start first. `test/timings.json` holds each file's duration from a local run, and both commands read it. CI also spreads the files over its jobs by it, so that they take about the same time. A file it does not name still runs.

`e2e/timings.json` does the same for `bun run test:e2e`. Write it again when a file there gets much longer, or is renamed, split or deleted, with the package and the variables of [releasing.md](releasing.md#build-one-locally), and commit it:

```bash
bun run test:e2e:timings
```

It runs all end-to-end tests, three files at a time, and drops the durations of test files that are gone. A unit test fails while the durations name a file that is gone. When only that is wrong, delete its line by hand.

In a file with tests that run at the same time, the durations of its tests add up to more than the file takes. So look at this file, not at the sum.

No test file may take longer than 4 minutes in a full local run at eight files at a time. To check it, and to write the durations again:

```bash
bun run test:timings
```

It runs the unit tests as `bun run test` does, writes `test/timings.json`, drops the durations of test files that are gone, and fails when a file took longer than 4 minutes, naming each such file with its duration. It names them also when a test failed. Run it after you add many tests to a file, or when a run feels slow, and commit the new `test/timings.json`. Split a file over the limit in two by its `describe` blocks, with the set-up both halves use in a file `test/<area>-at.ts`, as `test/pull-at.ts` is, and change the docs that name its tests. CI does not check the limit: its runner is slower.

## What runs in CI

| When | What | Where | Workflow |
|---|---|---|---|
| A pull request, and each push to `main` | The type check | Linux arm64 | `ci.yml` |
| | The unit tests, in 6 parts | Linux arm64 | |
| | The end-to-end tests, in 3 parts | Linux x64 | |
| | The tests with the real keyring | Linux x64 | |
| Each push to `main`, and a pull request with the label `sandbox` | [The sandbox suite](#the-sandbox-suite-in-ci) | Linux x64 | `sandbox.yml` |
| Every night, when `main` changed | The unit tests in 3 parts, the type check, the end-to-end tests and the build | macOS, Linux x64, Linux arm64 | `nightly.yml`, which calls `platforms.yml` |
| | The tests with the real keyring | Linux x64, Linux arm64 | |
| | The release, put together from the files of each platform | Linux x64 | |
| A version tag | All that runs at night, then the release on a real sandbox, after an approval | As at night, and Linux x64 | `release.yml`, which calls `platforms.yml`: [releasing.md](releasing.md) |

The checks of a pull request are to be done in under 10 minutes, so that one can wait for them. Each of their jobs is ended after 15. They do not run on macOS: its runners are slower, and often none is free. So **a fault that shows only on macOS can reach `main`**, and the night finds it. The same holds for the end-to-end tests on Linux arm64.

**The night** starts at 02:23 UTC, or later when GitHub is busy. It runs nothing when the last successful night was for the commit that `main` is still at. After a night that failed, or for which GitHub had no runner, everything runs again, also without a new commit. Repair a failed night before you start new work: nothing else tries macOS before a release.

To start it by hand, for example after a repair, which always runs everything:

```bash
gh workflow run nightly.yml
```

GitHub switches a schedule off when a public repo had no activity for 60 days. `gh workflow enable nightly.yml` switches it on again.

## Tests that are skipped

A suite that cannot run fails and says what is missing. Some tests can be skipped, and are then reported:

- The tests of Git LFS, when there is no `git-lfs` on your `PATH`: those in `test/git.test.ts`, `test/clone.test.ts`, `test/worktree.test.ts`, `test/github-token.test.ts`, `test/commit-push.test.ts` and `test/smoke-test.test.ts` under a name with "LFS". In CI they fail instead.
- The tests with Claude Code and Codex in `e2e/mcp-clients.test.ts`, unless you ask for them: [below](#the-tests-with-claude-code-and-codex).
- The tests about a disk that sees no upper and lower case, in `test/worktree.test.ts`, on a disk that does see it, as on most Linux machines.
- The test in `e2e/host-step.test.ts` in which a step reads its token from the keyring, on macOS.
- Whether a sandbox gets the SSH agent of the developer can only be shown on a machine where sbx forwards it (`ssh.agentForwardingEnabled`, on by default).

## The tests with the real keyring

On Linux the factory keeps credentials in the keyring of your session. The unit tests use stand-ins for its programs. On Linux the same tests can run with the real ones:

```bash
WOZKA_TEST_KEYRING=1 bun --no-env-file test --preload ./test/cleanup.ts ./test/keyring.test.ts
```

They need `dbus-daemon`, `gnome-keyring-daemon`, `busctl` and `secret-tool` in `/usr/bin`. They start a bus and a keyring of their own in a temporary folder, with made-up values, and refuse any other bus, so your own keyring is not used. CI runs them on GitHub's Linux runners: [above](#what-runs-in-ci). They passed there on 25 December 2026, on x64 and on arm64.

## The sandbox suite

It needs a machine with sbx installed, its service running (`sbx daemon start --detach`) and someone signed in (`sbx login`). On Linux your user also has to be in the group `kvm`, or sbx cannot start a sandbox. On a Mac over SSH, macOS can keep the keychain closed in which sbx has its sign-in. Then the service does not start.

```bash
WOZKA_SANDBOX_RELEASE="$PWD/dist" bun run test:sandbox
```

`WOZKA_SANDBOX_RELEASE` is the full path of a folder with the files of a release. Only `release.test.ts` needs it. To run another part alone:

```bash
bun --no-env-file test --preload ./test/cleanup.ts ./sandbox/ticket.test.ts
```

| File | Tries |
|---|---|
| `sbx.test.ts` | What the factory takes for granted about sbx |
| `ticket.test.ts` | What a program in the sandbox of a ticket can and cannot do |
| `tools.test.ts` | Each package manager, with only its registries open. Takes a few minutes |
| `agent-step.test.ts` | Claude Code in a sandbox, started as Archon does it, and how much of the plan is used |
| `codex.test.ts` | The real Codex, and which sites a program beside it can reach. Installs Codex, a download of about 160 MB. It uses a made-up OpenAI key, stored in sbx for its own sandbox only. A few requests go to OpenAI, which refuses them. A script in the sandbox takes the place of the model |
| `shell.test.ts` | `wozka shell` with an application |
| `jira.test.ts` | A triage with copies of two repos, and that the token of Jira is not in its sandbox |
| `instructions.test.ts` | Files the factory writes while a sandbox is stopped: the instructions from `WOZKA.md`, and the instruction files of a pull request |
| `superproject.test.ts` | Several repos in one folder: the hidden `.git` file and the git of each, and what an agent can do to them |
| `spec.test.ts` | `wozka spec start`, and `wozka shell` in the sandbox it makes |
| `release.test.ts` | The installer with the files of a release, and every check of the smoke test |

The suite uses your own sbx, with someone signed in to Claude there (`sbx run claude`, once). It makes sandboxes named `wozka-check-...` and ones of factories in temporary folders, removes only those, and changes no settings or rules that hold for other sandboxes. It connects to a few public sites, so it needs the internet. The image sbx downloads for them stays. When a sandbox could not be removed, the error shows the command that does it.

Two tests in `ticket.test.ts` need the real sign-in to Claude, without using a model. Without a sign-in they fail. When there is none on purpose, say so, and they are reported as skipped:

```bash
WOZKA_TEST_CLAUDE=none bun --no-env-file test --preload ./test/cleanup.ts ./sandbox/ticket.test.ts
```

sbx still needs some credential for Claude then, because the factory starts no agent without one. A made-up one will do: `sbx secret set anthropic --token made-up`. Do not do this where you are signed in to Claude, because it takes the place of your sign-in.

One test depends on the general rules of your sbx. sbx has no name for the method `PROPFIND`. With "Balanced" it gets through to a package registry, which is a [known gap](sandboxes.md), and the test expects that. With "deny-all" it expects a block.

### Tests with a model

They use your Claude plan, so they only run when you ask for them, and are reported as skipped otherwise:

```bash
WOZKA_TEST_MODEL=1 bun --no-env-file test --preload ./test/cleanup.ts ./sandbox/agent-step.test.ts
```

Two short conversations with the smallest model, of at most four turns each. They show that an agent can run a command without the mode that skips permission checks, gets no connectors of your account, and continues a conversation.

One more is a review of a file of two lines by a real model of OpenAI, the one Codex takes by default. It is paid by the sign-in that you stored in sbx ([configuration.md](configuration.md#codex)): it uses your ChatGPT plan, or costs money with an API key. So it has a variable of its own. `WOZKA_TEST_MODEL` does not start it, and this one does not start the tests with Claude's model. **Nobody has run it yet:**

```bash
WOZKA_TEST_CODEX_MODEL=1 bun --no-env-file test --preload ./test/cleanup.ts ./sandbox/codex.test.ts
```

`WOZKA_TEST_CODEX_SIGN_IN` says which sign-in you stored: `chatgpt`, the default, or `api-key`. When sbx has no OpenAI credential, the test fails and says so.

## The sandbox suite in CI

`.github/workflows/sandbox.yml` runs the suite on GitHub's Linux runner, for each commit of `main`, and for a pull request from a branch of this repo while that has the label `sandbox`. A pull request from a fork does not start it.

Add the label when a pull request changes what a sandbox does or how it is tested:

- `src/sandbox/`, and the other files in `src/` that call sbx: `sbx.ts`, `check-sandbox.ts`, `sandbox-defaults.ts` and `expect-blocked.ts`
- `sandbox/`, `scripts/sandbox-ci.ts` and `.github/workflows/sandbox.yml`
- `sbxTested` in `pins.json`

Without it, the suite first runs when the change is on `main`. The label only starts the run. It replaces no approval, and everybody who can label a pull request can add it, the factory too.

It needs what the maintainer makes [below](#what-the-maintainer-makes-once), and its jobs fail or wait until then.

It first ran all files on 26 December 2026, for a pull request, on x64: 81 tests passed, none failed and 5 were skipped. Of those, two need the real sign-in to Claude, two a model of Claude and one a model of OpenAI.

On arm64 the workflow does not run. A sandbox needs `/dev/kvm`, and GitHub's arm64 runner did not have it on 26 December 2026. When it gets it, add that runner to `RUNNERS` in `scripts/sandbox-ci.ts`, and every job runs there too. Until then there is only a trial of 25 December 2026 in a virtual machine, with the code from before the factory was made for Linux: `sbx.test.ts` passed, and `ticket.test.ts` had 10 passed and 7 failed, because the machine was slow and the factory's time limits were too short for it.

**The jobs.** `scripts/sandbox-ci.ts` lists them: each long file has a job of its own, and the short ones share one. When you add a file to `sandbox/`, add it to `JOBS` there. The workflow and a unit test fail until you do. `release.test.ts` gets a release that a job without the token builds first.

**What is not the same as on your machine.** The credential for Claude is made up, so the suite runs with `WOZKA_TEST_CLAUDE=none`. Tests with a model do not run. The general rules of sbx are "deny-all".

**What the log shows.** Everybody can read the log of a public repo, and a failed test here can show a way out of a sandbox. So the log has one line per file:

```text
ticket.test.ts: 16 passed, 0 failed, 2 skipped, 466 seconds
```

"no result" means that the file ended before it could say how many tests passed. That counts as failed. So does an error outside of a test, and output that could not be encrypted, which is then not kept. All that the tests said is kept for 7 days as an artifact that only the maintainer can decrypt. A contributor who wants to know why a file failed can run it on their own machine, or ask the maintainer.

### Before you approve a run

A pull request with the label `sandbox` waits in the environment `sandbox-approval` until the maintainer approves its run, also when they opened it or added the label themselves: the factory can do both under their account. While the label is there, a new commit starts a new run, which waits again. After the approval, code of the pull request runs on a runner that is signed in to Docker, and it can read that sign-in.

Read the diff first, above all:

- `.github/workflows/`: a changed workflow is the one that runs. Look for `secrets`, another `environment`, a new action, and a step that prints or uploads something.
- `package.json` and `bun.lock`: new packages, new scripts, and scripts that run at an installation.
- `sandbox/`, and `scripts/sandbox-ci.ts`: what they start, and what they print.
- `test/` and `src/`, which the suite uses too.

GitHub shows the waiting run on the pull request, under "Review deployments". One approval starts all jobs of that run, as the run of 26 December 2026 showed.

### Read an encrypted log

Download the artifact `encrypted-<job>-<runner>` from the page of the run, and unpack it. It holds one file per test file:

```bash
openssl cms -decrypt -binary -inform PEM -in ticket.cms -inkey sandbox-log.key
```

Do not paste what it says into an issue or a pull request before you know that it is harmless.

### What the maintainer makes once

**1. The key for the logs.** In the root of the repo:

```bash
openssl req -x509 -newkey rsa:4096 -keyout "$HOME/sandbox-log.key" -out .github/sandbox-log.pem -days 3650 -subj "/CN=sandbox-log"
```

It asks for a new password for the private half, `sandbox-log.key`. Put that file and its password into your password manager, and delete the file from the disk. It must not be in the repo, on GitHub or in a chat. `.github/sandbox-log.pem` is the public half: commit it. With it anybody can encrypt, and nobody can decrypt. When you lose the key, make a new pair. Old logs can then not be read any more.

**2. Two tokens of Docker.** At Docker, under "Account settings", "Personal access tokens", make two tokens. Give each the access "Public repo read-only" and an end date. Call one `sandbox-main` and the other `sandbox-approval`, so that you can delete one without the other. They are used for nothing else.

**3. Two environments.** On GitHub, under "Settings", "Environments", make these two. GitHub makes an environment by itself, **without any rule**, when a workflow names one that is not there. So one of them may be there already. Set and save the rules first, do step 4, and only then add the secrets:

| Setting | `sandbox` | `sandbox-approval` |
|---|---|---|
| Deployment branches and tags | "Selected branches and tags", with a rule for the branch `main` only | "Selected branches and tags", with a rule for the branch `refs/pull/*/merge` and one for the tag `v*` |
| Required reviewers | None | The maintainer |
| "Prevent self-review" | Off | Off. The maintainer also approves runs that started under their own account |
| "Allow administrators to bypass configured protection rules" | Off | Off |
| Secret `DOCKER_USER` | The name of the Docker account | The same |
| Secret `DOCKER_PAT` | The token `sandbox-main` | The token `sandbox-approval` |

Make them secrets of the environment, not of the repo: every branch can read a secret of the repo. The rule for `main` is what refuses a pull request that names the environment `sandbox` in its workflow. Such a pull request was tried on 26 December 2026: GitHub refused its job before the first step.

**4. Look at the rules** before you add the secrets. This prints no secret:

```bash
gh api repos/{owner}/{repo}/environments --jq '.environments[] | {name, protection_rules, deployment_branch_policy, can_admins_bypass}'
for name in sandbox sandbox-approval; do gh api "repos/{owner}/{repo}/environments/$name/deployment-branch-policies" --jq '.branch_policies[] | {type, name}'; done
```

### Replace a token

Do this before its end date, and at once when somebody could have read it. Code that was merged or approved can read the token of its environment. When a token has ended, the step "Sign in to Docker" fails and says so.

1. Make a new token at Docker, with the same access and a new end date.
2. Put it into `DOCKER_PAT` of that one environment on GitHub.
3. Delete the old one at Docker.
4. Start the last run of the workflow again.

## The tests with Claude Code and Codex

`e2e/mcp.test.ts` tries `wozka mcp` with a client of its own. Whether the real clients take it, only they can show. `e2e/mcp-clients.test.ts` starts those of your machine, so it runs only when you ask for it, and is reported as skipped otherwise. It needs `claude` and `codex` on your `PATH`, and no Archon package:

```bash
WOZKA_TEST_MCP_CLIENTS=1 bun --no-env-file test --preload ./test/cleanup.ts ./e2e/mcp-clients.test.ts
```

Each adds the compiled server with its own command (`claude mcp add`, `codex mcp add`), connects, and has to get the names of all tools. They use no model and no sign-in: each gets a configuration folder in a temporary folder, and yours is not changed. For Codex the test speaks to `codex app-server`, whose messages can change with a release of Codex. Passed on 22 December 2026 with Claude Code 2.1.355 and Codex 0.179.0. Run it again when one of them speaks a new version of the protocol.

One more test is a short conversation in which Claude Code asks for the status, with the smallest model and at most four turns. It uses your Claude plan and your sign-in, but not your settings or your other servers. **Nobody has run it yet:**

```bash
WOZKA_TEST_MODEL=1 bun --no-env-file test --preload ./test/cleanup.ts ./e2e/mcp-clients.test.ts
```

## The run with every part real

One small ticket goes from its trigger to its end, with an installed release, the real Archon, sbx, Claude and GitHub, and no stand-in. **It uses your Claude plan**: a triage, and a whole run of the workflow that it chooses. In two runs on 26 December 2026, each took under 5 minutes, installation included. Together, the triage and the workflow `trivial` of a run used about 1,400 tokens of output, 30,000 written to the cache and 290,000 read from it. It is run before a release is published: [releasing.md](releasing.md#make-a-release). No other command and no job of CI starts it. Both runs passed, on a Mac, with a release built there.

```bash
WOZKA_TEST_GITHUB=github.com/acme/factory-tests WOZKA_TEST_MODEL=1 WOZKA_SANDBOX_RELEASE="$HOME/Downloads/draft" bun run test:real
```

It needs:

- A repo on GitHub made for tests, with at least one commit, whose CI [gives no secrets to code that nobody read](github.md#secrets-in-ci), and [a token](github.md#the-token) for it, stored with `wozka credential set`. It refuses a repo that your own factory watches.
- The files of a release in one folder: those of a draft, or [built locally](releasing.md#build-one-locally).
- Both limits of your Claude plan under 80% used, which is the default of [the budget](usage.md). A run that a limit stops goes on by itself when the limit resets within the 60 minutes. Otherwise the test fails.
- sbx, ready as for [the sandbox suite](#the-sandbox-suite), and signed in to Claude: `sbx run claude`.

It looks at all of that first. When something is missing it fails, names everything that is missing, and has made nothing.

Then it installs the release into a factory folder of its own, starts `wozka watch` from it, and opens an issue that asks for one new file with one line. The issue gets a trigger label made for this run, and is assigned to you. The test passes when triage chose a workflow, the pull request holds that line and changes no other file, and closing the issue closed the pull request and left no branch, worktree or sandbox. It waits at most 60 minutes for the pull request, and asks your machine every 15 seconds. It asks GitHub again after a short fault, and does not try the ticket again by itself.

At the end it prints the workflow that triage chose, and the time and tokens of each run. When it failed, the error names the last run, its result, and a folder with the logs of `wozka watch` and Archon. Remove that folder when you have read them.

**What it leaves:** the closed issue and the closed pull request, because a token cannot delete them. The rest it removes, also after a failure or Ctrl-C: the branches, the label, the sandboxes and the factory folder. What it cannot remove, the error names. When the test itself was killed, nothing is removed, and `wozka watch` can still run: `pgrep -fl 'wozka watch'` shows it. In the repo, look for the label `wozka-real-...` and its issue. On your machine, delete the folder `wozka-real-...` in the temporary folder (`$TMPDIR`, or `/tmp`). On Linux without a keyring it holds a copy of your GitHub token in a file.

`test/real-ready.test.ts`, `test/real-ticket.test.ts` and `test/real-stopped.test.ts` run the same code (`real/run.ts`) with the stand-ins for GitHub, sbx and Archon: a good ticket, tickets that go wrong, and what is left after each. It cannot show how the real ones behave.

## The tests with GitHub

They write to GitHub, so they only run when you name a repo, and are reported as skipped otherwise. Make a repo for this alone, with at least one commit, and [a token](github.md#the-token) for it.

```bash
WOZKA_TEST_GITHUB=github.com/acme/factory-tests bun run test:github
```

They push branches named `wozka/contract-...`, open pull requests and comment on them. Afterwards they delete the branches, which closes the pull requests. When that fails, the error names what is left. For the facts the poller relies on, they also open issues titled `Contract: ...`, label them `wozka-contract`, assign them to you, comment on them, and change their title and text. A token cannot delete an issue, so they are closed afterwards.

`github/start.test.ts` runs `wozka start` from source on that repo. It makes two issues, starts one, checks that GitHub was not changed by it, and closes both.

`github/poller.test.ts` runs `wozka watch --once` from source on that repo, in a factory folder of its own. It labels, assigns, comments on and merges a pull request of its own as you, and needs a second GitHub account that is not you, with access to the repo, for the escape tests: a label, an assignment, a comment, an approval label and a review by that account. Store a token of that account for these tests alone. GitHub lists, among the limits of fine-grained tokens, that they cannot contribute to a repo where their owner is only a collaborator. So unless the repo belongs to an organization the second account is a member of, it has to be a classic token with the `repo` scope; give it a short expiry. The tests read it from the keychain of macOS, so they run on a Mac only:

```bash
security add-generic-password -s wozka-github-test-second -a github.com/acme/factory-tests -w
```

One test in `github/contract.test.ts` uses that token too: the other account changes the title and the text of an issue, and GitHub has to name it as the editor. Without the token it is reported as skipped.

GitHub's lists can take minutes to show an action, so these tests take a while. On a repo of a personal account every collaborator has write access, and the review then counts: the escape test of a review by someone with read access needs a repo of an organization.

For the two calls of [ticket statuses](github.md#ticket-statuses), name also an issue of that repo that is on a Project of the account or organization that owns the repo (on a Project of another account GitHub shows no item of the issue), whose Status field has at least two options and is set to one of them. The token needs "Projects: Read and write" for that Project. The test moves the issue to another option and back:

```bash
WOZKA_TEST_GITHUB=github.com/acme/factory-tests WOZKA_TEST_GITHUB_PROJECT_ISSUE=3 bun run test:github
```

Without `WOZKA_TEST_GITHUB_PROJECT_ISSUE` that test is reported as skipped.

For a [pull request handed to the factory](pull-requests.md), name in the same way a pull request of that repo on such a Project. Both need a repo and a Project of an organization: a fine-grained token of a personal account has no right for Projects ([github.md](github.md#ticket-statuses)). The test reads the pull request's own items, expects its item to hold that pull request, and moves it to another option and back:

```bash
WOZKA_TEST_GITHUB=github.com/acme/factory-tests WOZKA_TEST_GITHUB_PROJECT_PULL=4 bun run test:github
```

Without `WOZKA_TEST_GITHUB_PROJECT_PULL` that test is reported as skipped.

For [reading CI](github.md#reading-ci), say what the token may read: `none` for a private repo whose token has no right to read commit statuses and Actions, `read` for one that has both. The tests then expect GitHub to refuse the reads, or to answer them; check runs are refused either way, as a fine-grained token has no right for them, and with `read` the jobs of GitHub Actions stand in for them. They read the head of the default branch, and write nothing:

```bash
WOZKA_TEST_GITHUB=github.com/acme/factory-tests WOZKA_TEST_GITHUB_CI_RIGHTS=none bun run test:github
```

Without `WOZKA_TEST_GITHUB_CI_RIGHTS` those tests are reported as skipped.

To also read the log of a failed job, with `read`, give the head of the default branch a failed job of GitHub Actions, and name a line that its log holds. A workflow that runs only when you start it does this; start it once, and again when GitHub has deleted the log after the repo's retention time:

```yaml
# .github/workflows/fail-on-purpose.yml
name: Fails on purpose
on: workflow_dispatch
permissions: {}
jobs:
  fails:
    runs-on: ubuntu-latest
    timeout-minutes: 2
    steps:
      - run: |
          echo "this job fails on purpose"
          exit 1
```

```bash
WOZKA_TEST_GITHUB=github.com/acme/factory-tests WOZKA_TEST_GITHUB_CI_RIGHTS=read WOZKA_TEST_GITHUB_CI_LOG="this job fails on purpose" bun run test:github
```

Without `WOZKA_TEST_GITHUB_CI_LOG` that test is reported as skipped. A commit pushed to the default branch after the run moves its head away from the failed job: start the workflow again.

For [the gate of CI](github.md#the-gate), put this workflow on the default branch of that repo yourself, because the token cannot, and give the repo a secret `WOZKA_GATE_TEST` with a made-up value. The token also needs "Read-only" for **Actions**. The test pushes to a branch `wozka/contract-...`, opens a pull request, adds the label `ci-ok`, pushes again, and reads each time whether the job was skipped:

```yaml
# .github/workflows/wozka-gate.yml
name: Wozka gate
on:
  push:
  pull_request:
    types: [opened, synchronize, reopened, labeled]
permissions: {}
jobs:
  e2e:
    if: ${{ !startsWith(github.head_ref || github.ref_name, 'wozka/') || (github.event.action == 'labeled' && github.event.label.name == 'ci-ok') }}
    runs-on: ubuntu-latest
    steps:
      - run: test -n "$KEY"
        env:
          KEY: ${{ secrets.WOZKA_GATE_TEST }}
```

```bash
WOZKA_TEST_GITHUB=github.com/acme/factory-tests WOZKA_TEST_GITHUB_CI_GATE=1 bun run test:github
```

Without `WOZKA_TEST_GITHUB_CI_GATE` that test is reported as skipped. It takes some minutes, which count for the repo's use of GitHub Actions.

For [a fix beside the branch of a pull request](pull-requests.md#a-fix-beside-the-branch), the test pushes two branches `wozka/contract-...`, one of them in the place of the branch that was handed over. It opens a pull request between them, deletes the fix branch at the commit it expects, and opens another pull request from the same name. It needs no workflow and no other right than the tests above, and takes about half a minute:

```bash
WOZKA_TEST_GITHUB=github.com/acme/factory-tests WOZKA_TEST_GITHUB_FIX=1 bun run test:github
```

Without `WOZKA_TEST_GITHUB_FIX` that test is reported as skipped. Two things were not tried on GitHub: what Dependabot itself does when the factory works beside its branch, and that a job with [the gate](github.md#the-gate) is skipped for a pull request from a fix branch into a branch that was handed over.

For [your app](github-app.md), make a GitHub App for these tests alone, install it on that repo only, and store its key with `wozka app-key`. The tests post a comment and a reply as the app, open a draft pull request with it and approve that as you, and have the app add a label. They take the App ID:

```bash
WOZKA_TEST_GITHUB=github.com/acme/factory-tests WOZKA_TEST_GITHUB_APP=123456 bun run test:github
```

Without `WOZKA_TEST_GITHUB_APP` those tests are reported as skipped. **Nobody has run them yet:** what the factory and the stand-in take for granted about GitHub Apps comes from GitHub's documentation.

`github/contract.test.ts` runs the same tests as `test/github-api.test.ts` does with the stand-in. A test that fails with GitHub alone means that the stand-in is wrong, and perhaps the factory too.

## The Jira suite

It writes to Jira, so it only runs when you name a project, and is reported as skipped otherwise. Make a project for this alone, with an issue type that needs no field but a summary, and add [a token](jira.md#the-token) for its site. **Nobody has run it yet:** the client and the stand-in come from Atlassian's documentation.

```bash
WOZKA_TEST_JIRA=acme.atlassian.net/TEST WOZKA_TEST_JIRA_EMAIL=ana@acme.example bun run test:jira
```

It makes issues titled `Contract: ...` and deletes them afterwards, for which your account needs the right to delete issues. When that fails, the error names what is left. The site, the key and the people of your project do not belong in this repo.

These say what your project has. What you do not name is reported as skipped:

| Variable | Means |
|---|---|
| `WOZKA_TEST_JIRA_TYPE` | The issue type to use. `Task` without it |
| `WOZKA_TEST_JIRA_OTHER_TYPE`, `WOZKA_TEST_JIRA_COMPONENT` | Another type, and a component, for the tests that change them |
| `WOZKA_TEST_JIRA_ROLE` | A project role that you are in directly |
| `WOZKA_TEST_JIRA_OTHER_PROJECT` | The key of a second project, to move an issue to |
| `WOZKA_TEST_JIRA_ADMINISTERS` | `yes` or `no`: whether your account has the right "Administer Projects" there |
| `WOZKA_TEST_JIRA_LINKS` | `yes` or `no`: whether links on issues are switched on |
| `WOZKA_TEST_JIRA_SECOND` | The address of a second account that can see the project, for the escape tests about other people |
| `WOZKA_TEST_JIRA_SECOND_EDITS`, `WOZKA_TEST_JIRA_SECOND_SHOWN` | `yes` or `no`: whether that account can edit issues, and whether it shows you its address |

The token of the second account is kept for these tests alone, in the keychain of macOS. So the tests about other people run on a Mac only:

```bash
security add-generic-password -s wozka-jira-test-second -a acme.atlassian.net -w
```

| File | Tries |
|---|---|
| `contract.test.ts` | Each call of the client. The same tests as `test/jira-api.test.ts` runs with the stand-in |
| `poller.test.ts` | A trigger, comments and both statuses. The same tests as `test/jira-flow.test.ts` runs with the stand-in |

## Stand-ins

The unit tests use stand-ins for other programs: `test/stand-in-archon.sh` and `test/stand-in-sbx.ts`, which also takes the place of `curl` and `ssh-add` inside its sandboxes, `test/stand-in-claude.py` and `test/stand-in-codex.py`. `test/stand-ins.ts` sets them up. A stand-in imitates only the calls the factory makes, and fails with the name of any other. There is none for git: the tests use the real one, with repos on this machine in the place of GitHub (`test/git-repos.ts`) and a small LFS server (`test/lfs-server.ts`).

`test/stand-in-github.ts` is a server in the place of GitHub, for git, Git LFS and the API. It asks for a token as GitHub does. It shows no page, so it cannot tell whether GitHub loads an image, notifies somebody or closes an issue. When the factory starts to use another call, add it to `test/github-contract.ts` first, and run the tests with GitHub.

For ticket statuses it keeps Projects: `gitHub.board('Team board', ['Todo', 'In Progress'])` adds one with a Status field of those options, and `gitHub.addToBoard(board, 12, 'Todo')` puts issue 12 on it. It answers GraphQL only for the factory's operations, by their name: the Projects of an issue, of a pull request, the move, and who edited a text. How GitHub answers a token without the Projects right is **(unverified)**, so it can give both forms: a Project with `hidden: true` has its item left out with an error of type `FORBIDDEN`, and `gitHub.refuseProjects = true` refuses the whole list. The number of a pull request is answered as no issue, and that of an issue as no pull request. `item.shownAs` makes GitHub's answer hold another number than the one asked for.

It keeps who edited a text and who changed a title: `gitHub.act.editIssue(12, { title, body }, 'eve')` does both as that person, by default as `bob`, who cannot start work, and as nobody GitHub names with `null`. A fourth argument is the time, for an edit in the second of something else. `gitHub.refuseEdits = true` refuses the question who edited, in the form that GitHub gives for a missing right on Projects; how it refuses this one is **(unverified)**.

For the poller it also keeps made-up people (`ana` holds the token and is the developer, `bob` has write access, `eve` read access, `ci-bot[bot]` is a bot), issues, their events, comments and reviews. A test acts as any of them with `gitHub.act`, for example `gitHub.act.label(12, 'wozka', 'bob')`. Its lists have pages, tags and "not modified" answers as GitHub's do, and its clock moves one second per action, so times never tie.

`test/stand-in-jira.ts` is a server in the place of one Jira site and of `api.atlassian.com`. Its first lines say what it does not show and what in it is a guess. It keeps people (`ana` holds the token, `rui` is on the project's list, `bob` can edit issues, `eve` can only comment, `robot` is an app, `cleo` a customer of a service desk), the projects `PLAT` and `SHOP`, issues with their history, comments and transitions. A test acts with `jira.act`, for example `jira.act.label('PLAT-7', 'wozka', 'ana')`, lets the search be behind with `jira.lag = true`, and reads what was changed from `jira.writes()`. When the factory starts to use another call, add it to `test/jira-contract.ts` first, and run the Jira suite.

For a ticket in Jira, take `test/ticket-at-jira.ts` (one ticket with its worktree), `test/jira-at.ts` (the poller alone), `test/jira-triage-at.ts` (with triage and two repos) or `test/jira-dispatch-at.ts` (all of it, with the dispatcher). `e2e/jira.test.ts` takes a ticket from its trigger to the merge with the real Archon.

For a [superproject](superprojects.md), take `test/superproject-at.ts` (three repos and a ticket's worktrees), `test/superproject-at-github.ts` (with a stand-in for GitHub per repo, the steps and the engine), `test/superproject-readers.ts` (the pollers) or `test/superproject-close-at.ts` (all of it, with the dispatcher and pull requests in review). `e2e/superproject.test.ts` takes a ticket from its trigger to the last of three merges with the real Archon, and `e2e/superproject-archon.test.ts` tries what the factory relies on in Archon when a worktree has others in it.

For the [usage budget](usage.md), take `test/plan-at.ts`: a ticket with a run, whose agent steps are started from source, and a Claude plan of made-up figures. The stand-in for Claude Code answers `get_usage` with the `usage.json` in the home of its sandbox, and a prompt with `SAY{...}SAY` or `ERROR{rate_limit}ERROR` makes it say what Claude Code says at a limit. That follows the types of Claude Code: nobody has seen it at a real limit. `sandbox/agent-step.test.ts` asks the real one for the figures of the account that sbx is signed in with, without a model, and prints none of them. Never write such a figure, a plan or a reset time of a real account into a test, a document or a message.

For Codex there are two, for different things:

- `test/stand-in-codex.py` takes the place of Codex itself, in the unit tests and in `e2e/codex.test.ts`. Its messages have the order and the fields of the pinned Codex, as they were seen in a sandbox. What it has to do is in the prompt: `SH{...}SH` runs a script, `SAY{...}SAY` sends a message as it is, such as a request for a tool on the host, `TOKENS{...}TOKENS`, `LIMITS{...}LIMITS` and `ERROR{...}ERROR` give figures and refusals. Its first lines list them all. What Codex says at a real limit of OpenAI, nobody has seen.
- `sandbox/stand-in-model.py` takes the place of OpenAI's model, for the real Codex in a real sandbox. It writes down each request, so that a test can look at what Codex sends. `RUN{...}RUN` in a prompt makes it ask once for that command, and it answers anything else with a fixed text. It has no WebSockets, which the real API has.

For [`WOZKA.md`](wozka-md.md), `test/wozka-md.test.ts` reads repos and needs no sandbox, `test/instructions-file.test.ts` looks at what an agent step finds, and `e2e/wozka-md.test.ts` has the real Archon and a script in the place of the model. They show what an agent is given. No test shows that a model follows it.

When the factory starts to use something new of sbx:

1. Add what you take for granted to `test/sbx-contract.ts`.
2. Run the sandbox suite. It shows whether the real sbx does that.
3. Add it to the stand-in, until the unit tests pass.

The stand-in for sbx isolates nothing. It runs commands on your machine.

## Look at what a new Archon reads from a repo

Archon reads files of the repo it works in, on your machine. The [check of `.archon/`](sandboxes.md#what-a-repo-may-do-on-your-machine) covers only what is known, so do this whenever `pins.json` gets another commit of Archon:

1. Run the end-to-end tests. `e2e/repo-guard.test.ts` fails when a file below has another effect than before.
2. Look through Archon's changes since the old commit for a file that it newly reads from the folder of a run, and for a new way to name one. Searches for `.archon`, `cwd`, `readFile` and `Bun.file` are a start.
3. Add what you find to this table, with what protects from it and a test. The test shows first that the file has an effect without the protection.

| File in the repo | What protects your machine | Test |
|---|---|---|
| `.archon/` | The approval | `e2e/repo-guard.test.ts`, "what an agent leaves in the worktree" and "with the guard" |
| `.archon/` on the base branch, read by Archon itself | Runs are in place, so Archon does not read it | The same file, "a run in place does not read the base branch" |
| `archon-plugin.json` | `--workflow-source` | The same file, "a pack of workflows in the root…" |
| A folder that `commands.folder` in the settings names | The setting is approved. What is in the folder are prompts | The same file, "a folder outside it that the settings name…" |
| `.env` files | Runs are not detached | The same file, ".env files have no effect" and "a run in the background does read them…" |
| The program for Claude Code, named in the settings | The factory names its own | The same file, "settings do not replace the program…" |
| `.claude/settings.json` and others for Claude Code | It runs in the sandbox, and no answer from there runs on your machine | `e2e/agent-step.test.ts`, "…does not run on this machine" and its control |
| `.wozka/sandbox.yaml` | The approval | `test/ticket-sandbox.test.ts`, "a repo that asks for more" |
| `.git` | Checked after each step | `e2e/agent-step.test.ts`, "an agent that changed the .git file…" |
| `.gitattributes`, `.lfsconfig` | The settings of the factory's git | `test/worktree.test.ts` and `test/git.test.ts`, the tests that name them |
| Version files and `package.json` | Read as data, in a fixed form | `test/ticket-sandbox.test.ts`, "text that is no version: no sandbox" |

Not in the table, because no test exists for it: an `mcp:` file that a workflow names is read from the folder of the run, according to Archon's source. The factory's workflows must not name one there, and [the check of a workflow](engine.md#what-a-workflow-may-use) refuses `mcp`.

## Look at Archon's workflow format

The check of a workflow before every run allows only a list of what Archon's format offers, and refuses the rest. The lists of the format itself are in `src/engine/workflows.ts`, with the commit they were read from (`FORMAT_COMMIT`). Whenever `pins.json` gets another commit of Archon:

1. Read `packages/workflows/src/schemas/` of the new commit: `dag-node.ts` for the kinds of step, `dag-node-base.ts` for the keys every step has and `trigger_rule`, `exec-node.ts` and `workflow-node.ts` for the keys of one kind, `workflow.ts` for the keys of a whole workflow.
2. Bring `ARCHON_STEP_KINDS`, `ARCHON_STEP_KEYS`, `ARCHON_KIND_KEYS`, `ARCHON_WORKFLOW_KEYS` and `TRIGGER_RULES` up to date, and `FORMAT_COMMIT`. A new key is refused anyway; the lists only make the message say whether it is Archon's.
3. Look at what changed in a key that is allowed (`ALLOWED_STEP_KEYS` and the others). A key that now starts a program, reads a file of the folder of a run, or waits, comes off the list, with a test.
4. Check that Archon still reads the source's `.archon/config.yaml` for `defaults`, so that its bundled workflows stay out: `e2e/engine.test.ts`, "a workflow bundled with Archon".

## Add an escape test

An escape test shows that an agent cannot get out. There are two kinds.

**A program on the host that meets files of an agent**, such as git in a worktree. It needs no sandbox: plant the files, let the factory do its work, and look whether a planted program ran. Show in the same test that it does run without the protection. `test/worktree.test.ts` has examples. When the program comes with the machine and not with the release, add a check to the smoke test too, as `src/worktree/smoke-checks.ts` does.

**A program in a sandbox that tries to get out.** Only a real sandbox can show that, so make it a check of the smoke test with `needsSandbox`: [smoke-test.md](smoke-test.md). It then runs in the sandbox suite, and on every installation and update where sbx is ready.

- Let the check also do what is allowed, in the same `exec` call, and let that call print the result of the attempt. Otherwise a sandbox in which nothing works passes, or an attempt that was never made.
- For a connection, take the network log of sbx as the evidence that the attempt was made and blocked. `expectBlocked` in `src/expect-blocked.ts` does this.
- Show with the stand-in that the check can fail, and that it fails when the attempt was not made.
- Say in its name and message exactly what was tested. `sandbox isolation` tests that one file outside the folder cannot be read, and nothing more. `sandbox network` tries one site and one address, and no name lookups.
