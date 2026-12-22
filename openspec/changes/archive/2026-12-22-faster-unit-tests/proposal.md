# Proposal

## Why

`bun run test` takes about 12 minutes on the maintainer's Mac: 2,472 tests in 61 files took 747 s on 22 December 2026. That is too long to run before each commit. The suite runs 4 files at a time (`--parallel=4`) on a Mac with Apple silicon, and `docs/testing.md` says that most of its time goes to waiting for programs to end. So the wall time is close to the total test time divided by 4: about 2,950 s of test time, or 1.2 s per test. The goal is a local run under 10 minutes, and ideally about 5.

This change is not a piece of `docs/factory/build-plan.md`. It changes how the factory's own tests run, not what the factory does, so it implements no section of `requirements.md` and no red team finding.

## What Changes

- **Eight files at a time on a developer's machine, four in CI.** `bun run test` runs 8 test files at a time. CI keeps 4 through its own script, `bun run test:ci`, which the release workflow runs. The CI runner (`macos-15`) has few cores, and 4 is what it runs now.
- **The slowest files start first.** A timings file in the repo, `test/timings.json`, holds each file's duration from Bun's `--timings` and `--update-timings`. Both scripts read it, so `--parallel` starts the slowest files first and the run does not end waiting for one long file that started last.
- **No test file takes longer than 4 minutes.** A new script, `bun run test:timings`, runs the suite at 8 files at a time, updates `test/timings.json`, and fails when a file took longer than 240 s. A file over the limit is split in two by its `describe` blocks, with the shared set-up moved to a helper file, as `test/pull-at.ts` and `test/triage-at.ts` already are.
- **Where a test's time goes is measured, and the biggest cause is fixed.** The maintainer asked first for a sbx stand-in that is built once. A trial on 22 December 2026 showed that this saves only about 3 ms of the 14 ms of each call: Bun already caches the TypeScript it transpiles, and a compiled stand-in still takes 11 ms. That is likely 1 to 3 % of the run. So the change measures where the time of the slowest files goes: child programs by name (git, the stand-ins for sbx, Archon and Claude), and fixed waits (the engine's poll of 100 ms in tests, `until` every 50 ms, `waitForLock` every 100 ms, the Archon stand-in's lock every 50 ms). It then fixes the biggest cause that has a clear fix.
- **Tests that fail only under more load are fixed, not hidden.** Two tests failed once at 4 files at a time during the change `developer-spec`: "parallel 1 and a run that holds it" and a shell test that starts while the sandbox is still starting. A test that fails at 8 is fixed so that it does not depend on timing. The number of parallel files is not lowered for it.

## Decisions

These were asked of the maintainer on 22 December 2026, and are decisions of this change:

1. **8 files at a time locally, 4 in CI.** The maintainer chose these numbers. 8 is a fixed number, not one taken from the number of cores, so that a run behaves the same on each developer's machine.
2. **The 4-minute limit is per test file, measured in a full local run at 8 files at a time.** One test takes 1 to 2 s, so the limit only makes sense for a file. It is measured under the load of a real run, with Bun's timings, and not with the file alone.
3. **Measure, then fix, instead of building the sbx stand-in once.** The maintainer chose this after the trial above. Building the stand-in once stays a candidate if the measurement shows that sbx calls are a large share after all.

A decision of the proposal, without the maintainer's answer: **the 4-minute check runs only locally, in `bun run test:timings`, and not in CI.** The CI runner is slower and runs 4 files at a time, so the same limit there would fail on machine speed rather than on a file that grew. A developer runs `bun run test:timings` after adding many tests to a file, and the timings file in the repo shows the durations.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `test-harness`: adds what contributors can rely on for the unit suite's speed: how many files run at a time locally and in CI, that the slowest files start first, and that no test file takes longer than 4 minutes in a local run.

## Impact

- `package.json`: the scripts `test` (8 files, with the timings file), `test:ci` (4 files, with the timings file) and `test:timings`.
- `.github/workflows/release.yml`: runs `bun run test:ci` in the place of `bun run test`.
- `test/timings.json` (new) and a small script that checks it against the limit, under `scripts/` beside the build scripts.
- Test files over 4 minutes, if any: split in two, with a shared helper file. The docs name tests by file and name (`docs/*.md`, "Tests: ..."), so every reference to a moved test is updated.
- The fix for the biggest cause of a test's time: in the test helpers and stand-ins, or a test-only option of the code (such as the engine's `pollMs`, which tests already set). No behavior of the factory changes.
- `docs/testing.md`: the numbers of files at a time, `test:ci`, `test:timings`, the timings file and the 4-minute limit.
- The e2e, sandbox and GitHub suites do not change.
