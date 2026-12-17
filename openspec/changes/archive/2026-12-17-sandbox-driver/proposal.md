# Proposal

## Why

Agents have to build, test and change code without being able to reach the developer's machine, accounts or other tickets. The worktree exists (piece 6) and so do the defaults of a sandbox (piece 4), but nothing puts an agent in one yet. Without this piece no agent step may run.

This is piece 7 of `docs/factory/build-plan.md`.

## What Changes

- **One sandbox per ticket.** Made together with the worktree, stopped whenever no agent works in it, started again for the next step, and removed before the worktree is.
- **Agent steps run in it.** Archon starts a program of the factory in the place of Claude Code. That program runs Claude Code in the ticket's sandbox, and records the tokens it used.
- **The host never shares the worktree with a running agent.** After each step the sandbox is stopped and the worktree's `.git` file is checked and restored, before anything on the host uses the folder.
- **A list of sites instead of one block for everything.** A sandbox reaches Claude, the official package registries of its stacks for reading only, and what the developer approved for the repo. Nothing else, whatever the machine or the sandbox's kit allows.
- **Checked at every start.** Before an agent runs, the factory reads the rules in force and tries a blocked site, the connectors and the host from inside. If one gets through, the step does not run.
- **Presets** for Node, Java, Python and Bun: the tools, in the versions the repo asks for, and the registries.
- **`.wozka/sandbox.yaml`:** a repo can ask for more sites and tools. It counts only once the developer has approved exactly that content.
- **Two opt-in kinds of secrets for tests:** one that sbx's proxy adds to requests on their way out, and one that is passed into the sandbox.
- **A light sandbox for triage**, with a read-only copy of the base branch and no site but Claude.
- **`wozka shell <ticket>`** opens a shell in a ticket's sandbox, with ports of the application on `localhost` when asked.
- **A sweeper** stops and removes what a crash or a cancelled run left behind.

Decided by the maintainer on 17 December 2026:

| Question | Decision |
|---|---|
| The name and form of the file in which a repo asks for more (configuration, section 10, point 2) | `.wozka/sandbox.yaml` |
| Which stacks get a preset | Node, Java, Python and Bun |
| An agent with root can get past the hidden `.git` file | It keeps root and Docker. The sandbox is stopped after each step, and the file is checked and restored |
| A shell and a run want the same sandbox | The run goes first: no shell opens while an agent works, and a run closes an open one |

Out of scope:

| What | Piece |
|---|---|
| The command that approves `.wozka/sandbox.yaml`. Until then a repo that has the file gets no sandbox | 8 |
| Where secrets and other settings of a project are configured, and the warning when the second kind of secret is switched on. Here the caller passes their names | The piece that brings the machine configuration |
| Scanning outgoing text and diffs for secrets, and links that leave the worktree | 9 |
| Starting runs, the limit on tickets in parallel, and when the sweeper runs | 10 and 12 |
| The workflows, triage included | 14 to 19 |
| Several repos in one sandbox | 22 |
| The usage budget, and pausing at a limit | 25 |
| Codex | 26 |

### Requirements and findings covered

Tests in `sandbox/` use the real sbx. The others use stand-ins, and run on any Mac.

| Source | What this change implements | Tests | Not covered |
|---|---|---|---|
| Requirements, section 7 | "When they are created", "Sandbox", "Reaching a ticket's code", "Toolchain and network", and levels 3 and 4 of "Secrets for builds and tests". Of "Claude sign-in" only: it uses the sign-in stored in sbx, and records tokens | `test/ticket-sandbox.test.ts`, `test/shell.test.ts`, `test/presets.test.ts` and "tokens" in `test/agent-step.test.ts`. `sandbox/ticket.test.ts`, `sandbox/tools.test.ts`, `sandbox/shell.test.ts` | Who calls it when: there are no workflows yet (pieces 14 to 19) |
| Requirements, section 10, "Workers know and hold no more than they need" | No tracker or GitHub token in a sandbox | "passes in only what the factory names" in `test/agent-step.test.ts`, "credentials that the developer stored in sbx" in `test/sbx-driver.test.ts`, "sites" in `sandbox/ticket.test.ts` | A real GitHub token in sbx. It was tried by hand with a made-up one, for one sandbox |
| Requirements, section 10, "Ways out of the sandbox are closed" | Reading only for registries, the developer's credential in place of any other for Claude, and the test at every start. Not what the host posts (piece 9) | "sites" in `sandbox/ticket.test.ts`, with a control that each attempt gets through without its rule. `test/sites.test.ts`, and "the list of sites" and "the test at every start" in `test/sbx-driver.test.ts` | Two known gaps for registries: what a request for reading holds, and a method sbx has no name for where the machine's rules allow the registry |
| Requirements, section 10, "Host commands never trust the worktree" | The hidden `.git` file and its fallback. Both open questions about it are answered in `design.md` | "the host" in `sandbox/ticket.test.ts`, with a control that git runs what is planted without the check. `test/git-file.test.ts`, "the host's .git file" in `test/ticket-sandbox.test.ts`, `e2e/agent-step.test.ts`, and the smoke check `ticket sandbox` | Links that leave the worktree (piece 9) |
| Requirements, section 10, last point | The sweeper | "the sweeper" in `test/ticket-sandbox.test.ts` | When it runs (pieces 10 and 12) |
| Configuration, section 5 | All of it, except the command to approve | `test/presets.test.ts`, "tools" and "a repo that asks for more" in `test/ticket-sandbox.test.ts`, `sandbox/tools.test.ts` | Credentials for a private registry come from the machine configuration, which a later piece brings |
| Red team finding 2 | The part about the `.git` file | As for "Host commands never trust the worktree" | Links and `.gitmodules` (pieces 9 and 22) |
| Red team finding 6 | Registries and Claude's address, for connections. Name lookups stay the known gap | As for "Ways out of the sandbox are closed" | Name lookups, and what the host posts (piece 9) |
| Red team finding 13 | Only: the first kind of secret can be limited to reading | "secrets" in `sandbox/ticket.test.ts`: the value is used for reading, and sending is blocked | Limits by path |
| Red team finding 18 | The check at each start | "the test at every start" in `test/sbx-driver.test.ts`, and "when an attempt to leave the list gets through, nothing runs" in `test/ticket-sandbox.test.ts` | Who made a commit (piece 9) |
| Build plan, piece 7 | All of it, with what it takes over from piece 4 | All of the above. `test/agent-step.test.ts` and `sandbox/agent-step.test.ts` for connectors that are off inside Claude Code | |

## Capabilities

### New Capabilities

- `ticket-sandbox`: the life of a ticket's sandbox and of the light one for triage, what keeps it apart from work on the host, and what happens to leftovers.
- `sandbox-sites`: which sites a program in a sandbox can reach, for what, and how that is checked at every start.
- `sandbox-toolchain`: the presets, the versions of tools, and what a repo can ask for in `.wozka/sandbox.yaml`.
- `test-secrets`: the two opt-in kinds of secrets a sandbox can use for tests.
- `agent-step`: how a step of a workflow runs Claude Code in the right sandbox.
- `ticket-shell`: the command that opens a shell in a ticket's sandbox.

### Modified Capabilities

- `sandbox-defaults`: "no network" becomes "no network, except for the sites on the sandbox's list".
- `engine-environment`: the Claude Code that Archon starts is the factory's program, which a settings file cannot replace.
- `factory-update`: the smoke test also covers what this change adds and can be tried without a model.
- `test-harness`: a test that uses a model runs only when the developer asks for it.

## Impact

- **Code.** New: `src/sandbox/`, `src/keychain.ts`, `src/cli/shell.ts` and an internal command for agent steps. Changed: `src/sandbox-defaults.ts`, `src/check-sandbox.ts`, `src/sbx.ts` and `src/exec.ts` (input and output that keep flowing), `src/archon.ts`, `src/layout.ts`, `src/git.ts` and `src/worktree/` (a folder with the files of a commit for triage), `src/state/` (one step and one file), `src/smoke-test.ts`, `src/transition.ts` and `pins.json`.
- **What is pinned.** The sandbox image with Claude Code, by digest, and `mise`, which installs the tools, by version and SHA-256. Tools themselves come in the version the repo asks for.
- **Developer's machine.** Sandboxes named `wozka-...` appear in `sbx ls`. No rule, setting or secret that holds for all sandboxes changes. The factory uses the Claude sign-in that is stored in sbx.
- **The network.** Making a sandbox downloads tools from their makers' sites. Agent steps use the developer's Claude plan.
- **Dependencies.** None added to the factory's own code. `mise` (MIT) runs only inside sandboxes and is not part of a release.
- **Docs.** A new `docs/sandboxes.md`. `docs/worktrees.md`, `docs/state.md`, `docs/smoke-test.md`, `docs/testing.md` and the README. The decisions and findings also go into the design docs, which are kept outside the public repo.
