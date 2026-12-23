# Tasks

## 1. Try it first

- [x] 1.1 With the real Archon and git's trace, list every git call of a run: its folder, its arguments and whether `GIT_DIR` was set. Do it for one repo, for several, for a triage, and for a step that is tried again while another works. Done when `design.md` has the list, and each folder has its row in the table of decision 1
- [x] 1.2 Put a first form of the program in Archon's `PATH` by hand and run the same four cases. Done when `design.md` says that each run ends as before, and how much time the program adds to a call and to a run. When a run fails or a call takes over 20 ms longer, fix the design within the specs and record the deviation

## 2. The program

- [x] 2.1 Write the program and its list of repos, with the table of decision 1 and the refusals of decision 2. Done when `test/engine-git.test.ts` covers each row, a subfolder, `-C`, several `-C`, a link that leads out of the worktree, `init` and `clone`, a folder name with spaces and quotes, and the message of a refusal
- [x] 2.2 Escape tests with a planted `.git` file, each with its control on the system's git: in the worktree, in a submodule's folder, in another folder, and as the main repo that the file names. Done when they pass in `test/engine-git.test.ts`

## 3. The run

- [x] 3.1 `Archon.environment()` and the engine: write the program and the list for each run, triage included, and remove them when the run ends. Done when a test shows two runs at the same time with their own lists, and nothing left after a run that ended, failed or was killed and cleaned up
- [x] 3.2 A host step of a developer's workflow gets the same git. Done when `test/` shows a refused `git init` with its message, and `git status` in the worktree as before

## 4. The real Archon

- [x] 4.1 Escape test in `e2e/superproject-archon.test.ts`: two agent steps side by side, the worktree's own `.git` file replaced while one is tried again. Done when the planted program does not run, and runs in the control without the factory's git
- [x] 4.2 The same for one repo without submodules, in `e2e/`. Done when it passes with its control

## 5. The smoke test, docs and checks

- [x] 5.1 The check `host git` also replaces the `.git` file and calls git as Archon does. Done when `test/smoke-test.test.ts` shows it failing with the system's git in place of the factory's, and no test file takes over four minutes
- [x] 5.2 Update `docs/worktrees.md`, `docs/workflows.md` (what a host step's git does, and the way out), `docs/smoke-test.md` and the local `docs/factory/red-team-review.md`. Done when none of them still says that this gap is open
- [x] 5.3 Run `bun run typecheck`, `bun run test:timings`, `bun run test:e2e`, and `bun run test:sandbox` with a release built from the change. Done when all pass and `openspec validate host-git-for-archon --strict` is valid
