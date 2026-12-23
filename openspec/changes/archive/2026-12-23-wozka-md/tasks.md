# Tasks

Decisions are those in `proposal.md` and `design.md`. Every escape test has a control that shows the danger without the protection. Names, logins and addresses in tests are made up. When a trial shows that the design is wrong, fix it within the specs and record the deviation in `design.md`; ask only when a spec must change.

## 1. Reading

- [x] 1.1 Write `src/wozka-md/sections.ts` (design decision 1). Done when `test/wozka-md.test.ts` covers "Sections say who a text is for": each audience, the same heading twice, another heading after one, other spellings, headings in both kinds of fenced block, line endings of Windows, and an empty file.
- [x] 1.2 Write the reading, the order and the size limit in `src/wozka-md/files.ts`, with the personal file in `src/layout.ts` (decision 2). Done when the same file covers "Nested files apply to their folder", "A developer's personal file counts least" and "Unusable files are left out and said": a link, a file that is not UTF-8, one of 64 KB and one above, 150,000 characters over several depths, a personal file that is a link, and names with control characters made visible in the notes.
- [x] 1.3 Begin `docs/wozka-md.md`: the headings, who reads what, nested files, the order, the limits, and an example. Done when a test in `test/wozka-md.test.ts` reads the example with the code and compares the limits.

## 2. Work

- [x] 2.1 Add `removeInputFile` to `src/work/input.ts` and `writeInstructions` to `src/wozka-md/files.ts`, and call it in `useSandbox` (decision 4). Done when `test/instructions-file.test.ts` covers "Read from the base branch only" and "Agents get the instructions in a file of the factory's", with the escapes "an agent changes the file", "an agent plants instructions for the next step", "a link in its place" and "a pull request brings its own" and their controls, and that a commit after a step does not hold the file.
- [x] 2.2 Add the submodules that the ticket may change. Done when the same file covers "Submodules count as folders" at work, with the escape "a stranger's repo as submodule" and its control, a `WOZKA.md` in a folder above the submodule, and one below its root.
- [x] 2.3 Say what was left out at the start of a run (decision 5). Done when the same file shows each line once per run through `warn`, and that the run goes on.
- [x] 2.4 Show that the text changes nothing on the host. Done when the same file covers the escape "a file that asks for more" with its control.
- [x] 2.5 Update `docs/workflows.md` (what the agent reads, and the line for a developer's own commands), `docs/superprojects.md` and `docs/configuration.md` (the personal file). Done when each names its tests, and the tests that read these docs pass.

## 3. Triage

- [x] 3.1 Write `instructions.json` in `openTriage`, for one repo, several and a superproject (decisions 2 and 4). Done when `test/triage.test.ts` covers the delta of `ticket-triage`, with the escape "a ticket that looks like a hint" and its control, and `test/superproject-triage.test.ts` the escape "a stranger's repo as submodule" in triage and its control.
- [x] 3.2 Tell the triage agent how to use it (decision 6). Done when `test/triage.test.ts` checks the command's text, and covers the escape "a hint against a rule" with its control.
- [x] 3.3 Update `docs/triage.md`: what a triage reads, hints, and the accepted risk that one can steer a ticket to a workflow without approval where no rule applies. Done when it names the tests, and a `triage.yaml` of the developer's is told to read the file.

## 4. The commands and pull request tickets

- [x] 4.1 Add `theInstructions` to every command in `src/engine/built-in.ts` (decision 6). Done when `test/default-workflows.test.ts` covers "The factory's commands say how to use them" for every command in the list, so that a new command without the paragraph fails, and checks which four name the part on pull requests.
- [x] 4.2 Add `WOZKA.md` to the instruction files of a pull request (decision 7). Done when `test/pull-instructions.test.ts` covers the delta of `pull-request-tickets` with the escape "an import of the branch's `WOZKA.md`" and its control, and `test/sandbox-docs.test.ts` passes with `docs/sandboxes.md` brought up to date.
- [x] 4.3 Add the names of the factory's commands to `docs/wozka-md.md`. Done when `test/default-workflows.test.ts` compares the list with the code.

## 5. Integration

- [x] 5.1 Write `e2e/wozka-md.test.ts` with the real Archon, the stand-ins for GitHub and a script in the place of the model: a repo with a root file, a nested one and a personal one; a triage that sees the hints; a `bugfix` whose first agent step plants an `instructions.json` and changes `WOZKA.md`, and whose review sees the base branch's text. The root file mentions `$CONTEXT` and `$ADOPTED_RUN_DIR`, which arrive as written. Done when it passes on the maintainer's Mac.
- [x] 5.2 Extend `sandbox/instructions.test.ts` with an agent step in a real sandbox that reads `.wozka/in/instructions.json`. It needs sbx signed in on the maintainer's Mac. When sbx is not ready, done when the summary says that it did not run.
- [x] 5.3 Run `bun run typecheck`, `bun run test`, `bun run test:timings` and `openspec validate wozka-md --strict`. Done when all pass and no test file takes longer than four minutes.
- [x] 5.4 Update piece 23 of the build plan, sections 1, 7, 8 and 10 of `docs/factory/configuration.md` (question 3 decided), section 6 of `docs/factory/requirements.md`, findings 3 and 10 of `docs/factory/red-team-review.md`, `docs/testing.md` and the README. Done when each names the change and claims no more than the tests show, and says that no real model was tried.

## Workflow follow-up

- Archive the change with `openspec archive wozka-md` once the maintainer has reviewed it.
