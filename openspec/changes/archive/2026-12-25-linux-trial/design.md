# Design

## Context

See `proposal.md` for why and for the decisions. What is known so far, on 24 December 2026:

| Fact | Source |
|---|---|
| The pinned Archon has build targets for Linux on x64 and arm64, its providers included. Its own tests of the providers run on x64 only | `scripts/build-binaries.sh` and `release.yml` at the pinned commit. **Not tried** |
| The pinned Claude image exists for arm64 and amd64 | Its manifest in the registry |
| `pins.json` has checksums of Codex and mise for x64 | The file |
| dash, which is `/bin/sh` on Debian and Ubuntu, accepts `#!/bin/sh -p` with `unset` and `set -f`, as the git of a run begins (`src/run-git.ts`) | Tried on Debian 13. The rest of that program was **not tried** |
| `chmod` has `-P` since coreutils 9.5, and Ubuntu 24.04 has 9.4. `deleteFolder` (`src/worktree/worktrees.ts`) uses it and does not look at the exit code | Release notes of coreutils, Ubuntu's package list. **Not tried** |
| GNU `tar` has no `--uid`, and GNU `cp` no `-c`. `scripts/build-archon.ts` and `e2e/agent-factory.ts` use them | Tried on Debian 13 |
| The factory starts sbx with `PATH`, `HOME`, `SBX_NO_TELEMETRY`, and the values meant for a sandbox (`sbxPlace` in `src/sbx.ts`). `XDG_CONFIG_HOME` and the address of the session's D-Bus are not in it | The code |
| sbx keeps its secrets in the Secret Service of the desktop when there is one, and otherwise in a file under `$XDG_CONFIG_HOME/com.docker.sandboxes`, `~/.config` when that is not set | Docker's documentation. **Not tried** |
| sbx needs KVM on Linux. Arm's guide says that KVM does not work in a virtual machine. Lima has a switch for nested virtualization | The guides, and Lima's help. **Not tried** |
| GitHub calls nested virtualization on its runners possible, but experimental and not supported | GitHub's documentation |
| `secret-tool` documents one thing about its exit codes: 0 on success, another code on failure | Its manual in Ubuntu 24.04 |

## Goals / Non-Goals

**Goals:**

- An answer that somebody else can check: the command, what it said, and the versions.
- To find what would change the design of the port before any of it is built.

**Non-Goals:**

- Code that stays. The patch for the trial is the shortest way to an answer and not a draft of the port.
- Measuring speed. A sandbox in a virtual machine in a virtual machine says nothing about a real one.

## Decisions

### 1. A virtual machine of its own, with nothing of the Mac in it

Lima makes an Ubuntu 24.04 machine named `wozka-linux`, with nested virtualization on, no folder of the Mac mounted and no SSH agent passed on. Lima mounts the home folder unless told otherwise. That would put the developer's files next to the sandboxes under test, and tests of file owners on such a mount would say nothing about Linux.

The code gets in as a git bundle. A machine made for containers is not used, because its image is not a plain Ubuntu.

### 2. The order: what can stop the trial comes first

| Question | When the answer is no |
|---|---|
| Does sbx start a sandbox in the virtual machine? | Look at the runner's answer (decision 3). Questions 2 to 4 then need a Linux host with KVM. Stop and ask the maintainer whether to rent one or to allow a sandbox job in CI with secrets. Question 5 and the unit tests go on, because they need no sandbox |
| Does sbx find its sign-in with the environment that the factory gives it? | Try which variable is missing, one at a time, among `XDG_RUNTIME_DIR`, `DBUS_SESSION_BUS_ADDRESS` and `XDG_CONFIG_HOME`. The port then passes on that one by name, and not the whole environment |
| Can the factory commit and delete what a sandbox wrote? | Write down owner and mode from both sides. It becomes the first design question of the port |
| Do the escape tests hold? | A test that fails because of the test itself is noted for the port. One where something got out is a security finding: stop, and tell the maintainer before it is written into a public file |
| Can the three cases of a keyring be told apart? | Ask the Secret Service over D-Bus in another way, with `busctl` or `gdbus`. When that does not work either, the port cannot say "not there" with certainty, and its message has to say so |

### 3. The runner on GitHub answers only what needs no sign-in

A workflow on a branch of its own, `linux-trial`, starts on a push to that branch. It has `permissions: {}`, uses no secret, and runs on `ubuntu-24.04`. It is not merged. A workflow started by hand would have to be on `main` first.

It shows whether `/dev/kvm` is there and can be opened, whether sbx installs and its service starts, and which unit tests fail on x64. Whether a sandbox starts without a sign-in is **not known**. If sbx refuses without one, the answer for x64 is "KVM is there, sandboxes not tried", and no more is claimed.

### 4. A patch that stays out of the repo

`.scratch/linux-trial/trial.patch` changes what stops the sandbox suite from starting: the build target in `sandbox/factory.ts` and `scripts/build-factory.ts`. It grows only by what a test needs to get to its question. Each part of it goes on the list for the port. Most of the suite gets its secrets as an argument in the place of the keychain, so no credential store is needed.

`sandbox/release.test.ts` needs the files of a release for Linux, and is left to the port.

### 5. sbx in the version that the factory was tested with

sbx is installed in the version of `sbxTested` in `pins.json`, 0.56.0. When Docker's package source no longer has it, the version it has is used and named in each answer, because a difference could then come from the version and not from Linux.

### 6. The keyring is tried in every state it can be in

With `secret-tool` and `gnome-keyring`, for a made-up value: no D-Bus session, a session without a keyring, a locked keyring, an open one without the item, and an open one with it. For each: the exit code, both outputs, and whether the call waits for somebody to type. Each call has a time limit.

This is what the order of the credential store in the port depends on, which the maintainer has not confirmed in detail:

- **Store:** in the keyring when it can be reached, and then delete a copy in the file. Otherwise in the file, and say so.
- **Read:** the file first, then the keyring. The file can always be reached, so a copy that is there is newer than the one in the keyring.
- **Not found while the keyring cannot be reached:** say that, and not that the secret is missing.

## Risks / Trade-offs

- [The virtual machine holds a sign-in to Docker and to Claude] → The maintainer signs in themself. Nothing is mounted, and at the end they sign out and the machine is deleted. The same goes for the second machine (D1).
- [Logs name accounts, paths or the machine, and the repo is public] → Raw output stays in `.scratch/linux-trial/`. Only what answers a question goes into this file, with made-up names.
- [A test passes in the virtual machine and fails on a real one, or the other way round] → The answers name the kind of host. The port asks for the suite on a real machine before it claims more than Ubuntu in a virtual machine.
- [The keyring is started by hand, without a desktop] → Question 5 is answered for `gnome-keyring` only. KDE Wallet and a real desktop session stay "not tried".

## What the trial showed

Tried on 24 and 25 December 2026. **With a patch of three lines, the factory's sandboxes work on Linux, and the escape tests hold, but for a gap that was known before.** What has to change for a port is in the list below, and so is what was not tried.

**The machine.** Lima 2.3.0 with `vz` and nested virtualization on a Mac with Apple silicon: at first 8 processors, later 2 (D7). Ubuntu 24.04.5 on arm64, kernel 6.8.0-147, git 2.43.0, coreutils 9.4-3ubuntu6.3, dash 0.5.12-6ubuntu5, Bun 1.4.5, code at `c6d443d`. No folder of the Mac is mounted, and `ssh-add -l` finds no agent. `/dev/kvm` is there and belongs to the group `kvm`. The user could not open it until they were added to that group and the machine was started again.

**sbx.** 0.56.0, the pinned version, from Docker's package source for Ubuntu (`docker-sbx=0.56.0-1~ubuntu.24.04~noble`). That source also has 0.57.0. It took Docker's key and source for apt, the package, and the group `kvm`. The package brings a profile for AppArmor and wants `dbus-daemon`. No other setting was needed for the service: `sbx daemon start` runs, and `sbx diagnose` passes everything on virtualization and storage. What it still misses is the sign-in. The network policy was then set to "balanced", which needs no sign-in.

### 1. Does sbx start sandboxes?

| Host | Answer |
|---|---|
| Ubuntu 24.04 arm64 in a virtual machine | **Yes, but slowly.** After the sign-in a sandbox starts, runs programs and can be removed. With 4 or 8 processors the Docker daemon inside it does not start in time; with 2 it does. Without a sign-in even `sbx ls` ends with "not signed in to Docker" |
| GitHub's runner, Ubuntu 24.04 x64 | **Yes, and fast.** `/dev/kvm` exists and opens once the user is in the group `kvm`. sbx 0.56.0 installs from the same package source and its service starts. Signed in with a read-only access token (`sbx login --username … --password-stdin`), one sandbox started, ran programs and was removed |

**The speed in the virtual machine.** A sandbox is a virtual machine too, so here one runs inside another. Each figure is one measurement, in a new sandbox of the kind `shell` with nothing else running:

| Processors of the sandbox | `sbx create` | Docker inside | First use of 64 MB of memory |
|---|---|---|---|
| 8 | 51 s | "docker daemon failed to start inside the sandbox" | 2.6 s |
| 4 | 42 s | the same error | 1.8 s |
| 2 | 26 s | starts | 3.7 s |

In the Linux machine itself that use of memory takes 0.02 s, while plain calculation in a sandbox takes only about 1.5 times as long. So the cost seems to be in the memory of a machine inside a machine. That is a guess from these figures: the cause is not proved. Larger memory blocks (`transparent_hugepage`) did not help. sbx gives a sandbox all processors of its host and has no setting for another default, only `--cpus`. **This says nothing on the speed of a Linux computer that is not itself a virtual machine**, which was not tried.

**The speed on GitHub's runner.** One measurement each, with the 4 processors and 16 GB that the runner has, and the general rules "deny-all":

| Step | Time |
|---|---|
| `sbx create`, with the download of the image (233 MB) | 15.5 s |
| A command in it | 0.1 s |
| `docker info` in it: Docker runs | 0.3 s |
| First use of 64 MB of memory | 0.12 s |
| `sbx rm` | 0.2 s |

The whole job took 40 seconds. So the slowness above comes from the machine on the Mac, not from Linux or from sbx on Linux. The whole sandbox suite ran there later: question 4.

### 2. Does sbx find its sign-in?

**Yes, without a keyring.** On arm64, with the real sign-in to Docker and Claude and no keyring, `sbx ls` and `sbx diagnose` with only the factory's environment said "authenticated". That held with the service started from the session, and also with the service stopped before: then the call itself starts it. "The factory's environment" is `PATH`, `HOME` and `SBX_NO_TELEMETRY` only, as `sbxPlace` gives it. No other variable was needed.

**With a keyring, the real sign-in is not tried.** What was tried there is a made-up service secret (`sbx secret set openai --token …`), which sbx stores without a sign-in. No service of sbx was running:

| State | Stored from the session, read with the factory's environment | Stored with the factory's environment, read from the session |
|---|---|---|
| No keyring | Found. sbx says "no keychain detected; this secret will be stored on disk" | Found |
| Open keyring | Found. No file is written | Found |
| Locked keyring | Exit code 1 at once, in the session too: "the OS keychain is locked; unlock your keyring and retry". Nothing goes to the file | The same error |

- **No variable was missing.** `strace` shows that sbx connects to `/run/user/<uid>/bus` by itself, without `XDG_RUNTIME_DIR` or `DBUS_SESSION_BUS_ADDRESS`. That is where systemd has the session's bus. A session with its bus elsewhere was not tried.
- **`XDG_CONFIG_HOME` and `XDG_STATE_HOME` do matter when the user has set them.** sbx puts its secrets under the first and the socket of its service under the second. The factory passes neither on, so it would look in `~/.config` and `~/.local/state` and find no sign-in and no service. Seen from the paths that sbx used, with each variable set.
- The file with the secret has mode 664 under Ubuntu's umask, but the folders above it, from `com.docker.sandboxes` on, have 700.

### 3. Who owns the files that an agent writes?

**The user who runs the factory, also when root in the sandbox wrote them.** Tried on GitHub's x64 runner in a sandbox of the factory, where the user has the number 1001 on the host and `agent` has 1000 in the sandbox:

| Written by | Seen in the sandbox | Seen on the host |
|---|---|---|
| `agent` (1000) | `agent:agent` | The user of the factory (1001) |
| root, with `sudo` | `agent:agent` | The user of the factory (1001) |

The modes are the same from both sides: 644 for a file, 755 for a program and a folder, 600 for a private file, 555 for a folder closed for writing. The `umask` in the sandbox is 022.

The factory then committed all of it, with the program as `100755` and the links as links. At the end it deleted the worktree, the closed folders included, and nothing was left. A link in a closed folder led to a folder outside the worktree, and that folder and its file stayed. **This was with `trial.patch`**, which leaves out `chmod -P` (D3). Without it the deletion fails, as the unit tests show.

### 4. Do the escape tests hold?

**Yes, but for one gap that was known before and is not a matter of Linux:** a method that sbx has no name for, under the general rules "balanced" (below). Each file ran in a job of its own or with other small ones, on GitHub's x64 runner with `trial.patch`, the factory's own time limits, the general rules "deny-all" and a made-up key for Claude (D10):

| File | Passed | Failed | Skipped | Time |
|---|---|---|---|---|
| `sbx.test.ts` | 24 | 0 | 0 | 102 s |
| `ticket.test.ts` | 14 | 2 | 0 | 466 s |
| `tools.test.ts` | 4 | 0 | 0 | 428 s |
| `superproject.test.ts` | 13 | 0 | 0 | 246 s |
| `codex.test.ts` | 13 | 0 | 1, needs a model | 58 s |
| `shell.test.ts` | 2 | 0 | 0 | 106 s |
| `instructions.test.ts` | 4 | 0 | 1, needs a model | 88 s |
| `agent-step.test.ts` | 2 | 0 | 1, needs a model | 48 s |
| `jira.test.ts` | 1 | 0 | 0 | 26 s |
| `spec.test.ts` | 0 | 1 | 0 | 2 s |
| **All** | **77** | **3** | **3** | |

The three failures:

- **Two in `ticket.test.ts` need the real sign-in to Claude**, and there the key was made up, so Claude answered 401 where they expect 200: "a request to Claude with somebody else's key arrives with the developer's credential" and "a triage cannot write to its copy, also not with root, and reaches no registry". Both passed on arm64, where the sign-in was real.
- **`spec.test.ts` writes `config.yaml` with the user's umask**, which lets the group write, and the factory refuses the file. That is the cause that the unit tests on arm64 showed. What the test does after that was not reached.

On arm64, in the machine on the Mac, `sbx.test.ts` passed too (24 of 24). `ticket.test.ts` passed 10 and failed 7 there in 77 minutes, because that machine is slow (D8), and for the reason below. **Each test of `ticket.test.ts` passed on at least one of the two.** The other files were not run on arm64.

**A method that sbx has no name for reaches a registry when the machine's general rules are "balanced".** This is the known gap in `requirements.md` (section 10) and `docs/sandboxes.md`, accepted on 17 December 2026. The machine on arm64 has "balanced", so "only the sites on the list, and only what the list allows there" got 404 for `PROPFIND` where it expects 403. On x64, with "deny-all", it passed. Tried again with sbx 0.56.0 on arm64, from a plain sandbox with rules of the factory's kind for `registry.npmjs.org`:

| Request | General rules "balanced" | General rules "deny-all" |
|---|---|---|
| `GET` | 200 | 200 |
| `POST` | 403, blocked by sbx | 403, blocked by sbx |
| `PROPFIND` | 404, the answer of the registry | 403, blocked by sbx |
| `PURGE` | 400, an answer from outside | 403, blocked by sbx |

It is not a matter of Linux: the general rules decide, on the same machine. macOS with "balanced" was not tried.

### 5. Can the three cases of a keyring be told apart?

**Not with `secret-tool` alone, but with `busctl`.** Tried in a machine of its own (D1) with libsecret-tools 0.21.4, gnome-keyring 46.1, glib 2.80.0 and systemd 255.4, without a desktop. Each call had a limit of 10 seconds:

- `secret-tool lookup|clear service wozka-trial account example`, and `store --label=…` with the value on standard input
- `busctl --user call org.freedesktop.secrets /org/freedesktop/secrets org.freedesktop.Secret.Service SearchItems 'a{ss}' 2 service wozka-trial account example`

| State | `lookup` | `store` | `clear` | `SearchItems` |
|---|---|---|---|---|
| No D-Bus session | 1, "Cannot autolaunch D-Bus without X11 $DISPLAY" | the same | the same | fails |
| Session, no keyring | 1, "The name org.freedesktop.secrets was not provided by any .service files" | the same | the same | fails |
| gnome-keyring there, no keyring made yet | 1, no output | 1, "Object does not exist at path …" | 1, no output | none |
| Locked, without a display | **1, no output** | 1, "Cannot create an item in a locked collection" | 1, no output | one, locked |
| Locked, with a display | **waits**, and opens a window for the password | **waits** | 1, no output | one, locked |
| Open, not there | **1, no output** | 0 | 1, no output | none |
| Open, there | 0, the value | 0 | 0 | one, not locked |

A `lookup` that says nothing is therefore "not there", "locked" or "no keyring made yet". `SearchItems` tells them apart without reading an error text, and did not ask for a password. `ReadAlias default` and the property `Locked` say before a store whether it can work. When the keyring's program hangs, both programs wait, so each call needs a time limit.

**The order of decision 6 works, asked with `busctl` first**, in a script that went through store, read, no session, locked and open again. It has one gap: when the copy in the file cannot be deleted after a store in the keyring, the next read gives the old value. The port has to treat that as a store that failed. And it leaves one case open: in the script, a store on a **locked** keyring went to the file. The maintainer allowed a file when there is no keyring to reach, and did not say whether locked counts as that. sbx refuses then, and writes no file. **Decided** on 25 December 2026: the factory refuses too.

What else the port has to know:

- `secret-tool` and `busctl --user` both need `XDG_RUNTIME_DIR` or `DBUS_SESSION_BUS_ADDRESS`. With the factory's environment both fail even with an open keyring, which would look like "no keyring" and send every credential to the file.
- `store` cuts a value at 8191 bytes and still ends with exit code 0. So read the value back, as `writeKeychain` does now.
- The value is not in the arguments. `search` prints it, so it is no safe way to look.
- `secret-tool` and `gnome-keyring` are not on Ubuntu's cloud image. `busctl` is.

### The unit tests on Ubuntu arm64

`bun run test:ci`, in two halves at the same time: 4089 tests, 3779 passed, 3 skipped, **307 failed**. Each cause was then taken away in the machine and the failing files run again.

| Failed | Cause | In |
|---|---|---|
| 257 | `sed -i ''` in `test/stand-in-archon.sh`. GNU takes the `''` for the program | Test |
| 26 | `spec-cli.test.ts` writes `config.yaml` with the user's umask. Ubuntu's is 002, so the group may write, and `assertOwnFile` refuses the file | Test, and a question for `src/` |
| 5 | `install.sh` refuses Linux, in the preparation of five files | `install.sh` |
| 4 | `chmod` 9.4 knows no `-P`, so `deleteFolder` fails. Two of the four are the tests' own cleaning up after that | `src/` |
| 3 | There is no `/usr/bin/security` | `src/` |
| 3 | The disk tells upper and lower case apart, so nothing has to be refused | Test |
| 2 | They expect the order in which a Mac lists a folder (`stand-in-sbx.ts`, `ticket-close.test.ts`) | Test |
| 2 | `tsc` is started with Node, which was not installed | Test |
| 1 | `script` of util-linux wants the command after `-c` | Test |
| 1 | `lsof` is in `/usr/bin`, not in `/usr/sbin` | Test |
| 1 | A path of 1200 characters is not too long: Linux takes 4096. With a longer one the test passes | Test |
| 1 | `ticket-close-story.test.ts` commits without a name, and git made none up from the machine's name | Test |
| 1 | Took 1.08 seconds instead of 1 while two halves ran. Passed when run again | Load |

With the installer let through, the five files ran for the first time and failed for one more reason: **on Ubuntu sbx and git-lfs are in `/usr/bin`, which is on the factory's `SYSTEM_PATH`.** So tests for a machine without sbx, or with a stand-in, find the real one. With sbx out of the way, one of their tests still fails, for the same reason with git-lfs. One part of it is in `src/`: `installedManifest` (`src/commands.ts`) and the update (`src/transition.ts`) start the factory's `version --json` with `HOME` set to the factory's `tmp`. That starts sbx now, which leaves `.cache` and `.config` there.

Two things looked at by hand:

- **`deleteFolder` on a folder nobody may write to** throws `EACCES`, and the folder stays. Without `-P` it works. **But leaving `-P` out is not the fix**: `chmod -R` of Ubuntu then follows a link that is its argument, and changed the rights of the folder behind it. The one of macOS does not. An agent can put such a link into a folder that cannot be written to.
- **The git of a run under dash**: twenty calls, the refused ones and strange values of `IFS`, `CDPATH` and `ENV` included, gave the same exit codes and answers as on macOS. All tests of `engine-git.test.ts` passed too.

### The unit tests on GitHub's runner, x64

The same command in two halves, on Ubuntu 24.04 with `umask` 022: 4089 tests, 3807 passed, 3 skipped, **279 failed**. `typecheck` passed. Run again with the stand-in's `sed` as GNU takes it: 4065 passed, 3 skipped, **21 failed**. Each of the 21 has a cause that arm64 showed too:

| Failed | Cause |
|---|---|
| 5 | `install.sh` refuses Linux, in the preparation of five files. The tests behind it did not run |
| 4 | `chmod -P`; two of them are the tests' own cleaning up |
| 3 | There is no `/usr/bin/security` |
| 3 | The disk tells upper and lower case apart |
| 1 each | `script`, `lsof`, the order of a folder, a path that is not too long, no name for git |
| 1 | A test that may take 1 second took 2.4 on this runner |

Two causes of arm64 are missing here. With `umask` 022 `config.yaml` is not writable for the group, and Node is installed. **Nothing failed only on x64.**

### The list for the port

| What | Where | From |
|---|---|---|
| Delete folders that cannot be written to without `chmod -P`, and never follow a link: walk the folder in our own code. With an escape test for a link in a closed folder | `deleteFolder`, `src/worktree/worktrees.ts` | Unit tests |
| A credential store. Ask with `busctl` first, and never call `secret-tool` on a locked keyring from the background. Pass `XDG_RUNTIME_DIR` or `DBUS_SESSION_BUS_ADDRESS` to both, also through Archon: its environment is made from nothing, and the steps of a run read credentials too. Read back what was stored. A copy that cannot be deleted is an error | `src/keychain.ts`, `Archon.environment()` in `src/archon.ts`, and the texts that name `security` | Question 5 |
| **Decided** by the maintainer, 25 December 2026: a store on a locked keyring is refused, and the message says how to unlock it, as sbx does | The credential store | Question 5 |
| Pass `XDG_CONFIG_HOME` and `XDG_STATE_HOME` to sbx by name when they are set. Through Archon too, or `wozka watch` finds the sign-in and the steps of a run do not | `sbxPlace` and `checkSbx`, `src/sbx.ts`; `Archon.environment()`, `src/archon.ts` | Question 2, and the code |
| Do not start sbx when the factory asks a program of its own for its version | `src/cli/version.ts`, `src/commands.ts`, `src/transition.ts` | Unit tests |
| **Decided** by the maintainer, 25 December 2026: `config.yaml` written by hand on Ubuntu has mode 664 and stays refused, with the command that fixes it. So the tests have to write it as 644 | `assertOwnFile`, `src/config/machine.ts` | Unit tests |
| Linux in the installer, the names of the release's files and the build targets | `install.sh`, `src/release.ts`, `scripts/build-factory.ts`, `scripts/build-archon.ts`, `sandbox/factory.ts` | Unit tests, `trial.patch` |
| `tar --uid` and `cp -c`, which GNU does not have | `scripts/build-archon.ts`, `e2e/agent-factory.ts` | Known before the trial |
| Say in the docs that the user has to be in the group `kvm` | `README.md`, `docs/testing.md` | Question 1 |
| `sed -i`, `script`, `lsof`, Node for `tsc`, the order of folders, the length of a path, upper and lower case, a name for git | `test/stand-in-archon.sh`, `stand-in-sbx.ts`, and the test files in the table above | Unit tests |
| A blocked request that gets no answer within 5 seconds is reported as "A program in a sandbox could reach …". It is safe, because the sandbox does not start, but it is not true. Say that it was not tested, and try again | `tryAll`, `src/expect-blocked.ts`. Not a matter of Linux: it needs a slow machine | Question 4 |
| `PROPFIND` expects 403, which is not true where the machine's own rules allow the registry, as "balanced" does. Let the test say which rules it needs, or expect the known gap there | `sandbox/ticket.test.ts`. Not a matter of Linux | Question 4 |
| **Decided** by the maintainer, 25 December 2026: the sandbox suite runs in CI on `main`, on GitHub's Linux runner, with a read-only token for Docker. The longest file took 8 minutes there. Code of the repo and its packages can read that token. A pull request from a branch of this repo runs it too, and each of those runs waits for the maintainer's approval. That the maintainer opened it is not enough, because the factory opens its pull requests under their account. So it takes two environments: one for `main`, and one with a required reviewer for `refs/pull/*/merge`. **To decide:** what the public log of the escape tests shows. What stays on a developer's machine: tests with a model, the two that need the real sign-in to Claude, and all that is about macOS | A workflow, `docs/testing.md` | Question 4 |
| `spec.test.ts` writes `config.yaml` that its group may write. Follows from the decision on `config.yaml` above | `sandbox/spec.test.ts` | Question 4 |
| Give the tests of install and update a `PATH` of their own, without the machine's sbx and git-lfs | `test/releases.ts` | Unit tests |

**Not tried:** the real sign-in of sbx with a keyring, `spec.test.ts` past its first step, the sandbox suite on arm64 but for `sbx.test.ts` and `ticket.test.ts`, the suite `e2e/` and the build of Archon on Linux, `release.test.ts`, tests with a model, a real machine instead of a virtual one, a desktop session, KDE Wallet, Ubuntu after 24.04 and other distributions.

## Decisions during implementation

**D1. The keyring is tried in a second machine.** The design named one machine, `wozka-linux`. Installing `gnome-keyring` makes the Secret Service start by itself in every session, which would have spoiled the sign-in "without a keyring" that tasks 1.3 and 3.2 ask for. So everything with a keyring ran in `wozka-linux-keyring`, and `wozka-linux` never had one. The first machine of that name was deleted. A clone of `wozka-linux` took its place and is stopped, for the second sign-in. Rejected: one machine with the package installed and removed again, because what it leaves behind could change an answer. Source: tasks 1.3 and 3.2. Always. To undo: delete `wozka-linux-keyring`, and the second sign-in then has no machine.

**D2. A second patch for the unit tests.** Decision 4 allows one patch, for the sandbox suite. One BSD option hid what 257 tests would say, and the installer hid five whole files. So `.scratch/linux-trial/unit.patch` takes away causes in the tests, and was used only to confirm them. The numbers in the table are those of the code as it is. Rejected: only the first run, because it would have missed that sbx is on `SYSTEM_PATH`; and one patch for both, because the sandbox suite needs none of it. Source: task 3.1, which asks for the cause of every failure. Always. To undo: delete the file. The answers stay.

**D3. `trial.patch` leaves `-P` out of the `chmod` call.** Task 4.2 asks whether the factory can delete what a sandbox wrote, and with `-P` the answer is known to be no for closed folders. Without it, the trial gets to its question. It is not the fix for the port, because of the link described above, and the trial machine holds nothing that such a link could harm. Rejected: a walk in our own code, because that is the port's work. Source: decision 4, "only by what a test needs to get to its question". Always. To undo: take that part out of the patch, and closed folders stay in 4.2.

**D4. The workflow is in a worktree on the branch, without a commit.** Task 2.1 wants the workflow on the local branch `linux-trial`, and an unattended run may not commit. It is in `.scratch/linux-trial/branch`, so `main` is as it was. It also runs the unit tests a second time with the `sed` of the stand-in fixed, or most of what x64 could show would stay hidden. Rejected: a commit without being asked, and a branch checked out in the main folder. Source: task 2.1 and the finding above. Always. To undo: `git worktree remove --force .scratch/linux-trial/branch` and `git branch -D linux-trial`.

**D5. Question 2 is tried with a made-up secret first.** The sign-in needs the maintainer, but sbx stores a service secret without one. That showed which places and which bus it uses. It does not show that the sign-in to Docker itself is kept in the same way, so question 2 stays open until 3.2 is done. The secrets were removed. Rejected: waiting, because it would have left the use of the XDG variables unknown. Source: task 3.2. Always. To undo: nothing to change.

**D6. The clean-up names everything that the trial made.** Task 6.2 named only `wozka-linux`. Since D1 and D4 there are also a second machine, which may get a sign-in, a worktree and a local branch. The task now names them all, so that no machine with a sign-in is left behind. Rejected: leaving the task as it was and remembering the rest. Source: the risk about sign-ins above, and a code review. Always. To undo: put the old text of 6.2 back.

**D7. The machine got 2 processors instead of 8.** The design does not say how many the machine has, and it was made with 8. sbx gives each sandbox all processors of its host, and with 8 or 4 the Docker daemon inside a sandbox did not start in time, so tests would have failed for a reason that has nothing to do with Linux. With 2 it starts. Rejected: `--cpus` in the factory's call, because the trial would then not run the factory as it is; and longer time limits in the tests, because the daemon's limit is one of sbx itself. The source is the measurement in question 1. **Always** in a virtual machine inside a Mac; not known for other hosts. To undo: "revert D7", which gives the machine 8 processors again.

**D8. Longer waits in the machine for the sandbox suite.** `ticket.test.ts` first ran with the factory's own time limits: 10 passed and 7 failed. Four of the failures said "A program in a sandbox could reach" a site, although sbx refused all 167 attempts at the two sites, and in its log a dropped connection goes with each of the four. The factory gives a request 5 seconds, and in this machine the refusal sometimes took longer. So the machine's copy of the code got 30 seconds there, 60 for the requests of the tests, and four times the time limit of each test. The tests still ask for sbx's refusal itself, so a longer wait hides nothing. Rejected: to count these failures as slowness without trying, because that would be a guess about escape tests. The source is design decision 4, which allows a patch that stays out of the repo. **Always** in this machine, **Rare** on a fast one. Only one more run used it, and it was stopped before its end: GitHub's runner is fast enough for the factory's own limits, so question 4 counts the runs without longer waits. To undo: nothing to change.

**D9. The second run on GitHub signs in to Docker.** Design decision 3 says that the workflow uses no secret. Without a sign-in sbx starts no sandbox, so x64 stayed open. The maintainer agreed to a read-only access token in an environment of the repo that only the branch `linux-trial` can use, and each run waits for their approval. That run used no code of the repo and no action, and one step got the token. Rejected: a token as a secret of the whole repo, because every branch could use it; and no try, because the machine on the Mac is too slow for the suite. The source is the maintainer's answer of 24 December 2026. **Always**: sbx has no use without a sign-in. To undo: "revert D9", which deletes the token and the environment and leaves x64 at "not signed in to Docker".

**D10. The sandbox suite ran on GitHub's runner, with an encrypted log and a made-up key for Claude.** The design has the suite run in the machine on the Mac, and that would have taken hours. A sandbox on the runner turned out to be 5 to 50 times as fast, so tasks 4.2 and 4.3 were done there, in seven jobs at the same time. The log of a public repo is public and these are escape tests, so it showed only how many tests passed, and the rest was encrypted for the maintainer. No sign-in to Claude went to GitHub: sbx got a made-up key, and two tests fail because of that. `trial.patch` and the script for 4.2 are on the branch `linux-trial` for this, under `.github/linux-trial/`, although decision 4 says that the patch is not committed. The branch is never merged and is deleted at the end. Rejected: the suite on the Mac, because of the hours; and an open log, because a way out of a sandbox would have been public before the maintainer knew. The source is the maintainer's answers of 24 and 25 December 2026. **Always**. To undo: nothing to change, the answers stay.
