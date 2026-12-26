# Using the factory from an AI tool

`wozka mcp` is an MCP server for the AI tools on your machine, such as Claude Code and Codex. With it a session can see what the factory does, start work on a ticket, and start a spec and hand it over. What protects the factory it can only ask for: you decide in your terminal, with [`wozka requests`](#requests).

The AI tool starts the server itself and speaks to it over standard input and output. The server opens no port. The code is in `src/mcp/` and `src/cli/mcp.ts`.

## Adding it

To Claude Code, for all your projects:

```sh
claude mcp add --scope user wozka -- wozka mcp
```

To Codex:

```sh
codex mcp add wozka -- wozka mcp
```

`wozka` has to be on the `PATH` of the AI tool. When it is not, write the whole path to the program in its place. When you run `wozka mcp` in a terminal yourself, it ends and shows these two commands.

**Another factory folder.** Codex gives a server only a few variables of your environment, and `WOZKA_HOME` is not one of them (seen with Codex 0.179.0). When your factory is not in `~/.wozka`, name it:

```sh
codex mcp add wozka --env WOZKA_HOME=/path/to/factory -- wozka mcp
```

Claude Code passes your environment on (seen with Claude Code 2.1.355).

**The time limit of Codex.** Codex ends a tool call after a time, and then cancels it. Starting a spec makes a worktree and a sandbox, which can take minutes. A cancelled start is undone, and its name is then used up. Give the server more time in `~/.codex/config.toml`:

```toml
[mcp_servers.wozka]
command = "wozka"
args = ["mcp"]
tool_timeout_sec = 1200
```

## The tools

| Tool | Does | Kind |
|---|---|---|
| `status` | Shows what `wozka status --json` shows: the factory, or one ticket | reads |
| `configuration` | Shows the settings, people by their GitHub login. Without email addresses, and without the `fields` of required tickets | reads |
| `approvals` | Lists what you approved per repo: the kind, the date and a fingerprint | reads |
| `shell_command` | Gives the `wozka shell` command for a ticket. You run it yourself: the tool starts nothing | reads |
| `start_work` | Starts work on an issue or a pull request, as [`wozka start`](poller.md#started-from-your-machine) does | acts |
| `start_spec` | Starts a spec, as [`wozka spec start`](stories.md#from-the-terminal) does, and gives its folder | acts |
| `hand_off_spec` | Hands a spec over, as `wozka spec hand-off` does | acts |
| `change_configuration` | Changes a setting. `interval`, `status.started` and `status.review` change at once. Every other setting becomes a request | acts or asks |
| `request_approval` | Asks you to approve the files of a repo that can act on this machine | asks |
| `request_resume` | Asks you to end the pause of a ticket | asks |
| `request_spec_drop` | Asks you to end a spec and remove its worktree, sandbox and branch | asks |

A tool that acts follows the rules of its command and refuses what the command refuses. A tool that asks changes nothing: it leaves a request and answers with the command that confirms it.

The folder of a spec is outside your project, so your AI tool can ask you before it writes there.

## Requests

```sh
wozka requests
wozka requests confirm k7m2xq
wozka requests reject k7m2xq
```

`wozka requests` lists what waits, how old it is, and which program says that it asked. Nobody checks that name. `wozka status` and `wozka watch` name the open requests too.

- **`confirm`** shows exactly what will change, worked out from what is there now, and asks. Only the answer `yes`, typed in a terminal after the question, applies it. When the request or what it changes is not the same any more after your answer, nothing is applied. No option skips the question, and no tool of the server confirms a request.
- **`reject`** removes the request and changes nothing else. It needs no terminal.

A request holds only what is asked for, and no reason or message to you. The same wish asked again is the same request. At most 20 requests wait at a time, and each ends after 7 days.

## What an answer holds

An answer never holds the title, text or comments of a ticket, the text of a review, or the content of a repo's files. Anybody can write those, and a session that reads them could take them for instructions. When GitHub, Jira or git refuses something, the answer names what was tried and the status code, not their message. Run the command in a terminal to see that.

Names do appear, such as those of repos, labels, statuses and workflows. Characters in them that cannot be seen are shown as codes.

Of your Claude plan, `status` gives percentages, times, your budget and counts of runs and tokens. It gives no plan, name or amount of money (`test/mcp-tools.test.ts`).

## Limits

At most 10 starts of work and handoffs in an hour come through the server, for all sessions together. No spec can be started there while 10 of your specs are open and not handed over. Your terminal has no such limit.

## When the AI tool goes away

The server ends when the AI tool closes it. A spec that is being started or handed over then goes on to its end, because it runs as a program of its own. `wozka status` shows it afterwards. The tests end the client during a start (`test/mcp-tools.test.ts`); for a handoff nobody tried it, and it runs in the same way.

After an update of the factory, restart the AI tool: a server that still runs is of the old release, and says so when it can no longer read the factory's records.

A call that you cancel is different: the start stops and cleans up, as after Ctrl-C.

## Making Claude Code ask first

The server tells your AI tool which tools only read. Whether it asks you before the others is up to that tool and your settings. To make Claude Code always ask before a tool that acts, add this to `~/.claude/settings.json`:

```json
{
  "permissions": {
    "ask": [
      "mcp__wozka__start_work",
      "mcp__wozka__start_spec",
      "mcp__wozka__hand_off_spec",
      "mcp__wozka__change_configuration"
    ]
  }
}
```

The names begin with the name you gave the server, here `wozka`. An `ask` rule wins over an `allow` rule. How these rules work: [Claude Code's documentation](https://code.claude.com/docs/en/permissions) (read on 22 December 2026, not tried here).

## What this does not protect from

The server protects from a session that was misled and that reaches the factory only through these tools. It does not protect from these:

- **A session that can run commands.** It can run `wozka` like you do. Without a terminal, `wozka approve`, `wozka requests confirm` and a change of a security setting are refused. Other commands ask nothing, among them `wozka start`, `wozka resume` and `wozka spec drop`. The limits on starts do not count for them either.
- **A program with your rights.** It can edit `config.yaml` itself, or imitate a terminal and answer `yes`. The question is a hurdle and no proof of a person. A change in the file shows in [the log](configuration.md#changing-it-with-wozka-config) as made outside the factory's commands, but whoever can change the file can change the log.
- **Work that should not have started.** `start_work` begins at once, on any open issue or pull request of your configured projects, and vouches for its text as it is at that moment. A misled session can start one that you would not have.
- **What a session reads elsewhere.** The server gives no text of a ticket, but a session can read it with another tool.
- **Confirming without reading.** What you answer `yes` to is applied.

## Tests

`test/mcp-protocol.test.ts` tests the protocol, `test/mcp-tools.test.ts` the tools and the attempts to get past them, and `test/requests.test.ts` the requests. `test/mcp-docs.test.ts` compares the table and the commands on this page with the server. Which tests use the real Claude Code and Codex: [testing.md](testing.md).
