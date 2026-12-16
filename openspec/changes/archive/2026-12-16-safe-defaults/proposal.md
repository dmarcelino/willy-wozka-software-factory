# Proposal

## Why

The factory is to be safe without any setup: a sandbox reaches nothing it was not given, and nothing on the developer's machine listens to the network. sbx and Archon do not start out that way. sbx forwards the SSH agent, sends telemetry and applies the machine's own network rules to every sandbox. Archon's API listens on all network interfaces and asks for no sign-in. Later pieces start real sandboxes and runs, so these defaults have to exist first.

This is piece 4 of `docs/factory/build-plan.md`.

## What Changes

- **One place for a sandbox's defaults.** It decides how every sandbox of the factory is made: no network, nothing of the host reachable, no claude.ai connectors or other MCP servers, no SSH agent.
- **Sites the machine allows are closed again.** What the developer allowed for all their sandboxes is blocked for each factory sandbox.
- **The gap that stays is shown.** A block does not stop the lookup of a name that the developer's own rules allow. When those rules allow every site, no sandbox for a ticket may start. For other wildcards there is a warning.
- **The factory never changes sbx for the whole machine.** Where only a machine-wide setting would do, it names the setting and shows the command. No sandbox for a ticket may start until that is solved.
- **sbx's telemetry off.** Every call the factory makes to sbx opts out. The telemetry of sbx's service is a machine-wide setting, so the previous rule applies to it.
- **Archon's API on this machine only.** Every Archon the factory starts is told to listen on the loopback address. A settings file in Archon's data folder cannot undo this or the other settings of the factory.
- **An escape test for each default**, in the smoke test of every installation and update.

Decided by the maintainer on 16 December 2026:

| Question | Decision |
|---|---|
| Machine-wide sbx settings | The factory never changes them |
| Sites the machine's own rules allow | Blocked for each factory sandbox |
| Name lookups, which a block does not stop | Only a rule that allows every site stops the sandboxes for tickets. Other wildcards give a warning |
| What the factory may ask of a machine's network rules | Never more than Docker's "Balanced" policy. The sandboxes of the factory still start with everything blocked |
| A list of sites a sandbox may reach | Not in this change. Piece 7 builds it with its first sites |

Out of scope:

- The sandboxes for tickets and triage, and the check at each of their starts (piece 7). They use what this change builds.
- A list of sites a sandbox may reach, and what goes on it: the model provider, presets per stack, registries that accept only reads, and replacing a provider credential sent from inside (piece 7).
- The key and the origin check for Archon's API (requirements section 10). Nothing starts that API yet, and the packaged Archon does not contain it. The piece that first starts it brings both.
- A command that shows the state of the defaults.

### Requirements and findings covered

| Source | What this change implements |
|---|---|
| Requirements, section 10, "Sandbox defaults" | All of it, for every sandbox made through the new place |
| Requirements, section 10, "Ways out of the sandbox are closed" | Only: the host's own address is blocked |
| Requirements, section 10, "Host defaults" | Archon's API on localhost, and sbx's telemetry off. Archon's telemetry is already off |
| Red team finding 6 | Deny-all egress that holds for connections whatever the machine allows. Name lookups are the gap described above. Its other parts come with pieces 7 and 9 |
| Red team finding 7 | Archon's API on localhost, and no way from a sandbox to the host |
| Red team finding 18 | The defaults are tested at each installation and update. The check at each sandbox start comes with piece 7 |
| Build plan, piece 4 | All of it |

## Capabilities

### New Capabilities

- `sandbox-defaults`: what a sandbox made by the factory can and cannot reach before anything is configured, and what happens when the machine does not allow that to be guaranteed.

### Modified Capabilities

- `engine-environment`: Archon listens on this machine only, and a settings file in its data folder cannot override what the factory sets.
- `factory-update`: the smoke test covers the sandbox defaults.

## Impact

- **Code.** A new module for the defaults, used by the sandbox of the smoke test (`src/check-sandbox.ts`). New checks in `src/smoke-test.ts`. Archon's environment in `src/archon.ts`. The calls to sbx in `src/sbx.ts`.
- **Tests.** The stand-in for sbx and the tests it shares with the real sbx learn the calls for rules and settings. The end-to-end tests start Archon's real server.
- **Developer's machine.** Nothing changes for their own sandboxes. Someone whose sbx sends telemetry or allows all traffic sees a warning when installing or updating, with the command that solves it. Those commands also affect their own sandboxes, and the warning says so. Someone with other wildcard rules sees a warning that asks for nothing.
- **Dependencies.** None added.
- **Docs.** The README, `docs/testing.md` and `docs/smoke-test.md`. The decisions and what was found about Archon also go into the design docs, which are kept outside the public repo.
