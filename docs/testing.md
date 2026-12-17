# Testing

There are three suites. They differ in what they need.

| Command | Folder | Needs | Runs in CI |
|---|---|---|---|
| `bun run test` | `test/` | Bun and the git of macOS. `git-lfs` for some tests | Yes |
| `bun run test:e2e` | `e2e/` | The Archon package: [releasing.md](releasing.md), "Build one locally" | Yes |
| `bun run test:sandbox` | `sandbox/` | sbx ready, and the files of a release | No |

A suite that cannot run fails and says what is missing. Some tests can be skipped, and are then reported:

- The tests of Git LFS, when there is no `git-lfs` on your `PATH`: those in `test/git.test.ts`, `test/clone.test.ts`, `test/worktree.test.ts` and `test/smoke-test.test.ts` under a name with "LFS". In CI they fail instead.
- Whether a sandbox gets the SSH agent of the developer can only be shown on a machine where sbx forwards it (`ssh.agentForwardingEnabled`, on by default).

## The sandbox suite

It needs a Mac with sbx installed, its service running (`sbx daemon start --detach`) and someone signed in (`sbx login`). Over SSH, macOS can keep the keychain closed in which sbx has its sign-in. Then the service does not start.

```bash
WOZKA_SANDBOX_RELEASE="$PWD/dist" bun run test:sandbox
```

`WOZKA_SANDBOX_RELEASE` is the full path of a folder with the files of a release. Only `release.test.ts` needs it. To run another part alone:

```bash
bun --no-env-file test --preload ./test/cleanup.ts ./sandbox/ticket.test.ts
```

| File | Tries |
|---|---|
| `sbx.test.ts` | What the factory takes for granted about sbx |
| `ticket.test.ts` | What a program in the sandbox of a ticket can and cannot do |
| `tools.test.ts` | Each package manager, with only its registries open. Takes a few minutes |
| `agent-step.test.ts` | Claude Code in a sandbox, started as Archon does it |
| `shell.test.ts` | `wozka shell` with an application |

The suite uses your own sbx, with someone signed in to Claude there (`sbx run claude`, once). It makes sandboxes named `wozka-check-...` and ones of factories in temporary folders, removes only those, and changes no settings or rules that hold for other sandboxes. It connects to a few public sites, so it needs the internet. The image sbx downloads for them stays. When a sandbox could not be removed, the error shows the command that does it.

### Tests with a model

They use your Claude plan, so they only run when you ask for them, and are reported as skipped otherwise:

```bash
WOZKA_TEST_MODEL=1 bun --no-env-file test --preload ./test/cleanup.ts ./sandbox/agent-step.test.ts
```

Two short conversations with the smallest model, of at most four turns each. They show that an agent can run a command without the mode that skips permission checks, gets no connectors of your account, and continues a conversation.

## Stand-ins

The unit tests use stand-ins for other programs: `test/stand-in-archon.sh` and `test/stand-in-sbx.ts`, which also takes the place of `curl` and `ssh-add` inside its sandboxes, and `test/stand-in-claude.py`. `test/stand-ins.ts` sets them up. A stand-in imitates only the calls the factory makes, and fails with the name of any other. There is none for git: the tests use the real one, with repos on this machine in the place of GitHub (`test/git-repos.ts`) and a small LFS server (`test/lfs-server.ts`). There is none for GitHub's API yet, because nothing calls it.

When the factory starts to use something new of sbx:

1. Add what you take for granted to `test/sbx-contract.ts`.
2. Run the sandbox suite. It shows whether the real sbx does that.
3. Add it to the stand-in, until the unit tests pass.

The stand-in for sbx isolates nothing. It runs commands on your machine.

## Add an escape test

An escape test shows that an agent cannot get out. There are two kinds.

**A program on the host that meets files of an agent**, such as git in a worktree. It needs no sandbox: plant the files, let the factory do its work, and look whether a planted program ran. Show in the same test that it does run without the protection. `test/worktree.test.ts` has examples. When the program comes with the machine and not with the release, add a check to the smoke test too, as `src/worktree/smoke-checks.ts` does.

**A program in a sandbox that tries to get out.** Only a real sandbox can show that, so make it a check of the smoke test with `needsSandbox`: [smoke-test.md](smoke-test.md). It then runs in the sandbox suite, and on every installation and update where sbx is ready.

- Let the check also do what is allowed, in the same `exec` call, and let that call print the result of the attempt. Otherwise a sandbox in which nothing works passes, or an attempt that was never made.
- For a connection, take the network log of sbx as the evidence that the attempt was made and blocked. `expectBlocked` in `src/expect-blocked.ts` does this.
- Show with the stand-in that the check can fail, and that it fails when the attempt was not made.
- Say in its name and message exactly what was tested. `sandbox isolation` tests that one file outside the folder cannot be read, and nothing more. `sandbox network` tries one site and one address, and no name lookups.
