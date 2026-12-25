# Proposal

## Why

The factory runs on macOS on Apple silicon only. Nobody decided against Linux: it was open as item 6 in section 13 of `docs/factory/requirements.md`, and everything was built and tried on a Mac. The maintainer decided on 24 December 2026 that Linux is in scope.

Most of a port is routine. Some of it depends on how sbx and a keyring behave on a Linux host, which nobody has tried. An answer that is not the expected one would change the design of the port, so the trial comes first and the port follows as a change of its own, `linux-support`.

This is not one of the 26 pieces of `docs/factory/build-plan.md`. It comes after them.

## What Changes

- **A trial on two Linux hosts**: Ubuntu 24.04 on arm64 in a virtual machine on a Mac, and GitHub's Linux runner on x64.
- **Five questions get an answer**, each written down in `design.md` with how it was tried:
  1. Does sbx start sandboxes in the virtual machine, and can it on GitHub's x64 runner?
  2. Does sbx find its sign-in when the factory starts it, which gives it little more than `PATH` and `HOME`?
  3. Who owns the files that an agent writes in a worktree, and can the factory commit and delete them?
  4. Do the escape tests of the sandbox suite hold on a Linux host?
  5. Can the factory tell "no such secret", "keyring locked" and "no keyring" apart?
- **A list of what the port has to change**, from running the unit tests and the sandbox suite on Linux.
- **Nothing of the factory changes.** What the code needs to run at all on Linux is a patch in `.scratch/`, which is not committed. The installer keeps refusing Linux, and `README.md` keeps saying macOS only.

Decided by the maintainer on 24 December 2026:

| Decision | Note |
|---|---|
| Linux is in scope | Closes item 6 of section 13 for Linux. Windows and Macs with an Intel processor stay undecided |
| On Linux, credentials are kept in the desktop's keyring, and in a private file when there is no keyring to reach. The factory chooses by itself | Changes "credentials in the operating system's keychain" (`docs/factory/configuration.md`) for Linux. sbx does the same |
| The trial uses a virtual machine for arm64 and GitHub's CI for x64 | There is no x64 Linux machine to test on |

Decisions of this proposal:

| Decision | Why |
|---|---|
| The target is Ubuntu 24.04 or later | It is the Linux that Docker's installation page names for sbx |
| macOS keeps its keychain, with no file | Every Mac has one, so a file would only weaken it |
| arm64 counts as supported once the sandbox suite passes in the virtual machine. x64 is called "built, sandboxes not tested" until the suite has passed there too | Never claim more than is true. The protection of the factory is in the sandbox, so unit tests alone do not show it |
| No secret goes to GitHub for the trial | The repo is public. A sandbox job in CI would need a Docker token and a sign-in to Claude, and is a decision of its own |
| No test with a model | None of the five questions needs one, and they use the maintainer's plan |

Not in this change:

| What | Where |
|---|---|
| The credential store, a command to store a credential, Linux builds, the installer, CI for Linux, the docs | `linux-support` |
| The changes to `github-token`, `jira-token`, `github-app` and `test-secrets`, which say today that values are in the keychain and in no file | `linux-support`, each with an escape test for the file |
| A keyring in a real desktop session | Needs a machine with a desktop. The trial starts a keyring by hand in the virtual machine |

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. The trial changes no behaviour, so `.openspec.yaml` has `skip_specs: true`.

### Requirements and findings covered

| Source | What this change does |
|---|---|
| Requirements, section 13, item 6 | Records the decision on Linux and tries what it depends on |
| Design review, D10 | The same |
| Requirements, section 10 | Runs the existing escape tests on a Linux host. It takes no new security decision, so it adds none |

## Impact

- `docs/factory/requirements.md`: item 6 of section 13, changed together with this proposal. Git ignores that folder, so the change is not in a commit.
- `openspec/changes/linux-trial/design.md`: the answers and the list for the port.
- A virtual machine on the maintainer's Mac, removed at the end. Lima, which is not part of the factory.
- A branch on GitHub with a workflow for the runner, deleted at the end. It is public while it is there, and the log of its runs stays until it is deleted.
- The maintainer signs in to Docker and Claude in the virtual machine, and allows the push.
