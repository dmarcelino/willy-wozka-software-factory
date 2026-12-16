# Proposal

## Why

A ticket's life is a chain of short runs with long waits between them. The factory has to know after a restart which tickets it works on, which comments are its own, what the developer approved and what a ticket has used. Nothing keeps that yet, and the worktree manager, the repo guard and the poller all need it.

This is piece 5 of `docs/factory/build-plan.md`.

## What Changes

- **One small database file** in the factory's folder, readable by the user only. Several factory processes can use it at the same time.
- **Tickets and their stage.** A ticket is recorded once, and its stage changes only from the stage the caller expects. Two processes can therefore not both take the same step.
- **The factory's own comments.** A fingerprint is recorded before posting and the id after it. A comment is recognised by its id, or by its fingerprint while the id is not known.
- **Approvals given to repos**, each for exactly one content.
- **Usage per ticket**, in tokens. A figure that is reported twice counts once.
- **No text and no secrets.** The store holds ids, names, fingerprints, numbers and times.
- **No backup**, as decided. A lost store means an empty one. A damaged store is reported and never replaced silently.
- **Updates.** A new version tests itself on a copy of the store before it becomes active, and changes the store's form only once the update has ended. After a failed update, the previous version can still read its store.

There is no command and no visible change for users. Later pieces bring both.

Out of scope, with the piece that adds it to the store:

| What | Piece |
|---|---|
| Where a ticket's worktree and branch are | 6 |
| The sandbox of a ticket, and collecting the usage figures | 7 |
| What an approval covers, showing the changes, the command, taking an approval back, and whether approvals are signed (red team finding 11) | 8 |
| Which events were handled, and the thread as an authorized person vouched for it | 10 |
| How a fingerprint is calculated, starting from "now" on an unknown thread, and the circuit breaker | 11 |
| The usage budget | 25 |

### Requirements and findings covered

| Source | What this change implements |
|---|---|
| Requirements, section 5, "Who posts the factory's comments" | Only: the ids in one small database file without a backup, and the fingerprint before posting |
| Requirements, section 7, "Claude sign-in" | Only: a place for the consumption per ticket |
| Requirements, section 10, "A repo's `.archon/` content is checked" | Only: a place for what the developer approved. The check is piece 8 |
| Build decisions 2 and 8 | The store is part of the tested update. Loop protection is kept light |
| Build plan, piece 5 | All of it |

No security decision of requirements section 10 is completed here, so there is no new escape test. That a sandbox cannot read the store follows from the existing check `sandbox isolation`, which tries a file outside the sandbox's folder.

### Assumptions to confirm

- **Approvals live in the store.** The build plan says so. `configuration.md`, section 3, lists them under the machine configuration, and normally wins over the build plan. This change follows the build plan, because it names the store explicitly and because approvals are given by a command and not typed in a file.
- **The names of the stages** are a proposal, derived from section 3 of the requirements. See decision 4 in `design.md`.

Left open, because section 13 of the requirements lists it as undecided: how long records of ended tickets are kept (point 5). This change deletes none. Failure and stopping a ticket (points 1 and 2) get no stage yet.

## Capabilities

### New Capabilities

- `state-store`: what the factory remembers between runs and restarts, what it does not keep, and what happens when the store is lost, damaged or of another version.

### Modified Capabilities

- `factory-update`: a new version is tested on a copy of the state store before it becomes active.

## Impact

- **Code.** A new folder `src/state/`. The path of the file in `src/layout.ts`. A new check in `src/smoke-test.ts`, its option in `src/cli/smoke-test.ts`, and the copy in `src/transition.ts`.
- **What two versions agree on.** `wozka smoke-test` gets an optional `--state <file>`. No release has been published, so no older factory is affected.
- **Dependencies.** None added. SQLite comes with Bun, which is already used for the lock.
- **Docs.** A new `docs/state.md` for contributors, and `docs/smoke-test.md`. The README does not change, because nothing uses the store yet.
