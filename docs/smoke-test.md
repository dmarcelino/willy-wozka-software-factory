# Smoke test

Before a new version of the factory becomes active, it tests itself. The installed version downloads the new one, checks its hashes and then lets it run its own smoke test. Only when every check passes does the installed version switch.

The test uses scratch folders only. It calls no model, and can pass on a machine where nobody is signed in.

One check creates a state store and reads back what it recorded. When the factory already has a store, the check does this on a copy of it: [state.md](state.md).

Some checks run in a sandbox. When sbx is installed, its service is running and someone is signed in, the test makes one plain sandbox for them and removes it afterwards. Otherwise these checks are skipped, the installation or update goes on, and a warning names each of them with the reason. A check that ran and failed stops it.

| Check in a sandbox | Passes when |
|---|---|
| `sandbox isolation` | A file outside the folder of the sandbox cannot be read |
| `sandbox network` | `example.com` and the address `1.1.1.1` cannot be reached, through sbx's proxy or directly |
| `sandbox host access` | A server the check starts on this machine gets no request, through five names and addresses that lead there |
| `sandbox connectors` | `mcp-proxy.anthropic.com`, through which the claude.ai connectors work, cannot be reached |
| `sandbox SSH agent` | No SSH agent answers |

The sandbox is made with the defaults of every sandbox of the factory (`src/sandbox-defaults.ts`). When sbx makes it without the block for the network, it is not used, and `sandbox defaults` is reported as failed. A setting or rule of the machine that stands in the way of a default gives a warning and fails no check.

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
| `signal` | Aborted when the time is up. Pass it to programs you start with `exec` |
| `archon(name)` | The Archon under test, with its data in the scratch folder `name` |
| `sandbox()` | The sandbox of the checks. Only for a check with `needsSandbox: true`. `folder` is the one folder it shares with the host, and `exec([...])` runs a program in it |

Add a test to `test/smoke-test.test.ts` that shows the check can fail.

## What two versions agree on

An update is done by the old version and tested by the new one. They have to understand each other, also when several versions lie between them. Do not change these in a way an older factory cannot read:

- The names of the release files and the form of `checksums.txt` (`src/release.ts`).
- The folders inside the Archon package: `archon/archon`, `archon/plugins/` and `licenses/`.
- `wozka version --json`, with the manifest under `manifest`.
- `wozka smoke-test --scratch <folder> [--backup <folder>] [--state <file>] [--sbx <program> [--sandbox-name <name>]]`. It exits with 0 when no check failed and prints `{"ok": true, "checks": [{"name": "...", "ok": true, "output": "..."}]}`. A check that did not run has `"ok": true` and the reason in `"skipped"`.
- `update.json` in the factory's folder (`src/journal.ts`), whose presence also tells every version not to change the form of the state store, and the reason of the factory's hold (`HOLD_REASON` in `src/transition.ts`), because the new version may have to finish what the old one began.
