# Tasks

The decisions are those in `proposal.md` and `design.md`. Temporary files go in `.scratch/`. Write each decision taken during the work in `design.md` under "Decisions during implementation".

## 1. Is it worth it

- [ ] 1.1 Run `test/dispatch-stories.test.ts`, `test/triage.test.ts` and `test/ticket-sandbox.test.ts`, each whole and alone, and write their processor time in `design.md`. Done when the three numbers, user and system, are there.
- [ ] 1.2 Make `test/stand-in-sbx.ts` one function with a main part (design decision 1). Done when `test/sbx-stand-in.test.ts` and `test/sbx-driver.test.ts` pass unchanged.
- [ ] 1.3 Replace `runSbx` in `test/stand-ins.ts` (design decisions 2 to 4). Done when `test/sbx-stand-in.test.ts` runs `sbxContract` both ways, and shows: no program is started for a call that is answered here; a program sees what was changed here, and the other way round; `program: 'always'` starts one for each call; and a path that is not a stand-in of this process is started as a program.
- [ ] 1.4 Let `openSites` in `test/ticket-factory.ts` call `runSbx`. Done when the files that use it pass.
- [ ] 1.5 Measure the three files again, as in 1.1. Done when `design.md` has the numbers before and after. Under 20% less in total, take the code back, leave the numbers, say so, and do not start group 2.

## 2. All tests

- [ ] 2.1 Use the program in `test/sbx-driver.test.ts` and in each test that reads with which variables or arguments sbx is started as a program. Done when they pass, and no other file asks for it without a comment that says why.
- [ ] 2.2 Run every unit test file that uses `standInSbx`, directly or through a helper. Fix a test that depended on how long a call takes, so that it waits for its condition, and record it. Done when all pass.
- [ ] 2.3 Change `docs/testing.md` where it describes the stand-in for sbx: the two ways, when a test needs the program, and where to add a new call. Done when it says each.
- [ ] 2.4 Run `bun run test:timings`, because the durations by which CI spreads the files change. Done when it passes and the new `test/timings.json` is in the change.

## 3. Together

- [ ] 3.1 Run `bun run typecheck`, `test/engine-boundary.test.ts`, `bun run test:sandbox ./sandbox/sbx.test.ts` on a machine where sbx is ready, and `openspec validate sbx-stand-in-in-process --strict`. Without sbx, leave its test to the sandbox suite of CI and say so. Done when all pass.
