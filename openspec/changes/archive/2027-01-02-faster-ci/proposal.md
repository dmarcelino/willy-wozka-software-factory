# Proposal

## Why

The checks of a pull request took 33 minutes on 1 January 2027, and the sandbox suite then still waited for the maintainer. Most of that is macOS: GitHub often has no free runner with it, and the same unit tests take more than twice as long there as on Linux. Of the last seven failed runs of the release workflow before that day, six failed only on macOS: three because no runner came, three because tests reached their time limit.

A developer, or an agent, should know within 10 minutes whether a change holds. What is slow and seldom finds something can run at night and before a release.

It is none of the 26 pieces of `docs/factory/build-plan.md`. It changes how the factory itself is tested, not what it does.

## What Changes

- **A pull request and each push to `main` get the same checks, on Linux only**: the type check, the unit tests on arm64 in 6 parts, the end-to-end tests on x64 in 3 parts, and the tests with the real keyring on x64. No job waits for an approval or for a runner with macOS.
- **Every night, all platforms**: the unit tests, the end-to-end tests and the build on macOS, Linux x64 and Linux arm64, the keyring on both Linux, and the release put together from the parts. It does nothing when the last green night was for the same commit.
- **A version tag runs all of that too**, and then the installation on a real sandbox after the maintainer's approval, as today.
- **The sandbox suite runs for a pull request only when it has the label `sandbox`**, and still waits for the approval then. For each push to `main` it runs by itself, as today.
- **The release is put together on Linux.** That job waited 5 and 10 minutes for a runner with macOS in the last two green runs, for less than half a minute of work that needs no Mac.
- **Agents run few tests while they work.** `AGENTS.md` says which, and leaves the full suites to CI. The rules for OpenSpec tasks no longer lead to a full local run at the end of every change.

Decided by the maintainer on 2 January 2027:

| What |
|---|
| The checks of a pull request, and the same ones on a push to `main` |
| The night runs only when the commit differs from that of the last green night |
| The approval for the sandbox job of a version tag stays |
| The sandbox suite starts on a pull request by a label only |
| `bun test --changed` decides nothing in CI |

Decisions of the proposal, which the apply run takes as written:

| Decision | Why |
|---|---|
| `e2e/superproject-archon.test.ts` is **not** split, although that was agreed | The agreement rested on a wrong number: 7 minutes, the sum of tests that run at the same time. The file takes 2 minutes. Three parts take about 4 minutes of tests without the split, and the longest file, `e2e/codex.test.ts`, sets that |
| A change that reaches `main` by a push gets no extra local run first | The checks run on `main` too. It can be red for some minutes before anybody knows |
| The night leaves out the sandbox suite | It ran for the same commit when that reached `main` |
| The night can be started by hand, and then always runs everything | To try a change of a runner or a repair without a new commit |
| A newer push to `main` ends the checks of the one before, but not its sandbox suite | The newest commit is the one that counts, and GitHub runs a limited number of jobs at a time |
| The guidance does not recommend `bun test --changed` at all | Tried on single files: a change of `src/outgoing/text.ts` selects 112 of 168 test files, and a change of a stand-in, a driver or a doc selects none |

Not built:

| What | Why |
|---|---|
| Fewer tests | The 83 quickest unit test files hold 2,614 tests and take 4 of 124 minutes of test time on Linux x64. The escape tests take about 14% |
| A second try for a failed test | It would hide faults such as the lost end of a program on macOS, which CI found in December 2026 |
| A run each week without a new commit | Not decided. Without it, a change of GitHub's runner shows only with the next commit |
| A rule on GitHub that a pull request can be merged only with green checks | A setting of the repo, and not asked for |

### Requirements and findings covered

| Source | What this change implements | Tests | Not covered |
|---|---|---|---|
| Red team finding 1, CI runs agent-written code with secrets before a person has looked | The label starts the sandbox suite of a pull request and gives nothing: the run still waits for the approval. The new workflows name no secret | `test/sandbox-ci.test.ts`, `test/ci-workflows.test.ts`, and a pull request looked at on GitHub | An approval given without reading the diff |

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `test-harness`: what CI runs for a pull request, for `main` and at night, when the night is left out, how the tests are spread over jobs, and what starts the sandbox suite of a pull request.

## Impact

- **CI.** New: `.github/workflows/ci.yml`, `.github/workflows/nightly.yml` and `.github/workflows/platforms.yml`, which the night and the release share. Changed: `release.yml`, which no longer runs for pull requests, and `sandbox.yml`.
- **Tests.** New: `test/ci-workflows.test.ts`, `e2e/timings.json`. Changed: `test/release-workflow.test.ts`, `test/sandbox-ci.test.ts`, the script `test:e2e`.
- **On GitHub**: a label `sandbox`. The environments, their rules and their secrets stay as they are.
- **Guidance.** `AGENTS.md`, `openspec/config.yaml`.
- **Docs.** `docs/testing.md`, `docs/releasing.md`.
- **The price.** A fault that shows only on macOS, only in the end-to-end tests on arm64, or only in a sandbox can reach `main`, and is found at night or by the sandbox suite of `main`. It cannot reach a release: a tag runs everything.
