# Proposal

## Why

The next pieces build worktrees, sandboxes and the repo guard, and every security decision behind them needs an escape test. Today there is no place for a test that needs a real sandbox, and ordinary CI cannot run one: it takes a Mac with someone signed in to Docker. Tests with a fake sbx alone would only show that the factory agrees with our own idea of sbx.

This is piece 3 of `docs/factory/build-plan.md`.

## What Changes

- **A stand-in for sbx.** A fake `sbx` for the unit tests that keeps track of sandboxes: create, run a command, list, stop, remove. The stand-in for Archon stays, and both are made in the same way.
- **One set of tests for the stand-in and the real sbx.** What the stand-in claims about sbx is checked against the real one, so it cannot drift away unnoticed.
- **A sandbox suite.** `bun run test:sandbox` runs on a Mac with sbx running and someone signed in. It fails when it cannot run, instead of skipping. CI does not run it.
- **Sandbox checks in the smoke test.** `wozka install` and `wozka update` run them when sbx is ready. When it is not, they go ahead and name what was not checked and why. A check that runs and fails stops them.
- **A first escape test.** A program in a sandbox cannot read a file that lies outside the folder it was given. Later pieces add theirs in the same place.
- **A step before publishing.** `docs/releasing.md` asks for the sandbox suite on the draft release. A person does it, and nothing enforces it.

Decided by the maintainer on 16 December 2026, which settles item 17 of requirements section 13:

| Question | Decision |
|---|---|
| Which stand-ins now | sbx. GitHub's comes with the first piece that calls GitHub (9 or 10), because how the factory will talk to it is not settled |
| Sandbox checks in the update | Run when possible, otherwise named as not checked |
| When the sandbox suite has to pass | Before a release is published |

Out of scope:

- Creating sandboxes for tickets, presets, network rules and the other escape tests of requirements section 10 (pieces 4 and 7 to 9).
- Tests that use a model. They cost money and need a Claude sign-in. The first workflow that runs an agent brings them.
- Installing, starting, updating or signing in to sbx.

### Requirements and findings covered

| Source | What this change implements |
|---|---|
| Requirements, section 10, "Host commands never trust the worktree" | The place where each of its escape tests goes, in the suite and in the smoke test. The tests themselves come with pieces 7 to 9 |
| Requirements, section 10, "Versions are pinned" | Sandbox checks on every update of the factory. The factory has no wrapper yet, so they test plain sbx |
| Requirements, section 13, item 17 | Settled as above |
| Build plan, piece 3 | All of it, apart from the stand-in for GitHub |
| Red team finding 18 | Sandbox checks in the smoke test. The checks of the network and the connectors need pieces 4 and 7 |

## Capabilities

### New Capabilities

- `test-harness`: what contributors can rely on from the tests that stand in for other programs and from the tests on a real sandbox.

### Modified Capabilities

- `factory-update`: the smoke test no longer does without a sandbox in every case. It runs sandbox checks when it can, and the update names those that did not run.
- `factory-release`: the sandbox suite passes before a release is published.

## Impact

- **Code.** The smoke test and its report (`src/smoke-test.ts`), the place that starts it (`src/transition.ts`), the internal `smoke-test` command and `src/sbx.ts`. New test files, and a `sandbox/` folder for the suite.
- **Between two versions.** The internal `smoke-test` command gets one optional argument, and its report one optional field. An older factory can still read it.
- **Developer's machine.** An installation or update can create one small sandbox, for the duration of the test, and removes it again. It is made with the developer's own sbx, which may download an image for it the first time.
- **Dependencies.** None added.
- **Docs.** `docs/smoke-test.md`, `docs/releasing.md` and the README. The decisions also go into the design docs, which are kept outside the public repo.
