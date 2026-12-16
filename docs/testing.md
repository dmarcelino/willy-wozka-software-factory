# Testing

There are three suites. They differ in what they need.

| Command | Folder | Needs | Runs in CI |
|---|---|---|---|
| `bun run test` | `test/` | Nothing but Bun | Yes |
| `bun run test:e2e` | `e2e/` | The Archon package: [releasing.md](releasing.md), "Build one locally" | Yes |
| `bun run test:sandbox` | `sandbox/` | sbx ready, and the files of a release | No |

A suite that cannot run fails and says what is missing. One test can be skipped, and is then reported: whether a sandbox gets the SSH agent of the developer can only be shown on a machine where sbx forwards it (`ssh.agentForwardingEnabled`, on by default).

## The sandbox suite

It needs a Mac with sbx installed, its service running (`sbx daemon start --detach`) and someone signed in (`sbx login`). Over SSH, macOS can keep the keychain closed in which sbx has its sign-in. Then the service does not start.

```bash
WOZKA_SANDBOX_RELEASE="$PWD/dist" bun run test:sandbox
```

`WOZKA_SANDBOX_RELEASE` is the full path of a folder with the files of a release. To run only the part that needs no release:

```bash
bun --no-env-file test --preload ./test/cleanup.ts ./sandbox/sbx.test.ts
```

The suite uses your own sbx. It makes sandboxes named `wozka-check-...`, removes only those, and changes no settings or rules. One test connects to `example.com` from a sandbox that is open for it, so it needs the internet. The image sbx downloads for them stays. When a sandbox could not be removed, the error shows the command that does it.

## Stand-ins

The unit tests use stand-ins for other programs: `test/stand-in-archon.sh` and `test/stand-in-sbx.sh`, with `curl` and `ssh-add` for inside its sandboxes, filled in by `test/stand-ins.ts`. A stand-in imitates only the calls the factory makes, and fails with the name of any other. There is none for GitHub yet, because nothing calls GitHub.

When the factory starts to use something new of sbx:

1. Add what you take for granted to `test/sbx-contract.ts`.
2. Run the sandbox suite. It shows whether the real sbx does that.
3. Add it to the stand-in, until the unit tests pass.

The stand-in for sbx isolates nothing. It runs commands on your machine.

## Add an escape test

An escape test shows that something in a sandbox cannot get out. Only a real sandbox can show that, so make it a check of the smoke test with `needsSandbox`: [smoke-test.md](smoke-test.md). It then runs in the sandbox suite, and on every installation and update where sbx is ready.

- Let the check also do what is allowed, in the same `exec` call, and let that call print the result of the attempt. Otherwise a sandbox in which nothing works passes, or an attempt that was never made.
- For a connection, take the network log of sbx as the evidence that the attempt was made and blocked. `expectBlocked` in `src/smoke-test.ts` does this.
- Show with the stand-in that the check can fail, and that it fails when the attempt was not made.
- Say in its name and message exactly what was tested. `sandbox isolation` tests that one file outside the folder cannot be read, and nothing more. `sandbox network` tries one site and one address, and no name lookups.
