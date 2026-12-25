# Tasks

Decisions are those in `proposal.md` and `design.md`. Answers go into "What the trial showed" in `design.md`, each with the command, what it said, the versions and the kind of host. Raw output stays in `.scratch/linux-trial/`. No account, path or name of a real machine goes into the repo, and nothing under `src/`, `scripts/`, `test/`, `sandbox/` or `e2e/` is committed. When a trial shows that the design is wrong, fix it and record the deviation in `design.md`.

## 1. The virtual machine

- [x] 1.1 Make the Ubuntu 24.04 machine `wozka-linux` with Lima as in design decision 1. Done when `/dev/kvm` can be opened in it by the user, no folder of the Mac is mounted, `ssh-add -l` finds no agent, and `design.md` holds the versions of Lima, Ubuntu, git, coreutils and dash. When there is no `/dev/kvm`, do 2, 3.1 and 5, and then follow the first row of the table in design decision 2.
- [x] 1.2 Install sbx in it (design decision 5), and start its service. Done when `sbx version` shows the version, and `design.md` says which groups, packages and settings that took.
- [x] 1.3 Ask the maintainer once to sign in to Docker and to Claude in the machine, without a keyring. Then start one plain sandbox and remove it. Done when `design.md` answers question 1 for arm64. Without the sign-in, 3.2 and 4 cannot be done: leave them open and say so.

## 2. The runner on GitHub

- [x] 2.1 Write the workflow of design decision 3 on the local branch `linux-trial`. Done when it uses no secret, has `permissions: {}`, pins its actions by commit as `release.yml` does, and has a time limit.
- [x] 2.2 Show the maintainer the branch and ask whether it may be pushed, because the repo is public. Done when the run has ended and `design.md` answers question 1 for x64 and lists the unit tests that failed there. Without a yes, `design.md` says that x64 was not tried.

## 3. What the factory takes for granted about the host

- [x] 3.1 Bring the code into the machine as a git bundle, and run `bun run test:ci`. Done when every failing test is on the list for the port with its cause, and it is named whether the cause is in `src/` or in the test. Look by hand at two that may have no test: `deleteFolder` on a folder nobody may write to, and the whole git of a run under dash.
- [x] 3.2 Try the sign-in of sbx with the environment that `sbxPlace` gives it, in four cases: signed in without and with a keyring, and the service of sbx started from the session and by the factory's call. Ask the maintainer to sign in again for the cases with a keyring. Done when `design.md` answers question 2 and names the variables that are needed, if any. Without a second sign-in, the cases with a keyring are "not tried".

## 4. The sandbox suite

- [x] 4.1 Write `trial.patch` (design decision 4) and run `sandbox/sbx.test.ts` and `sandbox/ticket.test.ts` with it in the machine. Done when each test has passed or has its cause in `design.md`, and the patch is on the list for the port.
- [x] 4.2 Have a sandbox write files, folders without the right to write, links and programs into a worktree, as the user of the sandbox and as root. Then commit and delete them with the factory. Done when `design.md` answers question 3, with owner and mode seen from both sides.
- [x] 4.3 Run the rest of the suite but for `release.test.ts` and the tests with a model. Done when `design.md` answers question 4 with a table of the files, what passed, what was skipped and what failed. When something got out of a sandbox, stop and tell the maintainer before writing it down.

## 5. The keyring

- [x] 5.1 Try `secret-tool` in the five states of design decision 6, with a made-up value. Done when `design.md` answers question 5 with a table of exit code, output and waiting for each state, and says whether the order for reading and storing works with it.

## 6. The end

- [x] 6.1 Bring together the list for the port in `design.md`: what has to change, where, and which answer it comes from. Done when each failure of 2 to 5 is on it, or `design.md` says why not, and it names what was not tried.
- [x] 6.2 Ask the maintainer to sign out of Docker and Claude in both machines, `wozka-linux` and `wozka-linux-keyring`, then delete the machines, the worktree `.scratch/linux-trial/branch`, the local branch `linux-trial`, and the branch on GitHub if it was pushed. Done when `limactl list` names neither machine, `git worktree list` and `git branch` do not name `linux-trial`, `git ls-remote` does not name the branch, and `git status` shows changes only under `openspec/changes/linux-trial/`.

## Workflow follow-up

- Propose `linux-support` from the list, with the credential store as its first decision.
