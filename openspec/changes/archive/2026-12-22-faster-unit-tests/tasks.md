# Tasks

The decisions are those in `proposal.md` and `design.md`. Temporary files, such as the profile preload and its logs, go in `.scratch/` and are never committed. Durations come from the maintainer's Mac. Write each decision taken during the work in `design.md` under "Decisions during implementation".

## 1. Eight files at a time locally, four in CI

- [x] 1.1 Set `--parallel=8` in the script `test`, add the script `test:ci` with `--parallel=4` and otherwise the same options, and make `.github/workflows/release.yml` run `bun run test:ci` (design decision 1). Done when `bun run test` prints `8x PARALLEL`, `bun run test:ci` prints `4x PARALLEL`, and the workflow has no other `bun run test` step.
- [ ] 1.2 Run `bun run test` three times in a row (design decision 5). Fix each test that fails in any run and passes alone, so that it waits for its condition and not for a time, and record each one as a decision with its name. Do not lower the number of files at a time. Done when three runs in a row pass, and the wall time of each is written in `design.md`. If a test cannot be made independent of load, take it to the maintainer in the final report, with the test's name and what it waits for.
  **Not done when the change was archived (22 December 2026).** One passing full run after the review fixes and the splits (D9: 2,484 passed, 1 skipped, 0 failed, 487.6 s). An earlier passing run (D6, 504 s) came before the review fixes, so it does not count. Two more passing runs in a row are missing.
- [x] 1.3 Change `docs/testing.md`: 8 files at a time for `bun run test`, 4 for `bun run test:ci` in CI, and why. Done when the doc names both scripts and their numbers, and says nothing more about "four test files at a time" for the local run.

## 2. The slowest files first, and the limit of four minutes

- [x] 2.1 Write `scripts/test-timings.ts` (design decision 2). It reads `test/timings.json`, lists each file over 240,000 ms with its duration in minutes and seconds, and exits 1 when there is one. Done when `test/test-timings.test.ts` covers: all files within the limit; one file at 4 minutes and 10 seconds, which is named with "4 min 10 s"; a file exactly at the limit, which passes; a missing or malformed timings file, which fails and says so.
- [x] 2.2 Add `--timings=test/timings.json` to `test` and `test:ci`, and add the script `test:timings`. It runs the unit tests at 8 files at a time with `--update-timings`, then `scripts/test-timings.ts`, also when a test failed, and exits with the test run's code when that failed. Done when, on a copy of the tests with one failing test, `bun run test:timings` updates the file, still lists a file over the limit, and exits 1.
- [x] 2.3 Run `bun run test:timings` and commit nothing yet: keep `test/timings.json` in the working tree. Write the 10 slowest files and their durations in `design.md`. Done when the file names every file under `test/` that ends in `.test.ts`, and the list is in `design.md`.
- [x] 2.4 Change `docs/testing.md`: the timings file, that the slowest files start first, `bun run test:timings` with its limit of 4 minutes per file in a local run at 8, that CI does not check the limit, and when to run it (after adding many tests to a file, or when a run feels slow). Done when the doc says each of these, and the command in it runs as written.

## 3. Where a test's time goes

- [x] 3.1 Write the profile preload in `.scratch/` (design decision 4). It logs each call of `Bun.spawn`, `Bun.spawnSync`, `Bun.sleep`, and `spawn`, `execFile` and `spawnSync` of `node:child_process`, with the program's name and the duration. Run the 5 slowest files of task 2.3, each alone, with it. Done when `design.md` has, for each of the 5 files: the wall time, the number and total duration of child programs by name, and the total time in `Bun.sleep`, and names the cause chosen to fix, with the reason.
- [x] 3.2 Fix the chosen cause (design decision 4, candidates). Keep what each test shows. A change in `src/` is only a test-only option. Done when:
  - the same 5 files, each alone, have their wall time before and after written in `design.md`;
  - each changed test file still passes alone;
  - `bun run typecheck` passes.

  If the measurement shows no cause with a clear fix that saves more than a few percent, fix nothing, and write the measurement and that reason in `design.md` as a decision.
- [x] 3.3 If the fix changes a helper or stand-in that `docs/testing.md` describes, change the doc to match. Done when the doc describes the helpers as they are, or when task 3.2 changed none that it describes.

## 4. Files over the limit

- [x] 4.1 Run `bun run test:timings` again after group 3. Split each file over 240 s into two by its top-level `describe` blocks, with the shared set-up in `test/<area>-at.ts` and a name for each half that says what it tests (design decision 3). Every test keeps its name. Done when:
  - `bun run test:timings` passes;
  - each split half passes alone;
  - the count of tests in a full run is the same as before the split;
  - a search for the old file name in `docs/`, `openspec/specs/` and `test/` finds nothing.

  If no file is over the limit, split nothing, and write that in `design.md`.

## 5. The whole suite

- [ ] 5.1 Run `bun run typecheck`, `bun run test` and `bun run test:ci` once each, and `openspec validate faster-unit-tests`. Done when each passes. Write in `design.md` the wall time of `bun run test` before the change (747 s on 22 December 2026) and after it, and the time of `bun run test:ci`. If `bun run test` is still over 10 minutes, write what took the time, and name it under the outstanding issues of the final report.
  **Not done when the change was archived (22 December 2026).** `bun run typecheck` and `openspec validate faster-unit-tests` passed, and the full run of D9 at 8 files at a time took 487.6 s against 747 s before. `bun run test:ci` was not run, so its time is not known.
- [ ] 5.2 Keep `test/timings.json` from the last `bun run test:timings` run of task 4.1 in the working tree, so that it is committed with the rest of the change. Done when the file in the working tree is that run's, and `bun run test` reads it.
  **Not done when the change was archived (22 December 2026).** `test/timings.json` in the working tree is the one of the run of D9, after the splits, but it is not committed yet.
