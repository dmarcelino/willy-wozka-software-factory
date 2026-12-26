# Design

## Context

See `proposal.md` for why and for the decisions, and the specs for what. What was tried is in `openspec/changes/archive/2026-12-25-linux-trial/design.md`, called "the trial" here. What this design builds on:

| Part | What it does today |
|---|---|
| `src/keychain.ts` | The only file that starts `security`. `readKeychain` and `writeKeychain` take a service and an account. Four services: `wozka` (secrets for sandboxes), `wozka-github`, `wozka-jira`, `wozka-github-app` |
| `src/github/token.ts`, `src/jira/token.ts`, `src/github/app-key.ts` | Each makes a function that reads one credential, with the path of `security` as its only parameter, and holds the texts that name `security` |
| `src/archon.ts`, `environment()` | Builds Archon's environment from nothing. The host steps of a run get it, and read credentials and start sbx with it |
| `src/sbx.ts` | Starts sbx with `PATH`, `HOME` and `SBX_NO_TELEMETRY` |
| `src/release.ts`, `src/manifest.ts` | One name for the factory's program and one for the package. The program holds the SHA-256 of its one package |
| `.github/workflows/release.yml` | One job on `macos-15` builds and tests, and one makes the draft |

What the trial showed and this design relies on:

| Fact | Tried on |
|---|---|
| `secret-tool lookup` ends with 1 and no output for "not there", for "locked" and for "no keyring made yet". `busctl` tells them apart and asks for no password | Ubuntu 24.04 without a desktop, gnome-keyring 46.1 |
| With a display, `secret-tool` waits on a locked keyring and opens a window | The same |
| `secret-tool store` cuts a value at 8191 bytes and ends with 0 | The same |
| Without `XDG_RUNTIME_DIR` or `DBUS_SESSION_BUS_ADDRESS` both programs fail also with an open keyring | The same |
| `chmod` 9.4 has no `-P`, and `chmod -R` follows a link that is its argument | Ubuntu 24.04 |
| sbx and git-lfs are in `/usr/bin` on Ubuntu, which is on `SYSTEM_PATH` | Ubuntu 24.04 |
| The sandbox suite on x64: 77 passed, 3 failed for known causes, 3 skipped because they need a model. The longest file took 8 minutes | GitHub's runner `ubuntu-24.04` |

`sbx` itself lists "a 64-bit Arm processor" for Linux, and needs KVM (docs.docker.com/ai/sandboxes/install, read on 25 December 2026). In the trial sandboxes started on arm64, `sbx.test.ts` passed 24 of 24, and `ticket.test.ts` passed 10 and failed 7 in a slow virtual machine. No failure of the unit tests there came from the processor.

Not tried, and first met in this change: whether GitHub's runner `ubuntu-24.04-arm` has KVM (GitHub's docs do not say, and a comment in its forum of January 2025 says no), the build of Archon on Linux, `e2e/`, `sandbox/release.test.ts`, and `sandbox/spec.test.ts` past its first step.

## Goals / Non-Goals

**Goals:**

- One place knows which platform this is, and one place decides where a credential is.
- Nothing changes on macOS but the texts, the command and the answer of `expectBlocked`.
- Everything about Linux is shown on a runner of GitHub. The maintainer's machine runs no virtual machine for it.

**Non-Goals:**

- Hiding credentials from other programs of the developer. The private file is no weaker there than an open keyring.
- Making GitHub's settings by a script. The maintainer makes them, by the steps in `docs/testing.md`.

## Decisions

### 1. The platforms are a list

`src/platform.ts` has the only list: `darwin-arm64`, `linux-x64` and `linux-arm64`, each with Bun's build target. `platformOf(process.platform, process.arch)` gives one of them or throws with the supported ones. The names of files follow from it: `wozka-<platform>` and `archon-package-<platform>.tar.gz`. `src/release.ts`, the scripts and the tests take names from there. `install.sh` cannot, so a test compares its names with the list. `uname -m` calls the last one `aarch64`.

The build for x64 uses `bun-linux-x64`, which needs a processor with AVX2. Not chosen: `bun-linux-x64-baseline`, because what was tried in the trial is the usual one.

### 2. A store with three places behind it

`src/credentials/` takes the place of `src/keychain.ts`:

```ts
interface CredentialStore {
  read(service: string, account: string, what: string): Promise<string | undefined>;
  /** Returns where it is now, for the message. */
  store(service: string, account: string, value: string, what: string): Promise<Place>;
  remove(service: string, account: string, what: string): Promise<void>;
}
```

| File | What it is |
|---|---|
| `store.ts` | `credentialStore(layout, env)`: the keychain on macOS, and on Linux the order below |
| `mac.ts` | What `src/keychain.ts` is today, unchanged but for `remove` |
| `keyring.ts` | `busctl` and `secret-tool` |
| `file.ts` | The private files |

The makers of functions for a token, a key or a secret take a store in the place of a program. A boundary test like `test/engine-boundary.test.ts` finds any other place that starts `security`, `secret-tool` or `busctl`, or names the folder of the files.

**The order on Linux:**

| Call | What happens |
|---|---|
| Read | The file, if there is one. Else the keyring, asked with `busctl` first |
| Store | Ask for the state of the keyring. Open: store there, read back, delete the file. None: write the file, read back. Anything else: an error, and nothing is stored |
| Remove | Delete the file. Then the keyring, unless there is none. Locked: an error that says it may still be there |

The file comes first at a read because a locked keyring must not stop a credential that is in a file. Both can only hold a value when deleting the file failed, and then the command said that it failed.

### 3. The state of the keyring

`keyring.ts` finds one of four states before it calls `secret-tool`, with 10 seconds for each call:

| State | How it is seen | Store | Read |
|---|---|---|---|
| None | No bus in the environment and no socket at `/run/user/<uid>/bus`; or the bus answers that nobody provides `org.freedesktop.secrets`; or there is no keyring but the one that lasts for a session | File | "Not stored", with a note that no keyring could be reached |
| Locked | The default keyring, or the item that was found, has `Locked` | Refused | Refused |
| Open | The rest | Keyring | Keyring |
| Not known | No answer in time, an answer in another form, no default among several, or `busctl` is missing | Refused | Refused |

How to unlock is said in one text: sign in to the desktop, or open "Passwords and Keys" and unlock the keyring. Over SSH the keyring usually stays locked, and the text says so.

The answers of `busctl` are read with `--json=short`, not from its text for people. The error for "nobody provides this name" has a name of its own in D-Bus, `org.freedesktop.DBus.Error.ServiceUnknown`. When `busctl` does not show that name, a second question to the bus itself (`NameHasOwner` and `ListActivatableNames`) answers it. Task 2.2 finds out which of the two it is.

A value goes to `secret-tool store` on standard input and comes back on standard output. `search` is never used, because it prints values. An item has the attributes `service` and `account`, and a label that names it. A value over 8,000 bytes is refused before the call.

Between the question and the call the keyring can be locked, and with a display `secret-tool` then opens a window. The time limit ends it. That is **rare** and accepted.

Not chosen: speaking D-Bus in our own code, because that is a protocol with encryption of its own for what two programs of the system do. And `secret-tool` alone, because it cannot tell three of the states apart.

### 4. The private files

`<factory folder>/credentials/<service>/<account>`, with the account in the form of `encodeURIComponent`, so that `/` becomes `%2F`. A name that is `.` or `..`, or longer than 200 characters in that form, is refused. The folders have mode 700 and the files 600, set by `chmod` after making them, so that the umask does not matter.

- **Read:** open with `O_NOFOLLOW`, then look at the opened file: a plain file, of this user, with no right for others. The two folders are looked at with `lstat` in the same way. At most 64 KB.
- **Write:** a new file with a made-up name next to it, `fsync`, then `rename`.
- **Refused** when a check does not hold, with `chmod 600 <file>` or `chmod 700 <folder>` as the command. The factory does not repair it by itself, because the developer should know that others could read the value.

A file for each credential, because two commands at the same time then cannot lose each other's change without a lock.

The factory's folder is never mounted into a sandbox as a whole. The parts that are, are worktrees and the folders of a triage. An escape test in `sandbox/ticket.test.ts` holds that.

### 5. `wozka credential`

`src/cli/credential.ts`, with the actions `set` and `remove` and the kinds `github-token`, `jira-token` and `secret`. The names of kinds and the rules for a name come from the files that read them.

- **On Linux** it asks for the value with `ask.ts`, extended by a question that shows nothing. What a step checks about the form of the value is checked before it is stored.
- **On macOS** it starts `/usr/bin/security add-generic-password -U -s … -a … -w` in the terminal. That program asks. Afterwards the factory reads the value as a step does, and says when a step would refuse it. It is stored then, as today.
- An argument too many is not shown, unlike in `command.ts`, so this command reads its arguments itself, as `wozka config` does.

`tokenCommand`, `replaceCommand` and `addCommand` all become this command. The MCP server gets no tool for it.

### 6. What Archon and sbx get on Linux

| Variable | Archon | sbx | `busctl`, `secret-tool` |
|---|---|---|---|
| `XDG_RUNTIME_DIR`, `DBUS_SESSION_BUS_ADDRESS` | Yes | Yes | Yes |
| `XDG_CONFIG_HOME`, `XDG_STATE_HOME` | Yes | Yes | No |

One function, `sessionOf(env)` in `src/platform.ts`, picks them and gives nothing on macOS. A folder has to be an absolute path, and the address of the bus has to begin with `unix:`. `Archon.environment()`, `sbxPlace`, `checkSbx` and the smoke test in `src/transition.ts` use it. `checkSettings` then also refuses an `.env` in Archon's data that sets one of these names, as for every name the factory sets.

With `DBUS_SESSION_BUS_ADDRESS` a shell step of a workflow can ask the keyring. It can do that without the variable too, because the socket is at a known place and the step runs with the developer's rights.

### 7. A program of the factory is asked for its version without a `PATH`

`installedManifest` and the update start `wozka version --json` only for its manifest. On Ubuntu that finds sbx on `SYSTEM_PATH`, and starts its service with a `HOME` in the factory's `tmp`. They now give an empty `PATH`, so `findSbx` finds nothing. The smoke check "versions" does the same. Not chosen: an option of `version` for this, because an empty `PATH` needs nothing of the program that is asked.

The tests of install and update get a `PATH` with a folder of their own, in which links lead to the programs of the system, without sbx and git-lfs (`test/releases.ts`).

### 8. Deleting closed folders

When `rmSync` fails, `deleteFolder` walks the folder in its own code: `lstat` for each entry, and only for a real folder `chmod` with the rights of its owner added, then its entries. A link is never followed or changed. Then `rmSync` again. This takes the place of `chmod -R -P` on both platforms, so there is one way to test.

Between `lstat` and `chmod` another program could put a link in the place of the folder. Nothing runs in the sandbox while the host works (spec `ticket-sandbox`), so no agent can. Not chosen: opening the folder and changing it by its handle, because a folder without any right cannot be opened.

### 9. An attempt without an answer

In `tryAll`, code `000` through the proxy means that curl got no answer in 5 seconds. It then counts as not made: tried again, up to three times as now, and at the end "this was not tested". An attempt that the log shows as allowed is still a way out, whatever curl saw. Every other code but 403 is one too. The step fails in all of these cases, so this changes a message and gives slow machines another try.

### 10. The release on three platforms

`release.yml`:

| Job | Runner | What it does |
|---|---|---|
| `build`, three times | `macos-15`, `ubuntu-24.04`, `ubuntu-24.04-arm` | Type check, unit tests, build of Archon, end-to-end tests, then the program and the package of this platform |
| `keyring`, twice | `ubuntu-24.04`, `ubuntu-24.04-arm` | The tests of decision 3 against the real programs, in `dbus-run-session`, with a keyring made for it |
| `assemble` | `macos-15` | For a tag, puts the three pairs, the installer, `version.txt` and `checksums.txt` into one folder. For a pull request it does the same and keeps nothing |
| `sandbox` | `ubuntu-24.04`, and `ubuntu-24.04-arm` if it has KVM | For a tag, in the environment `sandbox-approval`: installs that folder on a real sbx with `sandbox/release.test.ts` |
| `draft` | `ubuntu-24.04` | As today, after all others |

`buildRelease` splits into `buildPlatform` and `completeRelease`. `assemble` compiles nothing, so what was built on a platform is what is published for it. The program for macOS has to be compiled on a Mac anyway, for its ad hoc signature.

GNU's names for what BSD's `tar` and `cp` call otherwise: `scripts/build-archon.ts` takes `--owner=0 --group=0 --numeric-owner` on Linux, and `e2e/agent-factory.ts` takes `cp --reflink=auto`.

### 11. The sandbox suite in CI

`.github/workflows/sandbox.yml` starts for a push to `main` and for a pull request whose head is in this repo. A matrix gives each long file of the suite a job of its own and the short ones one together, as in the trial. The files are listed by a script that fails when a file of `sandbox/` is in no job. `sandbox/release.test.ts` needs a release: a job without the token builds the Linux part first, and the installer gets it as a folder.

**arm64.** Task 5.2 looks whether `/dev/kvm` opens on `ubuntu-24.04-arm`. If it does, the matrix has every job a second time on that runner. If not, the suite runs on x64 only, and the README, `docs/testing.md` and `docs/releasing.md` say what ran on arm64: the unit tests, the build, the end-to-end tests, and in the trial two files of the suite. Not chosen: a virtual machine on the maintainer's machine, because it takes hours there and its slowness makes tests fail; and sandboxes in Docker's cloud, because the factory does not use them.

**Two environments**, made by the maintainer:

| Environment | Who can use it | Reviewer | Used by |
|---|---|---|---|
| `sandbox` | The branch `main` | None | `sandbox.yml` on `main` |
| `sandbox-approval` | `refs/pull/*/merge`, and tags `v*` | The maintainer | `sandbox.yml` for pull requests, `release.yml` for tags |

Each has its own `DOCKER_USER` and `DOCKER_PAT`, a token that can only read public images, with an end date. The environment for `main` has the branch rule, so a pull request that names it is refused by GitHub, whatever its workflow says. This is what red team finding 1 asks for, and works because the repo is public.

**The job** follows the trial's workflow, which is described there: KVM for the user, sbx from Docker's package source in the version of `pins.json`, its telemetry off, general rules "deny-all", sign-in with the token on standard input, a made-up credential for Claude, and `sbx logout` at the end in any case. Only the step that signs in gets the token. The tests can still use the sign-in, because sbx keeps it.

**The log.** `scripts/sandbox-ci.ts` runs one file, writes its output to a file and prints one line: the name of the file, passed, failed, skipped and seconds. The counts come from Bun's report for machines, not from the text. Without a report it prints "no result" and fails. The output is encrypted as in the trial, with `openssl cms -encrypt -binary -aes256`, for the certificate `.github/sandbox-log.pem` and kept for 7 days. The maintainer makes the key and keeps its private half.

`WOZKA_TEST_CLAUDE=none` says that there is no real sign-in to Claude. The test of a request with somebody else's key is skipped then. The test that a triage cannot write to its copy is split: what it says about the copy and the registry needs no answer of Claude.

`PROPFIND` in `sandbox/ticket.test.ts`: the test asks sbx for the general rules. When they allow the registry for everything, as "balanced" does, it expects the known gap of section 10. Else it expects 403.

### 12. Texts

In what a program prints, "this Mac" and "your Mac" become "this machine" and "your machine". In the docs the same, where it is true for both. Where it is about macOS, it names macOS. The tests that read the docs are extended by one that finds "your Mac" outside of a list of allowed places.

## Risks / Trade-offs

- [The build of Archon does not work on Linux] → It is the first task that needs the runner. When its build script needs a change, make it in `scripts/build-archon.ts`, and record it here.
- [The code of a merged change can read the Docker token of `main`] → The token can only read, has an end date, and is not used for anything else. `docs/testing.md` says how to replace it.
- [An approval without reading the diff] → `docs/testing.md` says what to look for before approving: the workflows, `package.json`, the lockfile and `sandbox/`.
- [Somebody gets the private file from a backup of the home folder] → The message after storing says that the file is not encrypted, and `docs/credentials.md` says to leave the folder out of backups that others can read.
- [A keyring in a desktop session behaves in another way than the one in CI] → Not tried. `docs/credentials.md` says so. Every state that is not known stores nothing.
- [Another program provides the Secret Service, such as KDE Wallet or a password manager] → The same calls are used, and it was not tried. The value is read back after a store.
- [The log shows only numbers, so a contributor cannot see why a run failed] → They can run the suite on their own machine. The maintainer can pass on what is harmless.
- [An escape works on arm64 only, and CI cannot run the suite there] → sbx's rules and proxy are the same program built for another processor, which is a reason and no proof. The smoke test of the installation and the check at every start run on the user's machine and stop the factory when a block does not hold. The docs say what was not run.
- [Three platforms take three times the time of runners] → They run at the same time, and the runners cost nothing for a public repo.

## Migration Plan

No release has been published, so nobody has to move. On a Mac that runs the factory from source, credentials stay where they are and are found as before. The change can be undone as a whole: the only thing that it leaves on a Linux machine is `credentials/` in the factory's folder.

On GitHub, the two environments, the tokens and the certificate have to be there before `sandbox.yml` can pass. Until then its jobs fail or wait, and nothing else depends on them but a release.

## Open Questions

- Whether one approval on GitHub covers all jobs of a matrix that wait for the same environment. If not, the maintainer approves each. The first run of a pull request shows it, and `docs/testing.md` then says it. Answered on 26 December 2026: one approval started all five jobs.

## Decisions during implementation

The change's own choices were taken as written when the unattended run started on 2026-12-25.

**D1. The bus itself says whether there is a keyring.** Decision 3 left open how to see that nobody provides a keyring: by the name of the error that `busctl` prints, or by a second question to the bus. The factory asks the bus first, with `NameHasOwner` and `ListActivatableNames`. The developer notices nothing. I did not read the error of `busctl`, because it is a text for people and can change with its version. Source: decision 3, which allows both. **Always** on Linux with a session bus. This was tried with stand-ins only; the real programs answer in task 5.2. To undo: "revert D1" changes one function in `src/credentials/keyring.ts` and the stand-in.

**D2. On macOS the factory asks for the value itself (deviation).** Decision 5 says that `/usr/bin/security` asks for the value in the terminal. That program keeps the first 128 characters of what is typed and does not say so: I measured this limit with the system function that it uses. A token of Atlassian is longer, so the command would store a token that never works. Now `wozka credential` asks on both platforms with the same hidden question, and gives the value to `security` on its standard input, as `wozka app-key` does already. A value that is not plain goes as hexadecimal text, which I tried with the real program and a keychain made for it, with 192 characters, quotes and `ü`. A classic GitHub token is now refused before it is stored on macOS too. I rejected a warning about 128 characters, because the token could then not be stored at all. **Always** for Jira on macOS. To undo: "revert D2" lets `security` ask again, with its limit.

**D3. A value of more than about 1,900 characters is refused on macOS.** `security` takes 4,096 characters as one command and treats the rest as the next command. With a longer line it did not end in my trial. The factory now refuses such a value before the call and says why. The keys of GitHub Apps are stored in a shorter form and fit, up to about 3,900 characters. I rejected several calls for one value, because the program cannot join them. Source: the requirement "A stored credential is the one that is read". **Rare**: only a very long secret for tests, such as a certificate, and those have line breaks and were refused before. To undo: "revert D3" removes one check in `src/credentials/mac.ts`.

**D4. The hidden question refuses a pasted text of several lines.** The spec says that the value is typed and never shown. It does not say what happens with more than one line. The rest of a pasted text would go to the shell as commands, and the shell would keep it in its history. So the question waits 0.2 seconds after Enter, and refuses when more comes. It also refuses keys such as an arrow, and it ignores what was typed before the question, as `wozka config` does. I rejected taking the first line only, because the developer would not see the mistake. **Common** with a wrong clipboard. To undo: "revert D4" changes `hiddenAnswer` in `src/cli/ask.ts`.

**D5. The key of a GitHub App has no command that removes it.** The spec gives `wozka credential` three kinds: a GitHub token, a Jira token and a secret. The key of an app is not one of them, and `wozka app-key` only stores. So `docs/github-app.md` shows the commands of the system: `security` on macOS, `secret-tool` for the keyring, and `rm` for the private file. I did not add a fourth kind, because that changes the spec. **Rare**: a developer stops using the app. To undo: nothing in the program changes, only that paragraph.

**D6. A credential can be stored before the factory is installed.** The installer refuses a folder that is not empty and that is not a factory's. With `wozka credential set` before the first `wozka install`, the folder `credentials/` is there already, and the installation would fail. The check now ignores this one folder, and still refuses a folder with anything else in it. I rejected refusing the command before the installation, because the requirement does not name such a condition. **Rare**: a developer who runs a program that was not installed. To undo: "revert D6" changes one line in `claimHome` in `src/layout.ts`.

**D7. A settings file of Archon cannot name another session.** Archon reads the file `.env` in its data folder, and the factory refuses to start when that file sets something of the factory's. The four variables of the session are new there. On Linux they are refused in the file also when the session does not set them, because the file could otherwise lead the steps to another keyring or another sbx. I rejected a check only for the variables that are set, because then the protection depends on the shell. Source: the rule that is there already, in `src/archon.ts`. **Rare**: somebody writes these names into that file. To undo: "revert D7" changes `checkSettings`.

**D8. The end-to-end tests of the credentials use the store of the factory with stand-ins for its programs.** Task 6.2 asks for a run on Linux whose step reads the token from a private file, and one from the keyring. The compiled factory can send only to the real GitHub, so the step runs `test/host-step-main.ts`, as the other tests of these steps do, now with the factory's real store. The test with the private file runs on macOS too and passes there. The test with the keyring needs Linux and is reported as skipped on macOS. I rejected an option in the program for another server, because it would be a way around a guard. **Always** in these tests. To undo: "revert D8" removes the two tests and one variable.

**D9. A test about long texts may take 10 seconds, not one.** A test in `test/outgoing-jira.test.ts` checks that a long text does not take minutes. It allowed one second. The same work took up to 2.4 seconds on GitHub's runner in the trial, and it takes half a second here. A search that starts again at each character would take minutes, so the new limit still finds that mistake. I rejected a smaller text, because the mistake would then be harder to see. **Common** on the runners. To undo: "revert D9" sets the limit back, and the test then fails on the runner.

**D10. The README pins the version of sbx on Ubuntu.** Docker's package source also has a newer sbx, which the factory was not tested with. The README now installs exactly the version in `pins.json`, and a test compares the two. The command has to change with each new version of sbx. I rejected installing the newest one, because the factory only warns about it. Source: the workflow of the trial. **Common**. To undo: "revert D10" removes the version from the command and the test.

**D11. A heading in `docs/sandboxes.md` has another name.** The heading "What a repo may do on your Mac" is now "What a repo may do on your machine", as decision 12 wants. The links in this repo follow it. A link from another place to the old heading opens the page at its top. I rejected keeping the old heading, because it is wrong on Linux. **Rare**: only links from outside. To undo: "revert D11" changes the heading and its links.

**D12. The sandbox suite in CI has five jobs.** Decision 11 wants a job for each long file and one for the short files, as in the trial. The trial had seven jobs. Now `ticket`, `tools`, `superproject` and `release` have a job each, and the seven short files share one. By the times of the trial, that job takes about as long as the longest file. I rejected seven jobs, because each job of a pull request may need its own approval. Source: decision 11 and the times of the trial. **Always** in CI. To undo: "revert D12" changes the list `JOBS` in `scripts/sandbox-ci.ts`.

**D13. The release for the tests can be downloaded by anybody for one day.** The test of a release needs a built release, and the job that builds it must not have the token. GitHub hands files from one job to the next only as an artifact, and in a public repo everybody who is signed in to GitHub can download one. The artifact is named `only-for-tests-…` and is deleted after one day. I rejected building the release in the job with the token, because the build runs the install scripts of many packages. Source: decision 11. **Always** in CI. To undo: "revert D13" removes the job `release` and its part of the suite.

**D14. The jobs of the suite wait for the build of the release.** Only one of them needs it. When the build fails, the others still run. I rejected a second job with a copy of all steps, because two copies of the steps with the token can differ after a change. **Always** in CI: the suite starts some minutes later. To undo: "revert D14" makes a separate job for the release.

**D15. Without a certificate for the logs, no sandbox test runs in CI.** The spec wants a run to fail when its output cannot be encrypted. The script looks for the certificate first, so it fails at once and not after minutes of tests. I rejected running the tests without keeping their output, because nobody could find out why one failed. **Always** until the maintainer has done task 5.4. To undo: "revert D15" removes one check in `scripts/sandbox-ci.ts`.

**D16. A new commit on `main` does not end the run of the commit before.** For a pull request it does. The spec wants the suite for each change of `main`. I rejected one run at a time for `main`, because a commit in between would then have no result. **Rare**: two merges within about half an hour. To undo: "revert D16" changes one line in `sandbox.yml`.

**D17. The job with the token installs no packages.** The suite and the source import none, so `bun install` is left out there. Less code of others then runs next to the sign-in to Docker. I rejected the usual installation, because nothing needs it. A test that imports a package will fail in that job until this changes. **Always** in CI. To undo: "revert D17" adds one step.

**D18. The test of `PROPFIND` asks sbx which rules hold.** Decision 11 says that the test looks at the general rules of the machine. It now asks `sbx policy check network` whether the registry is open for everything. When it is, the test expects the answer 404 of the registry, which is the known gap; else it expects the refusal 403. I rejected reading the rules in our own code, because sbx has its own way to compare them. The case with 404 was seen in the trial and not again since. **Common**: a machine with Docker's "Balanced" rules. To undo: "revert D18" expects 403 everywhere.

**D19. The sandbox suite runs on x64 only, until somebody looks at the runner for arm64.** Decision 11 makes this depend on task 5.2, which has not run. One line, `RUNNERS` in `scripts/sandbox-ci.ts`, adds the other runner to every job. I rejected adding it now, because each job would fail there if it cannot start a sandbox. **Always** until task 5.2. To undo: add the runner to that line.

**D20. The parts of a release from a pull request can be downloaded for one day (deviation).** Decision 10 says that a pull request keeps nothing. But each platform builds its own part, and the job that puts them together has to get those parts. GitHub hands them over only as artifacts, which everybody who is signed in to GitHub can download. They are deleted after one day, the shortest time there is, and the finished release of a pull request is not kept. I rejected deleting them in a later job, because that job would need the right to write. I also rejected GitHub's cache, because later runs can read it. **Always** for a pull request. To undo: "revert D20" leaves out the job `assemble` for pull requests, which is then tried at the first tag only.

**D21. The hash of a package is looked for in the program's file.** Decision 10 puts the parts together on one machine, which cannot start the programs of the other platforms. So the script looks whether the program holds the SHA-256 of the package beside it, and refuses the release when it does not. I rejected no check, because an installation would then fail for the developer instead. This works with the real program for macOS, and was not tried with a real one for Linux. When it is wrong there, no draft is made. Source: decision 10. **Rare**: parts of two different builds. To undo: "revert D21" removes one check in `scripts/build-release.ts`.

**D22. The sandbox test of a release runs on x64 only.** This is the same choice as D19, for the workflow `release.yml`. A draft is made without a sandbox test of the files for arm64, and `docs/releasing.md` says so. I rejected making no files for arm64, because the change wants them. **Always** until task 5.2 has looked at that runner. To undo: add the runner to the job `sandbox`.

**D23. The tests of the installer use a changed copy of the script.** The installer reads the name of the Linux from `/etc/os-release`. A test needs other content there. It runs a copy of `install.sh` in which only that path is another one. I rejected a variable that names the file, because the installer would then have a setting that only tests need. **Always** in these tests. To undo: "revert D23" removes the tests of the warning.

**D24. Removing a credential says when the keyring could not be looked at.** `wozka credential remove` said "is not stored any more" also when no keyring could be reached, so a token could stay in one. Now it says that only the file is deleted and that the value may still be in a keyring. When there is no file either, it fails, because nothing was removed. I rejected a failure in every such case, because a machine that never had a keyring would then always fail, although the credential is gone. Source: the requirement that the command removes a credential from every place. **Rare**: a shell without the session, such as after `su`. To undo: "revert D24" changes `remove` in `src/credentials/store.ts` and its message.

**D25. A secret is stored exactly as typed.** The hidden question dropped a space or a tab at the beginning and the end, so a secret could be stored as another value without a word. Now it is kept, and the command says so, because nobody sees what was typed. Around a GitHub or a Jira token it is still left out, because no such token holds one. I rejected refusing such a secret, because a password can hold a space there. Source: the requirement "A stored credential is the one that is read". **Rare**: such a secret, or a mistake of copying. To undo: "revert D25" changes `from` of the three kinds.

**D26. The system's `chmod` opens closed folders again (deviation).** Decision 8 walks the folder in our own code. That fails when folders are nested so deep that no path reaches the last one, which an agent can make, and the worktree could then not be deleted. Now `chmod -R` does it, as before this change, but without the option `-P`, which Ubuntu 24.04 does not have. A look before it makes sure that the folder is no link, because on Linux `chmod` follows one that is its argument. I rejected our own walk step by step, because Bun cannot open a file relative to a folder. **Common**: an agent can cause it at will. The tests passed on macOS and have not run on Linux. To undo: "revert D26" brings the own walk and the failure back.

**D27. The installer refuses an x64 processor without AVX2.** Decision 1 takes a build that needs AVX2, and nothing told the developer. The installer now looks at the list in `/proc/cpuinfo` and stops before the download. When that list cannot be read, it goes on. The README names the requirement. I rejected the other build of Bun, which needs no AVX2, because decision 1 does so too. **Rare**: an old processor, or a virtual machine that hides AVX2. To undo: "revert D27" removes one check in `install.sh`.

**Answer of the maintainer, 2026-12-25:** the certificate for the logs, the two tokens of Docker and the two environments (task 5.4) are made before the pull request is opened, not after it.

**Task 5.4, looked at with `gh api` on 2026-12-25:** both environments have the branches, tags and reviewer of decision 11, administrators cannot go past the rules, both have the two secrets, and the repo itself has none. A test text could be encrypted with the certificate. Whether the tokens work shows in the first run only.

**First run on GitHub's runners (task 5.2), 2026-12-25.** On x64, 4,355 of 4,366 unit tests passed, 8 were skipped and 3 failed. The same three failed on arm64 before that job was cancelled. With the real programs of the keyring, 7 tests passed on x64 and one failed. The build of Archon and of a release passed on x64. The end-to-end tests did not run yet. The causes were all in the tests: two did not expect the variables of the session, a control used an option that Ubuntu's `chmod` does not have, and one expected `secret-tool` to cut a value at 8,191 bytes, which did it at 8,192. The factory refuses more than 8,000, so nothing changes there.

**D28. A failure on one platform no longer ends the jobs of the others.** In the first run, one failed test ended the jobs on macOS and on arm64, so their results were lost. The jobs `build` and `keyring` of `release.yml` now go on. A draft still needs all of them. I rejected the default, because each round then shows the problems of one platform only. **Common** while Linux is new. To undo: "revert D28" removes two lines.

**Second run on GitHub's runners (task 5.2), 2026-12-26.** The unit tests passed on arm64: 4,358 passed and 8 were skipped. On x64, 4,357 passed, 8 were skipped and one failed. The tests with the real keyring passed on both: 8 passed, and the 7 that need the stand-ins were skipped. The end-to-end tests ran on arm64 for the first time. 113 passed and 4 failed before the job was ended at its limit of 45 minutes. The job on macOS was ended there too, during the unit tests. The causes:

- *A link that is there cannot be followed for a moment.* While `current` gets a new target, a program that reads through it can get "no such file" on Linux. The likely cause is in the kernel: it empties the old link when it throws it away, and a reader can still be following it. A read of the link itself holds on to it. The test now reads the link itself too, where a missing one is never excused, and it allows the error only when it reads through the link. A switch that removes the link first still fails the test. A developer meets this only when they start `wozka` in the same moment as the switch of an update (**Rare**), and starting it again works.
- *A test of the keyring found the bus of the runner's own session*, through `XDG_RUNTIME_DIR`. The test now sets both variables.
- *Three controls with `BASH_ENV`* did not see their script run. This was a problem in the factory: D29.
- *The time limit*: D30.

**D29. The shell of a host step gets `SHLVL=1`.** Archon starts the bash of a step with a socket as its input. When no shell is above it, bash then takes itself for a remote sign-in, reads the developer's `~/.bashrc` and leaves out `BASH_ENV`. On macOS a shell in between counts itself, so this does not happen. On Ubuntu that shell (dash) does not count, so a variable that `~/.bashrc` exports, such as a token, could reach a step. The spec `engine-environment` says that only named variables are passed on. The factory now sets `SHLVL`, the number of shells above, to 1. A test starts bash in the same way, with a control without the variable. I rejected `BASH_ENV` or another `HOME`, because steps need the real `HOME`, and changing the three controls, because they had found a real difference. **Always** on Ubuntu for a step, but it matters only when `~/.bashrc` exports something before it checks for a terminal. To undo: "revert D29" removes the variable and its test.

**D30. The unit tests run in three jobs for each platform.** The runner with macOS takes about 2.4 times as long as the one with Linux for the same tests, so by my estimate all of them need about an hour there, and the end-to-end tests about as long. Neither has run to its end there yet. The limit is 45 minutes. A new job `unit` now runs a third of the files on each platform with `bun run test:ci --shard`, still four at a time, and the end-to-end tests run three files at a time in the job `build`. Every test still runs on every platform, and the sandbox job and the draft wait for the new job too. I rejected a higher limit alone, because a developer then waits about two hours for a result, and fewer tests on macOS, because the spec wants all of them. **Always**. To undo: "revert D30" puts the unit tests back in the job `build`, with a much higher limit.

**Third run on GitHub's runners (task 5.2), 2026-12-26.** GitHub's arm64 runner has no `/dev/kvm`, so it cannot start a sandbox. The x64 runner has it, and it opens for a user in the group `kvm`. The sandbox suite therefore stays on x64 (D19, D22). The numbers, each time as passed, failed and skipped:

| | x64 | arm64 | macOS |
|---|---|---|---|
| Unit tests | 4,359, 1, 8 | 4,360, 0, 8 | 2,228, 46, 2, in two of the three parts. The other part did not run: GitHub had no free machine with macOS for it |
| End-to-end tests | 130, 2, 3 | 131, 1, 3 | 122, 9, 4 |
| Tests with the real keyring | 8, 0, 7 | 8, 0, 7 | |

The failures of the second run did not come back. The causes of the new ones:

- *A step was given up, and its sandbox ran on:* two problems in the factory on every platform, which a slow computer shows. D31 and D32.
- *The limit of a test:* 45 tests on macOS took longer than Bun's 5 seconds. D33.
- *Two tests measured time in a way that depends on the speed of the computer.* One wanted two runs to take less than 4 seconds together. It now looks whether each began before the other ended. The other compared a time with the moment at which its file was read, and now with the moment of the call.

**D31. A new sandbox keeps the last answer about plugins.** Archon asks Claude Code for its plugins before each step, and gives the step up for good when it gets no answer in a minute. While another step has the sandbox, the factory answers with what it was told last. That answer was lost when a sandbox was made again, for example because an agent had changed the `.git` file. A step beside it that then worked for longer than a minute made the first step fail for good, although Archon would have tried it again. The answer now goes over to the new sandbox, until Claude Code there is asked. I rejected asking in every new sandbox, because that makes each start slower. I rejected a longer wait, because Archon sets the limit. The problem is older than this change. **Rare**: two steps side by side, and a sandbox that was made again for the longer one. To undo: "revert D31" removes one line and its test.

**D32. A cancel ends the call that starts the agent before it stops the sandbox.** The factory stopped the sandbox while the call `sbx exec` for the agent could still be on its way. That call then started the sandbox again, and the agent worked on without anybody waiting for it, also after the check of the `.git` file. Now a call that nothing came from yet is ended first, for Claude Code and for Codex. A call that something came from has already started the agent, and is left alone, because it can still pass on the use of tokens. The tests make that call slow, and fail without the change. A request that sbx itself already has when the call ends is not covered by them. I rejected ending every call, because the last numbers of a step would be lost. The problem is older than this change. **Rare**: a cancel, or a kill of Archon, in the moment in which the agent starts. To undo: "revert D32" removes `hangUp` and its tests.

**D33. A unit test may take 30 seconds in CI when it sets no limit of its own.** Bun's limit is 5 seconds. The runner with macOS needs longer for tests that start many programs, and 45 of them were ended at 5 seconds. `bun run test:ci` now has the limit 30 seconds. On a developer's machine it stays 5. I rejected a limit in each of the test files, because it would also hide a slow test on a developer's machine. **Always** on the runner with macOS. To undo: "revert D33" removes the option in `package.json`.

**Fourth run on GitHub's runners (task 5.2), 2026-12-26.** The unit tests and the tests with the real keyring passed on both Linux platforms. The end-to-end tests did not yet, so task 5.2 stays open. The numbers, each time as passed, failed and skipped:

| | x64 | arm64 | macOS |
|---|---|---|---|
| Unit tests | 4,364, 0, 8 | 4,364, 0, 8 | 1,374, 0, 2, in one of the three parts. The other two did not run: GitHub had no free machine with macOS for them |
| End-to-end tests | 126, 6, 3 | 131, 1, 3 | 124, 7, 4 |
| Tests with the real keyring | 8, 0, 7 | 8, 0, 7 | |

No step was given up because of the question about plugins any more (D31). The failures had two causes, both in the tests:

- *Archon looked too early.* In six tests a step plants a repo and waits until Archon looks at the worktree. Archon looks once, a fixed pause after another step failed. That pause was 4 seconds. The step that plants needs about 3 seconds to begin on a fast computer, and longer on GitHub's runners. So Archon had looked before, and the test had nothing to show. In none of these failures did a planted program run on the host. With a delay of 6 seconds the tests failed in the same way on a developer's machine. The pause is now 20 seconds, and with the same delay they pass. The same early look caused the long waits of the third run, in which D31 showed itself.
- *A message came later than half a second.* The control of the test with an `.env` file reads what Archon says about its process in the background. Archon passes that on only when it comes within half a second. After that it is only in a log file, and the test now looks there too.

I rejected a step on the host that Archon tries again at the right moment, because the factory refuses such a step beside an agent step.

**Fifth run on GitHub's runners (tasks 5.2 and 5.5), 2026-12-26.** The end-to-end tests passed on x64 and on macOS. On arm64 one failed, so task 5.2 stays open. The numbers, each time as passed, failed and skipped:

| | x64 | arm64 | macOS |
|---|---|---|---|
| Unit tests | 4,363, 1, 8 | 4,364, 0, 8 | 4,369, 1, 2 |
| End-to-end tests | 132, 0, 3 | 131, 1, 3 | 131, 0, 4 |
| Tests with the real keyring | 8, 0, 7 | 8, 0, 7 | |

The six tests with the early look and the control with the `.env` file passed on all three. The failures had these causes:

- *Two triages with the same folder name*, on arm64: see D34.
- *Two passes in the same millisecond*, on macOS. A test counts the searches of a pass over a Jira project. When a pass starts in the millisecond in which the last one ended, the factory searches once more, as it does when its clock was behind Jira's. That is harmless. With a clock that stands still the test failed in the same way. It now has a clock of its own.
- *A run that begins while a shell starts*, on x64: **the cause is not known.** The test waited for a file that the run makes, until its limit of 60 seconds. It would wait like that also when the run had ended with an error. It did not come back in more than 90 tries on a developer's machine. The test now ends when the run ends, and shows what the run said.

The five jobs of the sandbox suite ran no test. One approval started all of them. Each then ended when it stored the made-up credential for Claude, because the workflow did that before the sign-in to Docker. Decision 11 has the sign-in first, and so had the trial. Both workflows now have that order, and a test checks it.

**D34. The folder of a triage's copy has a name of its own.** Each copy was in a folder with the name `code`. Archon names a project after its folder, and takes `code-2` when `code` is taken. Of two triages that start at the same moment, both can find `code` free. Archon then refuses one of them, and that triage fails. The folder is now `code-` and the last part of the sandbox's name, such as `code-0123456789ab`. With real starts of Archon in pairs, 7 of 108 failed with the same name, and none of 200 with different names. I rejected starting a refused run again, because the factory would have to recognize a text of Archon's. I rejected letting only one triage start at a time, because every other one would wait. A copy from an older version is made again at the next triage of its ticket, and Archon's entry for the old folder then stays in its list. The problem is older than this change. **Rare**: two triages that start at the same moment. To undo: "revert D34" names the folder `code` again.

**Sixth run on GitHub's runners (task 5.2), 2026-12-26.** The unit tests, the build of Archon, the end-to-end tests and the tests with the real keyring passed on both Linux platforms, so task 5.2 is done. With it are the tests of task 4.3, and the two steps of task 6.2 that read a token from a private file and from the keyring. The numbers, each time as passed, failed and skipped:

| | x64 | arm64 | macOS |
|---|---|---|---|
| Unit tests | 4,367, 0, 8 | 4,367, 0, 8 | Did not run: GitHub had no free machine with macOS for the three parts |
| End-to-end tests | 132, 0, 3 | 132, 0, 3 | 131, 0, 4 |
| Tests with the real keyring | 8, 0, 7 | 8, 0, 7 | |

On a developer's machine with macOS the unit tests of the same code passed: 4,374, 0, 1. The test in which a run begins while a shell starts passed on both Linux platforms. Why it failed once in the fifth run is still not known.

**The sandbox suite on GitHub's runner (tasks 5.5, 6.1 and 6.3), 2026-12-26.** It ran for the pull request on x64, with the code of the sixth run. It waited for the maintainer's approval, as it did for each commit before, and one approval started all five jobs. No test failed:

| File | Passed | Skipped | Seconds |
|---|---|---|---|
| `ticket.test.ts` | 16 | 2 | 650 |
| `tools.test.ts` | 4 | 0 | 372 |
| `superproject.test.ts` | 13 | 0 | 306 |
| `release.test.ts` | 1 | 0 | 146 |
| `sbx.test.ts` | 24 | 0 | 93 |
| `shell.test.ts` | 2 | 0 | 64 |
| `instructions.test.ts` | 4 | 1 | 55 |
| `codex.test.ts` | 13 | 1 | 45 |
| `agent-step.test.ts` | 2 | 1 | 33 |
| `spec.test.ts` | 1 | 0 | 31 |
| `jira.test.ts` | 1 | 0 | 15 |

Of the 5 skipped tests, two need the real sign-in to Claude, two a model of Claude, and one a model of OpenAI. Task 5.5 names only tests that need Claude. The one with OpenAI's model runs nowhere unless a developer asks for it, because it costs money. The escape of task 6.1 passed here and on the maintainer's machine. The test of a release passes only when no check was left out, so task 6.3 is done too. On arm64 the suite did not run, and the README, `docs/testing.md` and `docs/releasing.md` say so.

A pull request that names the environment `sandbox` was tried too, with a workflow that asks for no secret. GitHub refused its job before the first step: "not allowed to deploy to sandbox due to environment protection rules". The pull request was closed and its branch deleted. With that, task 5.5 is done.
