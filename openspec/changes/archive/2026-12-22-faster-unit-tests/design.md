# Design

## Context

See proposal.md, "Why", for the numbers. Facts that shape the approach:

- `package.json` runs the unit tests with `bun --no-env-file test --parallel=4 --preload ./test/cleanup.ts ./test`. Each file runs in a worker process of its own. `test/cleanup.ts` removes the temporary folders of each worker after its files.
- The release workflow (`.github/workflows/release.yml`) runs `bun run test` on `macos-15`, before the e2e suite and the release build, with a time limit of 45 minutes for the whole job.
- Bun 1.4.5 has `--timings=<file>` and `--update-timings`. A trial on 22 December 2026 showed:
  - a missing file is no error;
  - `--update-timings` writes `{"version": 1, "files": {"test/<name>.test.ts": <ms>}}` with paths relative to the folder Bun runs in, also when a test failed;
  - a file that the timings do not name still runs;
  - with the timings, `--parallel` starts the slowest files first.
- Child programs start in a few places only: `src/exec.ts` (`exec`, which `src/git.ts` and the sbx driver use), `Bun.spawn` and `Bun.spawnSync` in the engine and some tests, and `node:child_process` in the stand-ins for sbx and GitHub (`git http-backend`).
- One call of the sbx stand-in took about 14 ms from source and 11 ms compiled. An empty Bun program took 6 ms, `git --version` 7 ms, and `/bin/sh -c true` 3.5 ms (same day, same machine).
- The tests that wait use fixed intervals: the engine's `pollMs: 100` in `test/engine-at.ts` and `test/engine.test.ts`, `until` in `test/triage-at.ts` (every 50 ms), `waitForLock` in `src/lock.ts` (every 100 ms), and the lock of `test/stand-in-archon.sh` (every 50 ms).

## Goals / Non-Goals

**Goals:**

- A full local run under 10 minutes, and as close to 5 as the measured causes allow.
- Numbers that a developer can check: the timings file shows each file's duration.

**Non-Goals:**

- No change to what the factory does. A change in `src/` is only one that tests already use, such as a test-only option.
- No change to the e2e, sandbox or GitHub suites, or to how many files they run at a time.
- No sharding across CI jobs. CI keeps one job with 4 files at a time.
- No `--no-isolate`. It lets the files of one worker share globals and modules, and `docs/testing.md` says a test must not count on a file that ran before it.

## Decisions

### 1. Two scripts, not a variable

`test` gets `--parallel=8` and `test:ci` gets `--parallel=4`. Both have the same other options, including `--timings=test/timings.json`. The release workflow runs `bun run test:ci`.

Rejected:
- A variable such as `${WOZKA_TEST_PARALLEL:-8}`. It depends on what the script shell of Bun expands, and a typo in CI would fall back to 8 silently.
- Bun's default, which is the number of cores. It changes from machine to machine, and on the Mac with Apple silicon it is far above 8.

### 2. The timings file is in the repo, and only `test:timings` writes it

`test/timings.json` is committed. `test` and `test:ci` read it but never write it, so an ordinary run leaves the working tree clean. `test:timings` runs `bun --no-env-file test --parallel=8 --preload ./test/cleanup.ts --timings=test/timings.json --update-timings ./test`, then runs `scripts/test-timings.ts`. That script reads the file and fails when a file took over 240,000 ms. It names each such file with its duration in minutes and seconds.

The durations come from one machine. They only order the files, and they are the record that the limit holds. The file holds test file names and numbers only, so it is safe in a public repo.

Rejected:
- `--update-timings` on every run. It would change a tracked file after every local run.
- A timings file that is not committed. CI would then never start the slow files first, and nobody could see the durations.

The script runs whether or not the tests passed, so that a failing test does not hide a file over the limit. Its exit code is the test run's exit code when that failed, and otherwise its own.

### 3. Splitting a file over the limit

A file over 240 s is split into two files by its top-level `describe` blocks, so that each half is near half the time. The set-up both halves use moves into a helper file `test/<area>-at.ts`, as `test/pull-at.ts` does. Each half gets a name that says what it tests, not `-2`. Each test keeps its name. Every reference in `docs/` to a moved test (the "Tests: `test/<file>`, "<name>"" lines) is changed to the new file. A search for the old file name in `docs/`, `openspec/specs/` and `test/` finds nothing afterwards.

A file is split only if the measured run shows it over the limit. A file under the limit stays as it is.

### 4. Measure first, with a profile that is never committed

The measurement uses a preload in `.scratch/`, given only on the command line of the measured runs, and no change in `src/`. The preload wraps `Bun.spawn`, `Bun.spawnSync`, `Bun.sleep` and `spawn`, `execFile` and `spawnSync` of `node:child_process`. It appends one line per call to a log of its own process: the program's name, its start, and its duration. It measures:

- the 5 slowest files of the first timings run, each alone;
- for each file: its wall time, the number and total duration of child programs by name, and the total time in `Bun.sleep`.

The results, and the cause chosen to fix, are written as a decision in this file, under "Decisions during implementation".

Candidates, in the order the numbers in "Context" suggest, to be confirmed by the measurement:

- **Fixed waits.** Shorter intervals where tests wait for something to happen: `pollMs` in the engine's tests (already an option), `until` in `test/triage-at.ts`, and the stand-in Archon's lock. `waitForLock` in `src/lock.ts` is the factory's own code, and changes only with a test-only option, if at all.
- **Git repos made per test.** `newUpstream` and `commit` in `test/git-repos.ts` start several git processes per repo. A template repo made once per worker and copied per test removes most of them.
- **The sbx stand-in.** Building it once per run, if sbx calls turn out to be a large share after all.

A cause is fixed when it has a clear fix that keeps each test's meaning. Its gain is measured on the same files, before and after.

### 5. Tests that fail under load

The first runs at 8 files at a time are three full runs in a row. A test that fails in any of them, and passes alone, is fixed. The usual fix is to wait for the condition, not for a time, as `until` does. The fix is recorded as a decision with the test's name. The number of files at a time is not lowered for it.

## Risks / Trade-offs

- [Load at 8 makes more tests flaky.] → Three full runs before the change is done (decision 5). A test that cannot be made independent of load is a question for the maintainer, not a lower number.
- [The durations go stale as tests are added.] → They only order the files, so a stale file costs a little speed, not a failure. `docs/testing.md` says to run `bun run test:timings` after adding many tests, and when a run feels slow.
- [A file under 4 minutes on the maintainer's Mac is over it on a slower machine.] → The limit is defined for a local run (proposal, decision 2). CI does not check it.
- [The gain from the measured cause is small.] → The change still lowers the time through 8 files at a time and the slowest files first. The design records what was measured, so the next attempt starts from numbers.
- [Splitting a file moves tests that docs and specs name by file.] → Decision 3's search for the old name.
- [A template repo copied per test could share state between tests.] → The copy is a new folder per test, made with `cp -R` of a repo that nothing changes after it is made. A test that changes the template's own folder would fail the other tests at once.

## Migration Plan

Nothing to migrate. A developer gets the new speed with the next pull. To go back, set `--parallel=4` in `test` and remove `--timings` from both scripts.

## Decisions during implementation

**D1. The stand-in for sbx changes a sandbox's record one call at a time.** The first full run at 8 files at a time (595 s, 22 December 2026) failed "a run goes first > also one that starts while the sandbox is still starting for the shell" in `test/shell.test.ts`, and the same test failed in 5 of 8 copies run at once. One cause was in the stand-in: `exec` read the record, marked it running and saved it with no lock, so a `stop` saved in between was undone by the late save. The real sbx is one service that takes calls in turn, so this cannot happen there. Now each change of a record (start, stop, removal, ports, network rules) reads it again under a lock of its own (`changing` in `test/stand-in-sbx.ts`). The lock is the factory's own `tryLock` (`src/lock.ts`), which the system gives back when a call is killed, so no lock is left behind. A program that `exec` starts in a sandbox stopped or removed meanwhile is ended at once. The code review of 22 December 2026 found the first version incomplete (removal and network rules were not under the lock, and a directory lock could be left behind or taken from its holder); this is the version after it. Tests: `test/sbx-stand-in.test.ts`, "calls on one sandbox at the same moment". Rejected: lowering the number of files at a time (design decision 5), and accepting the error in the test, which would hide the second cause (D2). Source: design decision 5; Common under load. To undo: "revert D1", which puts back the stand-in's unlocked changes.

**D2. A step that closes a shell tries the stop again while the shell holds the sandbox, and stops it once more when it gets it.** With D1, 3 of 16 copies still failed, and the run test "also one that begins while the sandbox is still starting for the shell" hit its time limit for the same reason. The step waits for the shell's sandbox lock and stops the sandbox again and again (`SandboxLocks.take` in `src/sandbox/locks.ts`), "because a shell can have the lock before its program has started". But the shell's `sbx exec` can start the sandbox just after a stop, before the step checks it, and `driver.stop` then throws "could not be stopped", which failed the step at once. This window exists with the real sbx too. Now, while the shell holds the lock, a failed stop is tried again after 300 ms, and the step fails when 3 stops in a row fail. When the step gets the lock after a stop that failed, it stops the sandbox once more, now that no shell can start it, and fails with that stop's error if it fails. So a step never goes on after a failed stop without a stop that worked; the code review of 22 December 2026 found that the first version could. The stop at the end of a step and before an update is unchanged, so the spec's "The sandbox does not stop" holds. This changes `src/`, which design "Non-Goals" excluded: it is a deviation. Tests: `test/ticket-sandbox.test.ts`, "a step closes a shell", with two escapes; 16 of 16 copies of the two shell tests passed under load afterwards. Rare without load: a shell started within a moment of a step. To undo: "revert D2", which fails the step at the first stop that sees the sandbox running.

**D3. The three full runs of task 1.2 are runs of `bun run test:timings`.** It is the same full run at 8 files at a time as `bun run test`, and it also writes the durations that task 2.3 needs, so each run counts for both tasks and the measurement is not spent twice. The first run of `bun run test` (595 s) is the start of the count only if it passed, and it did not: the count starts after D1 and D2. Rejected: three runs of `bun run test` and a fourth for the timings, which costs another 10 minutes for nothing more. Source: tasks 1.2 and 2.3. To undo: "revert D3", which means running `bun run test` three more times.

**D4. `test:timings` drops the durations of test files that are gone.** The code review found that Bun's `--update-timings` keeps every file of the timings it read, so after a file is split in two (task 4.1) its old name would stay over the limit and `test:timings` would fail for ever. After its run, `scripts/test-timings.ts` now drops each file that no longer exists and says so. Rejected: writing to an empty file each time, which loses the order of the slowest files for that run. Source: spec "No test file takes longer than four minutes"; Always after a split. Test: `test/test-timings.test.ts`, "with a failing test", which starts with a duration for a file that is gone. To undo: "revert D4".

**D5. The test of `test:timings` is far from its limit.** The code review found that the first version gave the nested run a limit of 400 ms and a file of 600 ms, so the load of a full run beside it could change the result. Now the limit is 3 s, the slow file takes 6 s, the fast one far less, and the duration is matched by its form, not its value. Source: design decision 5. To undo: "revert D5".

**D6. The durations of the first timings run (task 2.3).** `bun run test:timings` passed every test (2,480 passed, 1 skipped, 504 s) and found three files over the limit: `test/install-update.test.ts` 376 s, `test/dispatch.test.ts` 347 s and `test/host-steps.test.ts` 274 s. The next seven: `test/ticket-sandbox.test.ts` 199 s, `test/engine.test.ts` 189 s, `test/ticket-close.test.ts` 180 s, `test/spec-approval.test.ts` 159 s, `test/pull-request-tickets.test.ts` 140 s, `test/triage.test.ts` 112 s, `test/agent-step.test.ts` 106 s. All files took 3,053 s together. The run's wall time, 504 s, is close to the slowest file plus what was left, so the three slow files set how short a run can be. It ran before the fixes D1 (final), D2 (final), D4 and D5.


**D7. Where a test's time goes (task 3.1), and the cause chosen.** The 5 slowest files ran each alone with the profile preload of design decision 4, on 22 December 2026. Wall time, child programs, and the largest share:
- `test/install-update.test.ts`: 339 s; 775 child programs; 293 runs of the compiled `wozka` took 1.3 s each (392 s summed), `install.sh` and the drivers most of the rest. A trial showed why: the first run of each new copy of a compiled Bun binary takes 560 to 830 ms on this Mac, and 21 ms after that, also for an APFS clone or a hard link; each test copies the installed factory, so each pays it.
- `test/dispatch.test.ts`: 423 s; 36,325 child programs, 19,294 of them calls of the sbx stand-in (447 s summed, 23 ms each); waits 36 s.
- `test/host-steps.test.ts`: 335 s; 25,786 child programs, 13,166 sbx calls (379 s); waits 3 s.
- `test/ticket-sandbox.test.ts`: 268 s; 17,356 child programs, 12,172 sbx calls (352 s); waits 5 s.
- `test/engine.test.ts`: 217 s; 10,454 child programs, 6,034 sbx calls (169 s), the Archon stand-in 131 s, and 63 s in the engine's polls of 100 ms.

A second profile of `test/dispatch.test.ts` named the sbx commands: `policy ls` 4,062, `policy rm` 2,778, `ls` 2,664, `exec` 1,878, `secret` 1,470, `policy deny` 1,200, `stop` 1,002, and others. These are the factory's own calls, not polls of the tests, so fewer of them would change what the factory does. The cost of each call was then measured: 12 to 14 ms from source alone, about the same from a bundle built once (so building the stand-in once, the maintainer's first idea, saves under 1 ms a call), and 16 to 20 ms through the `/bin/sh` wrapper that started every call, against 12.6 ms when Bun starts the stand-in itself from its first line. The cause chosen is that wrapper: the sbx calls are the largest share in four of the five files, and removing the shell is a fix in the test helpers only. Rejected for now: the engine's poll (a smaller share, in one file); the first-run check of `wozka` copies (it would change what `test/install-update.test.ts` installs, and the split of task 4.1 halves that file anyway); fewer sbx calls (a change of the factory).

**D8. No fix of a measured cause (task 3.2): the sbx stand-in keeps its shell, and the files over the limit are split instead.** To test the cause chosen in D7, `test/stand-ins.ts` was changed so that Bun starts the stand-in programs itself, with no `/bin/sh` before it. Measured afterwards, each file alone with the same profile: `test/dispatch.test.ts` 435.6 s against 433.2 s before, `test/install-update.test.ts` 350.2 s against 338.6 s, and `sbx policy ls` 18.1 ms against 19.0 ms a call. That is within the noise. The maintainer stopped the remaining measurement on 22 December 2026 and asked to revert the change ("revert D8"), so the stand-in starts as before. Task 3.2 says to fix nothing when no cause has a clear fix that saves more than a few percent, and to record that; this is that record. Task 3.3 needs no change in the docs, because no helper changed. The wall time of a run is set by its slowest files, so the time is gained by splitting them (task 4.1). Rejected: fewer sbx calls (a change of the factory, a Non-Goal); a template git repository per worker (git is a smaller share than sbx in every file measured). Source: tasks 3.2 and 3.3; the maintainer's request.

**D9. How the three files over the limit were split (task 4.1).** At the maintainer's request on 22 December 2026, before the run after group 3 that task 4.1 names: the first timings run (D6) already showed the three files over the limit, and D8 changed nothing that could bring them under it. Each was split in two by design decision 3, and each half run alone, one after the other:
- `test/install-update.test.ts` (83 tests) became `test/install-and-interrupted-update.test.ts` (46 tests, 193 s alone: `wozka install`, the check of release files, and the updates that are killed or stopped) and `test/update.test.ts` (37 tests, 162 s alone: the rest of `wozka update`), with the set-up in `test/install-at.ts`. Almost all of its tests were in one top-level block, `wozka update`, so it was split inside that block; both files keep `describe('wozka update', …)`, so each test keeps its full name. This is a deviation from "by its top-level describe blocks" in design decision 3, which had no cut near half the time.
- `test/dispatch.test.ts` (63 tests) became `test/dispatch-events.test.ts` (34 tests, 153 s alone: events, order, refusals, restarts, routed tickets and developer's specs) and `test/dispatch-review-and-stories.test.ts` (29 tests, 179 s alone: the review loop and the close, and stories), with `dispatchAt` in `test/dispatch-at.ts`. The first cut, the dispatcher against the later stages, gave 126 s against 209 s, so the two describes of developer's specs moved to the first file.
- `test/host-steps.test.ts` (106 tests) became `test/host-steps-pull-request.test.ts` (50 tests, 115 s alone: the steps up to a pull request) and `test/host-steps-review.test.ts` (56 tests, 135 s alone: the steps on an open pull request), with the set-up in `test/host-step-at.ts`.

The references in `docs/` and in the comments of other test files name the new files; the records D6 to D8 keep the old names, because they are measurements of those files. Rejected: splitting into three or more files (two halves are each under the limit alone). Source: design decision 3 and task 4.1. The full run afterwards (`bun run test:timings`, 22 December 2026): 2,484 passed, 1 skipped, 0 failed across 65 files, in 487.6 s, and each file took at most 4 minutes; the slowest are `test/ticket-sandbox.test.ts` 234.6 s, `test/dispatch-review-and-stories.test.ts` 207.4 s and `test/install-and-interrupted-update.test.ts` 201.7 s. The 4 more tests than in D6 are the tests of D1 and D2. All files together took 3,230 s, so 8 at a time need at least 404 s: a run is now set by the sum of the work, not by its slowest file. To undo: "revert D9", which puts back the three files.
