# Design

## Context

See proposal.md for the reasons. Facts that shape the approach:

- The factory calls sbx through `runSbx(program, args, timeoutMs, signal)` in `src/sbx.ts` almost everywhere. The exceptions start the program themselves: a command in a sandbox (`src/sandbox/sbx-driver.ts`, with `sbxPlace`), a secret on standard input, and `checkSbx`, which asks for the version.
- `standInSbx` in `test/stand-ins.ts` writes a shell script that starts `test/stand-in-sbx.ts` with a configuration file. All state is in files: a folder for each sandbox, `calls`, the rules and the settings. Changes of one sandbox are made under the factory's file lock.
- `test/stand-in-sbx.ts` reads its arguments when it is loaded, prints to standard output and ends with `process.exit`.
- Drivers such as `test/ticket-driver.ts` are processes of their own, which are killed halfway. Host steps are too.
- `openSites` in `test/ticket-factory.ts` asks sbx about each site it knows, 23 calls in one sample, and starts the program without `runSbx`.
- Bun's `mock.module` can replace `runSbx` for modules that were loaded before. Tried on 2 January 2027 with Bun 1.4.5: once from a preload with a test of `test/ticket-sandbox.test.ts`, which passed and made 48 such calls, and once from a module that the test file imports last.

Programs started by the test process, in samples of a few tests:

| File | All | sbx | Of those, commands in a sandbox |
|---|---|---|---|
| `test/dispatch-stories.test.ts` (1 test) | 733 | 342 | 34 |
| `test/triage.test.ts` (7 tests) | 1,106 | 595 | 52 |
| `test/ticket-sandbox.test.ts` (1 test) | 103 | 75 | 6 |

## Goals / Non-Goals

**Goals:**

- At least 20% less processor time for these three files together.
- One implementation of each call, whichever way it is reached.

**Non-Goals:**

- No change in `src/`.
- No change to what a test shows.

## Decisions

### 1. One function, two ways to it

`test/stand-in-sbx.ts` becomes a module with one function that takes the configuration and the arguments, and returns the exit code, the output and the error output. What ends the program today (`fail`, `unknown`, `process.exit`) ends the function with a result. A small main part, run only when the file is started as a program, prints that result and exits with its code.

Commands in a sandbox (`exec`), `--as-curl`, `--as-ssh-add` and `secret set-custom` stay in the program's part.

### 2. `runSbx` is replaced in the tests

`test/stand-ins.ts` replaces `runSbx` with `mock.module`. The replacement knows the path of each stand-in that `standInSbx` made in this process:

- A known path and a call that can be answered here: the function of decision 1.
- Anything else: the real `runSbx`. So the real sbx, and a stand-in of another process, are called as before.

The result is given in a later turn of the event loop, as a program's would be, so that a test cannot pass only because the answer came at once. A call whose signal was aborted already goes to the program, which has the factory's own handling of that.

*Alternative:* an option in `src/` to hand in a runner. `runSbx` is called with a path in four files, so the option would go through all of them, for tests only.

*If the replacement does not hold in some test file:* put it in a preload of `test` and `test:ci`. That was tried too.

### 3. Which calls

Inside the process: `version`, `diagnose`, `ls`, `settings ls`, `secret ls`, `port`, `policy`, `stop`, `rm`, and `create`, except when the test makes it slow or delays it.

A test gets the program for all calls with `standInSbx({ program: 'always' })`. `test/sbx-stand-in.test.ts` uses it for one of its two runs, `test/sbx-driver.test.ts` for all, and so does each test that reads with which variables sbx is started.

### 4. The same records

The function reads the configuration and the state from the files for each call, as the program does, and keeps nothing in memory. It takes the same lock. A call inside the process does all of its work in one turn, so two of them cannot wait for each other. It can wait for a program that holds the lock, for as long as that writes one file.

### 5. Measured first

Measure processor time, user and system, of the three files of the table, each whole and alone, before and after decisions 1 to 4. Under 20% less in total, go no further, take the code back, and write the numbers here. The change is then archived without its spec, as not built.

## Risks / Trade-offs

- [The two ways drift apart] → One function, and `test/sbx-contract.ts` runs against both.
- [A test passed only because each call took 15 ms] → That test depends on time, and the specs forbid it already. Fix the test, and record which one.
- [A fault in how the factory starts sbx is no longer seen by most tests] → The driver's tests, the drivers that are killed, the host steps and the sandbox suite still start a program.
- [`mock.module` changes with a new Bun] → The version is pinned, and a test shows that no program was started.
