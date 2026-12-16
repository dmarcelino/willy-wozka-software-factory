# Design

## Context

See `proposal.md` for the motivation and the decisions. What exists:

| Part | State |
|---|---|
| `test/` | Unit tests. A stand-in for Archon (`test/stand-in-archon.sh`, a shell script that `test/releases.ts` fills in). For sbx only a script that prints a version |
| `e2e/` | Tests with the real Archon. They need no sandbox and run in CI on every pull request |
| `src/smoke-test.ts` | A list of named checks. The new version runs them, the installed version reads the JSON report |
| `src/sbx.ts` | Reads sbx's version |

Facts that shape the approach. "Help" is what `sbx 0.56.0` says about itself, "Run" was tried on 16 December 2026, "Source" is this repo.

| Fact | Basis |
|---|---|
| The smoke test is started with a fixed system `PATH`. An sbx installed with Homebrew is not on it | Source |
| `sbx version --json` answers with `server.state` `unavailable` while the service is stopped. `sbx daemon status` then says `stopped` | Run |
| `sbx create shell <folder> --name <name>` makes a sandbox without an agent. `sbx exec` passes on the exit status of the command, and exits with 125 when it could not run it | Help |
| While the service is stopped, `sbx diagnose --json` exits with 1 and has a check with `id` `daemon` and `status` `fail`. It does not start the service | Run |
| In a session over SSH, where macOS keeps the login keychain closed, the service does not start, and `sbx ls` fails with "SBX could not read Docker credentials because macOS Keychain denied access". Being signed in is therefore not enough | Run |
| A folder is mounted at the same path as on the host, unless told otherwise | Help |
| `--no-input` makes sbx fail instead of asking a question | Help |
| By default sbx links a shared store of skills into a sandbox. `--skills off` prevents it | Help |
| `sbx rm --all`, `sbx prune` and `sbx reset` reach sandboxes of the developer | Help |

What task group 1 showed with the real sbx 0.56.0 on 16 December 2026:

| Call | Answer |
|---|---|
| `sbx diagnose --json --no-input` | `checks[]` with `id`, `status` and `message`. Ready means `pass` for `daemon` and for `authentication`. It works without the service, then exits with 1 and has `authentication` as `skip` |
| `sbx create shell <folder> --name <name> --skills off --no-input --no-progress` | Exit 0. 14 seconds the first time, with the image being downloaded, and 3 seconds after that. Exit 1 when the name is taken |
| `sbx exec <name> <command>` | Runs in the folder, at the same path as on the host. Passes on the exit status. 127 for an unknown command, 125 for an unknown sandbox. Starts a stopped sandbox |
| `sbx ls --json` | A list with `name`, `status` (`running` or `stopped`), `agent` and `workspaces` |
| `sbx stop <name>`, `sbx rm --force <name>` | Exit 0, and 1 for an unknown sandbox. Files made inside are still there after a stop. Without `--force`, a running sandbox is not removed |
| An unknown command or option | Exit 1, and the error names it |
| Reading a file next to the sandbox's folder | Fails with "No such file". Inside the sandbox the parent folder exists, but does not show what the host has there |

- **Signed out.** Tried with an empty home folder instead of signing out: `sbx ls` then exits with 1 and says "not signed in to Docker". What `authentication` says while the service runs and nobody is signed in was not seen, so everything other than `pass` counts as not ready.
- **Network policy never set up.** Not tried, because that takes resetting the developer's policy. If it makes `create` fail, that is condition 4 of decision 3.
- The image of the `shell` sandbox stays on the machine after the sandbox is removed.

## Goals / Non-Goals

**Goals:**

- A later piece adds an escape test by adding one check, which then runs in the suite and in every update.
- A test that did not run is never mistaken for one that passed.

**Non-Goals:**

- The sandbox driver. The code here makes one plain sandbox for tests. Piece 7 decides how sandboxes for tickets are made, and its checks then use that.
- A stand-in that isolates. See decision 2.

## Decisions

### 1. Three suites, by what they need

| Command | Folder | Needs | Runs in CI |
|---|---|---|---|
| `bun run test` | `test/` | Nothing | Yes |
| `bun run test:e2e` | `e2e/` | The Archon package built from the pin | Yes |
| `bun run test:sandbox` | `sandbox/` | sbx ready, and a release folder in `WOZKA_SANDBOX_RELEASE` | No |

The sandbox suite has two files. `sandbox/sbx.test.ts` holds the real sbx against the shared tests of decision 2. `sandbox/release.test.ts` installs the factory from the release folder into a scratch folder and fails when a check was not run. Each file checks what it needs before its first test and throws when something is missing. While working on the stand-in, the first file can be run alone.

- **Alternative: one suite that skips what it cannot run.** Less to explain, but a green result would no longer say what was tested.

### 2. The stand-in for sbx

`test/stand-in-sbx.sh` is a shell script with its state in a folder, filled in the same way as the one for Archon. The filling-in moves to one shared helper. It imitates `version`, `create`, `exec`, `ls`, `stop` and `rm`, only with the options the factory's own code uses, and refuses every other call.

`exec` runs the command on the host in the given folder, so **it isolates nothing**. To test that the isolation check can pass and fail, the stand-in refuses a command that names an absolute path outside the folder, unless a test switches that off.

The shared tests are a function in `test/sbx-contract.ts` that takes the path of an sbx. `test/` calls it with the stand-in, `sandbox/` with the real one. It covers: a file made inside appears on the host, exit status, 125 for an unknown sandbox, the list, stopping and starting again with files kept, and removing.

- **Alternative: record real answers and play them back.** Closer to sbx, but the answers hold paths and ids of a machine, and this repo is public.

### 3. Sandbox checks in the smoke test

A check gets `needsSandbox: true`, and its context then holds a sandbox to run commands in. Before the first such check the smoke test finds out, in this order:

1. sbx was found;
2. its service is running, which it does not start;
3. someone is signed in, both read from `sbx diagnose`;
4. a plain sandbox can be made in an empty scratch folder.

When one of them is missing, all these checks are reported as not run, with the reason. From then on every failure is a failure of the check. Step 4 counts as "not run" because a plain sandbox involves nothing of the factory: if it cannot be made, the new version is no worse than the old one. A check of the factory's own way to make sandboxes (piece 7) has to count as failed instead.

The sandbox is named `wozka-check-<random>`, made with `--no-input` and `--skills off`, and removed by exactly that name, also when a check fails or runs out of time. When removing it fails, the report has a failed entry that names the sandbox and the command to remove it.

When making it takes longer than 120 seconds, only the client of sbx is stopped. With the image already there, sbx 0.56.0 made nothing after its client was killed (tried at 0.3, 1, 2 and 2.6 seconds). During the download of the image this was not tried, so the message names the sandbox and the command to remove it.

The installed version chooses the name and writes it to the journal before the test starts. When the update is killed, or the test does not end by itself, undoing the update removes that sandbox. When sbx is not ready by then, it is not started: a warning names the sandbox and the command, and the update goes on.

The first check, `sandbox isolation`: the host writes a random value in a file next to the sandbox's folder and in a file inside it. The program in the sandbox must be able to read the second, which shows that the check itself works, and must not be able to read the first. Both happen in one `exec` call that also prints the exit status of the attempt, so a call that never ran does not count as a failed escape.

### 4. What two versions agree on

| Addition | Read by |
|---|---|
| `wozka smoke-test --sbx <program>`, optional: the full path of the user's sbx | The new version |
| `wozka smoke-test --sandbox-name <name>`, optional: what to call the sandbox, `wozka-check-<hex digits>` | The new version |
| `sandbox` in `update.json`, optional: the name of the sandbox of a test that has not ended | Whichever version recovers |
| `"skipped": "<reason>"` on a check in the report, next to `"ok": true` | The installed version |

The installed version finds sbx, because only it knows the user's `PATH`. An installed version that knows nothing of `--sbx` does not pass it, and the checks are reported as not run. One that knows nothing of `skipped` reads the check as passed and shows no warning. No release exists yet, so this affects only builds made by hand.

`ok` stays `true` because an older factory stops at every check that is not `ok`.

- **Alternative: pass on the user's whole `PATH`.** Every program the smoke test starts would then depend on the developer's shell, which the fixed `PATH` is there to prevent.

### 5. Before publishing

`docs/releasing.md` already describes downloading the draft into a folder and installing from it. The new step runs `bun run test:sandbox` on that folder, from the commit of the tag. The result is not recorded anywhere.

## Risks / Trade-offs

- **[The developer's own sbx is used]** → It has their settings and sign-in. Whether a second one can run beside it was not looked into. Only sandboxes with the tests' own names are touched, and a test on the real sbx compares the list before and after.
- **[sbx is updated apart from the factory]** → The smoke test runs on an update of the factory, not of sbx. After an sbx update nothing is tested until then. The check at every sandbox start (red team finding 18, piece 7) has to cover that.
- **[An update takes longer]** → By the time it takes to make a sandbox, and the first time to download its image. No new run starts in the meantime. Group 1 measures it. If it is more than a minute without a download, stop and reconsider.
- **[The warning is shown on every update of a developer who does not keep sbx running]** → Accepted: it is true, and it is one line.
- **[Nothing enforces the step before publishing]** → Accepted with the decision. CI could enforce it only on a machine with someone signed in.
- **[One passing isolation check says little about the sandbox as a whole]** → It tests one file. The README and the docs must not claim more than that.
