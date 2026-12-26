# Smoke test

Before a new version of the factory becomes active, it tests itself. The installed version downloads the new one, checks its hashes and then lets it run its own smoke test. Only when every check passes does the installed version switch.

The test uses scratch folders only. It calls no model, and can pass on a machine where nobody is signed in.

Two checks are about the providers that come with Archon, its parts that speak to an agent. `Claude provider` and `Codex provider` let Archon simulate a step of that agent, and fail when Archon refuses the provider, such as one of another version. The simulation starts neither agent. Both run on every machine, also on one that does not use Codex. No check installs or starts Codex in a sandbox.

One check creates a state store and reads back what it recorded. When the factory already has a store, the check does this on a copy of it: [state.md](state.md).

Two checks are about programs of this machine, which no release brings along. They plant in a worktree what an agent could plant there, and then use it as the factory does. They need no sandbox and no internet.

| Check of this machine | Passes when |
|---|---|
| `host git` | Creating, updating, committing in and removing a worktree runs none of the planted programs, also not one in a git repo in the folder of a submodule, listed for a [superproject](superprojects.md) or not. A commit holds what was changed and nothing else. First the check shows that plain git does run them. The settings that Archon passes on to git only have to stop a hook and a file-system monitor. [The git of a run](worktrees.md#the-git-of-a-run), which Archon calls, has to run none of them, and to give the same answers as the factory's own |
| `Git LFS` | A worktree holds the real content of an LFS file, a new one is uploaded with a push, and neither a planted program nor a planted address is used. Left out without a warning when there is no `git-lfs` |

A `git-lfs` that fails its check stops the update, also when none of your repos use LFS. Update it, or take it off your `PATH`.

Some checks run in a sandbox. When sbx is installed, its service is running and someone is signed in, the test makes one plain sandbox for them and removes it afterwards. Otherwise these checks are skipped, the installation or update goes on, and a warning names each of them with the reason. A check that ran and failed stops it.

| Check in a sandbox | Passes when |
|---|---|
| `sandbox isolation` | A file outside the folder of the sandbox cannot be read |
| `sandbox network` | `example.com` and the address `1.1.1.1` cannot be reached, through sbx's proxy or directly |
| `sandbox host access` | A server the check starts on this machine gets no request, through five names and addresses that lead there |
| `sandbox connectors` | `mcp-proxy.anthropic.com`, through which the claude.ai connectors work, cannot be reached |
| `sandbox SSH agent` | No SSH agent answers |

The sandbox is made with the defaults of every sandbox of the factory (`src/sandbox-defaults.ts`). When sbx makes it without the block for the network, it is not used, and `sandbox defaults` is reported as failed. A setting or rule of the machine that stands in the way of a default gives a warning and fails no check in this sandbox.

Two more checks use a sandbox made as for a ticket, from a small repo in the scratch folder. The plain sandbox is removed first, and this one has the same name, so an interrupted update leaves at most one. Claude Code is in its image, which the first check downloads when it is not there yet. They use no model.

| Check in the sandbox of a ticket | Passes when |
|---|---|
| `agent step` | What Archon starts in the place of Claude Code answers from that sandbox, with the version in `pins.json` |
| `ticket sandbox` | Claude's address and a package registry cannot be reached past sbx's proxy, and the registry accepts no `POST` and no `PUT`. A program with root changes the `.git` file of the worktree on your machine: the step fails, and the file is restored |

They are skipped with a warning too when the image cannot be downloaded, when nobody is signed in to Claude in sbx, or when a setting or rule of the machine keeps every sandbox for a ticket from starting. How these sandboxes work: [sandboxes.md](sandboxes.md).

## Add a check

The checks are the list `SMOKE_CHECKS` in `src/smoke-test.ts`. Add one when a part of the factory depends on something a new version could break. A check has a name, a time limit, and a function that throws when it fails. The message of the error is what the user sees, so include the output that explains it.

This check fails when Archon does not answer with a list of runs:

```ts
import type { SmokeCheck } from '../src/smoke-test.ts';

export const example: SmokeCheck = {
  name: 'run list',
  timeoutMs: 60_000,
  async run({ archon }) {
    const engine = await archon('home');
    const answer = await engine.json(['workflow', 'runs', '--all']);
    if (!Array.isArray(answer.runs)) {
      throw new Error(`Archon gave no list of runs: ${JSON.stringify(answer)}`);
    }
  },
};
```

What a check gets:

| Name | What it is |
|---|---|
| `manifest` | The versions this release should have |
| `release` | The folder of the release under test |
| `scratch` | A folder for this test only, removed afterwards |
| `backup` | On an update, a copy of the factory's Archon data. Use `applies` to leave a check out when there is none |
| `state` | A copy of the factory's state store, when it has one. A check may change it |
| `gitLfs` | The path of the user's `git-lfs`, when there is one |
| `signal` | Aborted when the time is up. Pass it to programs you start with `exec` |
| `archon(name)` | The Archon under test, with its data in the scratch folder `name` |
| `sandbox()` | The sandbox of the checks. Only for a check with `needsSandbox: true`. `folder` is the one folder it shares with the host, and `exec([...])` runs a program in it |
| `ticket()` | A ticket with its worktree and sandbox. Only for a check with `needsSandbox: 'ticket'`, which has to come after those with `true` |

Add a test to `test/smoke-test.test.ts` that shows the check can fail.

## What two versions agree on

An update is done by the old version and tested by the new one. They have to understand each other, also when several versions lie between them. Do not change these in a way an older factory cannot read:

- The names of the release files and the form of `checksums.txt` (`src/release.ts`).
- The folders inside the Archon package: `archon/archon`, `archon/plugins/` and `licenses/`.
- `wozka version --json`, with the manifest under `manifest`.
- `wozka smoke-test --scratch <folder> [--backup <folder>] [--state <file>] [--sbx <program> [--sandbox-name <name>]] [--git-lfs <program>]`. It exits with 0 when no check failed and prints `{"ok": true, "checks": [{"name": "...", "ok": true, "output": "..."}]}`. A check that did not run has `"ok": true` and the reason in `"skipped"`.
- `update.json` in the factory's folder (`src/journal.ts`), whose presence also tells every version not to change the form of the state store, and the reason of the factory's hold (`HOLD_REASON` in `src/transition.ts`), because the new version may have to finish what the old one began.
