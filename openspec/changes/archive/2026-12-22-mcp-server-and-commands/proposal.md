# Proposal

## Why

Work starts only from GitHub or Jira today, and the developer changes the configuration only by editing a file. Section 11 of `requirements.md` wants a CLI and an MCP server that can monitor the factory, start work on an issue, start and hand off a developer's spec, open a ticket's sandbox shell, and change configuration.

This is piece 21 of `docs/factory/build-plan.md`: "**MCP server and remaining CLI commands.** Start work on an issue, change configuration, and the MCP server's commands for a spec." An MCP server on the developer's machine also needs a limit: a Claude session that read a hostile text must not be able to open up the factory with it (red team finding 7).

## What Changes

- **`wozka start <issue or pull request>`** starts work on a GitHub issue, a pull request or a Jira issue, without a label or an assignee. It records the same trigger the poller would, and `wozka watch` does the rest. It writes nothing to GitHub or Jira.
- **`wozka status [ticket]`** shows the open tickets with their stage, last run, pause, waiting events, pull requests and usage, whether `wozka watch` runs, and which requests wait for the developer. `--json` for scripts.
- **`wozka config`** shows the configuration and changes it with `set`, `add` and `remove`. Every change is checked as `wozka watch` checks the file, shown as a difference, written in one step, and logged with its source. A person is looked up on GitHub, and in Jira when an address or account id is given, before they are added.
- **`wozka mcp`** is an MCP server on standard input and output, started by the developer's own Claude Code or Codex. It opens no port. Its tools read, start work, and start and hand off a spec directly.
- **Pending requests.** What would weaken the factory's protection, or destroy work, does not happen through the MCP server. It becomes a request that applies only after the developer confirms it in a terminal with `wozka requests confirm <id>`: a security setting, a repo approval, the end of a pause, and dropping a spec. `wozka watch` and `wozka status` name open requests.
- **Security settings need a terminal in the CLI too.** `wozka config` asks for `yes` at a terminal before it changes one, as `wozka approve` does.
- **No text of others through the MCP server.** Its answers hold keys, numbers, stages, names from the configuration and links. They never hold the title, text or comments of a ticket, so a ticket cannot speak to the developer's session through the factory.

Decided before this proposal:

| What | Where |
|---|---|
| The CLI and the MCP server can monitor, start work on an issue, start and hand off a spec, open a ticket's shell, and change configuration | Requirements, section 11 |
| The MCP server keeps every function. Reading and starting work act directly. Changes to security settings (allow lists, people who can start work, repo approvals, secret levels) wait until the developer confirms at the terminal or in a system dialog | Requirements, section 10; red team finding 7 |
| Every configuration change is logged with its source | Red team finding 7 |
| Approvals are asked for in the terminal | Requirements, section 13, item 15 |
| What the developer sets on their machine is never overridden by a repo | Requirements, section 10 |
| People are resolved when they are configured | Configuration, section 3 |

The proposal was asked for with `-y`, so no questions were put to the maintainer. These are decisions of the proposal, and the apply run takes them as written:

| Decision | Why |
|---|---|
| The MCP server speaks over standard input and output only | No port means no other program or web page can reach it, so it needs no key. The key and origin check that finding 7 asks for stay with the piece that first starts a server |
| Requests are confirmed in the terminal only, not in a system dialog and not through MCP's own question to the user (elicitation) | Section 10 allows either place, and the terminal is where approvals already are. Claude Code documents a hook that answers elicitations by itself, and the client reports the answer, so it shows no person |
| Every setting is a security setting, except `interval` and a project's `status` | The list in section 10 names kinds, not keys. `trigger`, `labels`, `triage`, `limits`, `parallel`, `author` and `jira` also decide who starts what, which workflow skips a spec, or what a loop may cost. A key added later is a security setting until someone decides otherwise |
| Ending a pause and dropping a spec through the MCP server are requests | The pause is what stops a loop, and "only the developer ends a pause" is a rule today. A drop deletes work that is nowhere else |
| At most 10 starts and handoffs an hour through the MCP server, and 10 open specs that are not handed over | The circuit breaker counts per ticket, so nothing else stops a misled session from starting work on every issue. The terminal has no such limit |
| The MCP server answers a shell request with the command to type | A tool call has no terminal. A tool that ran commands in the sandbox would give the session the ticket's secrets |
| Taking back an approval stays in the terminal | It is a change to repo approvals, and `wozka revoke` is there |
| `wozka start` vouches for the ticket as it stands, also through the MCP server | "Starting work acts directly" (section 10), and an authorized person's action vouches for the thread. The CLI shows the title first. The remaining risk is in `design.md` |
| `wozka start` refuses a ticket that has ended, one that is closed, and work of a repo that is not configured | A ticket is triggered once, as with the label. The configuration is the allow list of repos |
| Other places in the file and their comments stay as the developer wrote them. Comments inside the changed part are lost, and the shown difference says so | Bun reads YAML but does not keep comments |
| The factory refuses to write a `config.yaml` that is a link | Writing in one step would replace the link. Such a file is edited by hand |
| People are looked up but their ids are not stored | Where resolved ids are kept is open (configuration, section 10, item 6). `wozka watch` resolves them at each start, as today |
| No search for people by name | Two people can have the same display name (red team finding 5) |
| MCP answers leave out email addresses | They go to a model provider, and no tool needs them |
| No new dependency: the protocol is a small part of the program | The project has none at run time, and a server with tools only needs few messages |

Not decided here, and not built:

| What | Why |
|---|---|
| Stopping the factory from a ticket or pull request, and a command that cancels a run | Section 13, item 1 is open, and piece 21 does not name it |
| Web console | Section 13, item 14 is open |
| Secret levels and allow lists as configuration keys | Those settings do not exist yet. Their keys will count as security settings |
| Setting a ticket's status by hand, which piece 13 left here | It takes one click on the board or in Jira, and piece 21 does not name it |
| A story without spec approval, which piece 17 left here as an option | It would skip the approval gate, and nobody decided it |

### Requirements and findings covered

| Source | What this change implements | Tests | Not covered |
|---|---|---|---|
| Requirements, section 11 | Monitor, start, spec start and handoff, shell command, configuration, in CLI and MCP server | `test/status-cli.test.ts`, `test/start-work.test.ts`, `test/config-change.test.ts`, `test/mcp-tools.test.ts`, `e2e/mcp.test.ts` | The web console |
| Requirements, section 10, "Local control surfaces need a key" | Pending requests, confirmed in a terminal | Escape tests in `test/mcp-tools.test.ts` and `test/requests.test.ts` | The key on Archon's API: the factory starts no server |
| Red team finding 7 | The MCP server cannot widen lists, approve or confirm; a log of changes with their source | The same, and `test/config-change.test.ts` | A program that runs as the developer can edit the file or imitate a terminal |
| Red team finding 5 | A person is checked by login, exact address or id before being added | `test/config-change.test.ts` | Storing ids |

## Capabilities

### New Capabilities

- `mcp-server`: how the developer's AI tools reach the factory: the connection, the tools, what acts directly, and what an answer may hold
- `pending-requests`: requests that wait for the developer, and how they are confirmed, rejected and expire
- `configuration-changes`: `wozka config`: showing and changing the machine configuration, which settings need a confirmation, and the log
- `work-start`: `wozka start`: starting work on an issue or pull request from the developer's machine
- `factory-status`: `wozka status`: what the factory is doing

### Modified Capabilities

- `machine-configuration`: the factory may write the file, only for a change the developer asked for or that needs no confirmation; `interval` is at most one day (the user's decision of 2026-12-22)
- `github-events`: a trigger can also come from the developer's machine, and an event can say so
- `vouched-thread`: the record is also taken for a start from the developer's machine
- `circuit-breaker`: a pause can also end by a confirmed request
- `event-watch`: `wozka watch` names open requests; the interval is at most one day

## Impact

- **Code**: new commands in `src/cli/` (`start`, `status`, `config`, `requests`, `mcp`); new folders `src/control/` for what the CLI and the MCP server share and `src/mcp/` for the protocol; small changes in `src/cli/spec.ts`, `src/cli/approve.ts`, `src/state/events.ts` and `src/poller/watch.ts`.
- **State store**: one more step. An event can come by `mcp`, and a trigger by `terminal`. An older release refuses the store, as after earlier steps.
- **Factory folder**: `requests/`, `config-changes.jsonl` and `config.yaml.previous`, readable by the developer only.
- **Machine configuration**: no new keys.
- **GitHub and Jira**: reads only, with the tokens that are there. No new rights.
- **Archon and sandboxes**: no change.
- **Docs**: new `docs/mcp.md`; `README.md`, `docs/configuration.md`, `docs/poller.md`, `docs/state.md`, `docs/stories.md`, `docs/testing.md`, and the documents in `docs/factory/` that name piece 21.
