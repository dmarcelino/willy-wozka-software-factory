# Proposal

## Why

The factory runs on macOS on Apple silicon only. Linux is in scope since 24 December 2026 (`docs/factory/requirements.md`, section 13, item 6), and the change `linux-trial` showed that what the port depends on works on Ubuntu 24.04: sandboxes start on x64 and arm64, files keep their owner, and the escape tests hold on x64. This change does the port, along the list that the trial left.

It is none of the 26 pieces of `docs/factory/build-plan.md`. It moves what is built already to a second platform.

## What Changes

- **The factory runs on Linux on x64 and arm64**, on Ubuntu 24.04 or later. The installer, the update and the release know all three platforms. On another distribution the installer warns and goes on.
- **Credentials on Linux are kept in the desktop's keyring**, and in private files in the factory's folder when there is no keyring to reach. macOS keeps its keychain and gets no file.
- **A locked keyring stores nothing.** The message says how to unlock it.
- **A new command, `wozka credential`**, stores and removes GitHub tokens, Jira tokens and secrets for tests, on both platforms. The factory's messages name it in the place of `security`.
- **sbx and the keyring are found from a run too**, when the user's session keeps them in another place than usual.
- **A folder that nobody may write to is deleted without following a link in it.** The way of macOS does not exist on Linux, and the way of Linux could change the rights of a folder elsewhere.
- **The sandbox suite runs in CI on Linux**, on x64, and on arm64 if GitHub's runner can start sandboxes there: on `main` by itself, and for a pull request from this repo after the maintainer approved that run. The public log shows numbers only.
- **An attempt that gets no answer is no longer reported as a way out.** It is tried again, and then the step fails because it was not tested. This holds on macOS too.
- **Texts say "this machine"** where they said "this Mac" and mean both.

Decided by the maintainer:

| What | When |
|---|---|
| Linux is in scope. Windows and Macs with an Intel processor stay undecided | 24 December 2026 |
| Credentials are in the desktop's keyring, and in a private file when there is no keyring to reach. The factory chooses by itself. macOS keeps its keychain only | 24 December 2026 |
| A store on a locked keyring is refused, and the message says how to unlock it | 25 December 2026 |
| A `config.yaml` that the group can write, as Ubuntu makes it, stays refused, with the command that fixes it | 25 December 2026 |
| The sandbox suite runs in CI on `main` with a read-only token for Docker. Pull requests from a branch of this repo run it too, and each of those runs waits for the maintainer's approval | 25 December 2026 |
| Linux on arm64 is supported too, and is tested on GitHub's arm64 runner as far as that goes. This replaces the decision of `linux-trial` that it counts as supported only once the sandbox suite passes there | 25 December 2026 |

The proposal was asked for with `-y`, so no questions were put to the maintainer before it was written. These are decisions of the proposal, and the apply run takes them as written:

| Decision | Why |
|---|---|
| The docs say which tests ran on arm64 and which did not | Unit tests, the build and the end-to-end tests can run on GitHub's arm64 runner. The sandbox suite needs KVM, and nothing that GitHub documents says that this runner has it. A comment in GitHub's forum says that it does not. On the user's machine the smoke test of the installation checks the sandbox, and the factory tries the blocked sites at every start, on every platform |
| The public log of the sandbox suite shows for each file how many tests passed, failed and were skipped. The rest is encrypted for the maintainer | The repo is public. A failed escape test describes a way out of the sandbox, and everybody would read it before it is repaired. The names of failed tests say as much, so they are left out too. It worked in the trial |
| The private files are in the factory's folder, one for each credential, in plain text | Everything of the factory is in that folder, and only the developer can read it. A key to encrypt them would have to lie next to them |
| A keyring program without any keyring counts as no keyring | There is nothing to unlock. Refusing would leave a server with that program without a way to store anything |
| When the factory cannot tell whether there is a keyring, or `secret-tool` is missing while there is one, it stores nothing and says why | Falling back to a file then would put a credential in plain text on a machine whose keyring works |
| One command on both platforms. On macOS it starts `security`, which asks for the value itself, as today | One command in every message and document. What is typed goes to `security` directly there, not through the factory |
| The command takes the value only from a terminal, not from an argument or a pipe | A value on a command line ends up in the history of the shell and in the list of running programs |
| `wozka app-key` stays as it is and uses the same store | It checks the key with GitHub first, which needs its own steps |
| Another distribution gets a warning, not a refusal | As for an sbx version that was not tested. The smoke test of the installation then shows whether it works |
| The files for each platform are built and tested on a runner of that platform | The build starts the Archon it packed, to see that it accepts its providers, and the end-to-end tests start both programs |
| A release's Linux files are installed on a real sandbox by the release workflow, before there is a draft | The person who publishes runs the suite on a Mac, which says nothing about the Linux files |
| That run waits for the maintainer's approval, as for a pull request | The token would otherwise be there for everyone who can push a tag, and the factory's own GitHub token can |

Not built:

| What | Why |
|---|---|
| Windows, Macs with an Intel processor | Undecided |
| Packages such as `.deb` | The installer and `wozka update` do this already, without `sudo` |
| Moving credentials from the file to the keyring by itself | Storing one again does it. A move that nobody asked for could fail halfway |
| Tests with a model, and those that need the real sign-in to Claude, in CI | No sign-in of the maintainer goes to GitHub |

### Requirements and findings covered

| Source | What this change implements | Tests | Not covered |
|---|---|---|---|
| Requirements, section 13, item 6 | Linux, on x64 and arm64 | All suites on a Linux x64 runner. On arm64 all but the sandbox suite, and that one too if the runner has KVM | Without KVM there: the sandbox suite on arm64, of which two files ran in the trial. A keyring in a desktop session, KDE Wallet, Ubuntu after 24.04 and other distributions were not tried |
| Requirements, section 10, workers hold no credential | The private files are in no sandbox, argument, log or environment | Escapes, each with its control: `test/credential-file.test.ts`, `test/credential-store.test.ts`, and `sandbox/ticket.test.ts` with the real sbx | A program that runs as the developer can read the files, as it can an open keychain |
| Requirements, section 10, host commands never trust the worktree; red team finding 2 | Deleting never changes rights through a link | Escape with its control: `test/worktree.test.ts` | |
| Requirements, section 10, ways out of the sandbox; red team finding 6 | The escape tests hold on Linux, and run there on every change of `main` | The sandbox suite in CI | The known gaps of section 10 stay as they are |
| Red team finding 1, CI runs agent-written code with secrets before a person has looked | A pull request gets the token for Docker only after the maintainer approved that run. The token can only read | The rules of the two environments, looked at on GitHub, and a run of a pull request that waits | The token of `main` is there for all code that was merged. An approval given without reading the diff protects nothing |
| Red team finding 8, the reach of the developer's token | The same checks of the token, wherever it is kept | `test/github-token.test.ts` for each store | |
| `configuration.md`, section 3, credentials in the keychain | On Linux: the keyring, or a private file | `test/credential-store.test.ts` | |

## Capabilities

### New Capabilities

- `credential-store`: where the developer's credentials are kept on each platform, how the factory chooses, what protects the private files, and the command that stores and removes a credential.

### Modified Capabilities

- `github-token`: a token can be in the private file on Linux, and in no other file.
- `jira-token`: the same for Jira.
- `github-app`: the same for the app's private key.
- `test-secrets`: the same for the secrets of builds and tests.
- `engine-environment`: Archon gets the variables with which sbx and the keyring are found.
- `factory-installation`: which platforms the installer supports, and the warning for another distribution.
- `factory-release`: files for three platforms, and the test of the Linux files on a real sandbox.
- `sandbox-sites`: an attempt without an answer counts as not tested.
- `test-harness`: the sandbox suite in CI, who can start it, what its log shows, and the stand-ins for the keyring.
- `ticket-worktree`: deleting changes no rights outside the worktree.

## Impact

- **Code.** New: `src/credentials/`, `src/cli/credential.ts`, `src/platform.ts`. Changed: `src/keychain.ts` (moves into `src/credentials/`), `src/github/token.ts`, `src/github/app-key.ts`, `src/jira/token.ts` and their callers, `src/archon.ts`, `src/sbx.ts`, `src/worktree/worktrees.ts`, `src/expect-blocked.ts`, `src/release.ts`, `src/transition.ts`, `src/commands.ts`, `install.sh`, `scripts/`, and texts that name a Mac or `security`.
- **CI.** `release.yml` builds on three platforms. New: `.github/workflows/sandbox.yml`.
- **On GitHub**, by the maintainer: two environments with a read-only Docker token each, and the public half of a key for the logs in the repo.
- **On the user's machine.** On Linux: `busctl` (part of Ubuntu), `secret-tool` when there is a keyring, `git`, sbx, and the user in the group `kvm`. A credential stored on macOS stays where it is and works as before.
- **Dependencies.** None in the program.
- **Docs.** README, `docs/testing.md`, `docs/releasing.md`, `docs/github.md`, `docs/jira.md`, `docs/github-app.md`, `docs/sandboxes.md`, `docs/configuration.md`, and the factory's design docs. New: `docs/credentials.md`.
