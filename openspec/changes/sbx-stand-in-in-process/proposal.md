# Proposal

## Why

The unit tests keep the processor busy with starting programs. In three samples of 1 January 2027, the stand-in for sbx was 47%, 54% and 73% of the programs that the test process itself started. Each call starts a shell and then Bun, for about 13 ms of processor time on a Mac, to read or change a few small files.

In most of these tests sbx is not the subject: they try a ticket, a triage or a run, and only need its answers. When the test process gives those answers itself, the unit tests should need less time, in CI and on a developer's machine.

It is none of the 26 pieces of `docs/factory/build-plan.md`. It changes no behaviour of the factory.

## What Changes

- **The stand-in for sbx answers inside the test's process** for calls that only read or change its own records, such as the rules, the list of sandboxes and the settings.
- **It stays a program** for what has to be one: a command in a sandbox, a value on standard input, a call that is slow on purpose, every call from another process, and the tests about the calls themselves.
- **Both ways use the same code and the same files**, and the tests that hold the stand-in against the real sbx run against both.
- **A test helper that asks sbx about each site** no longer starts a program for each.

Decided by the maintainer on 2 January 2027: the stand-in runs inside the test's process where sbx is not the subject.

Decisions of the proposal, which the apply run takes as written:

| Decision | Why |
|---|---|
| The gain is measured on three test files before anything else is changed. Under 20% less processor time in total, the change stops there | The gain is a calculation so far: about 31%, 35% and 47% in the three samples, when an answer in the process costs nothing |
| Nothing in `src/` changes | The factory should have no second way to call sbx, not even one meant for tests |
| The tests of the sbx driver keep the program | They are about how the factory calls it |

Not built:

| What | Why |
|---|---|
| The same for git, Archon or the keyring | The tests need the real git. The others were a small part of the programs in the samples |
| One stand-in that keeps running as a service | Each call would still start a program to reach it |

### Requirements and findings covered

None of the requirement sections or red team findings. The rule that a stand-in says nothing about isolation stays, and no escape test moves.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `test-harness`: the stand-in for sbx has two ways to answer, which have to agree, and the one set of tests runs against both.

## Impact

- **Tests.** `test/stand-in-sbx.ts`, `test/stand-ins.ts`, `test/ticket-factory.ts`, `test/sbx-stand-in.test.ts`, `test/sbx-driver.test.ts`, `test/timings.json`.
- **Docs.** `docs/testing.md`, where it describes the stand-ins.
- **Not touched.** `src/`, the sandbox suite, the workflows.
- **Order.** It does not depend on `faster-ci`. After that one, the gain shows in CI as shorter parts.
