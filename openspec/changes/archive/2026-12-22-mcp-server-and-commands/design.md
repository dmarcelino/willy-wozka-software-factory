# Design

## Context

See `proposal.md` for why, and the specs for what. What the design builds on:

| What | What it does today |
|---|---|
| `src/cli/command.ts`, `src/cli.ts` | A command is a declaration with a `run` that writes with `out` and `err` and returns an exit code. Help and usage errors come from the declaration |
| `src/cli/spec.ts` | `start`, `hand-off` and `drop`, each with `--json`. A handoff records an event `handed-over` that came by `terminal`. Stopping a start removes the worktree and sandbox again, which takes time |
| `src/cli/approve.ts` | Needs a terminal, shows files, throws away what was typed ahead, and takes only `yes` |
| `src/config/machine.ts` | Reads and checks `config.yaml` (`checkConfig`). `wozka watch` reads `projects`, `trigger`, `labels`, `interval` and `people` at its start only; `limits`, `parallel`, `author`, `status` and `triage` at each use |
| `src/state/events.ts` | An event is recorded once by tracker and key. The poller's trigger has the key `trigger-<id of the issue>`. `terminal` is allowed only for `handed-over` |
| `src/poller/read.ts`, `src/poller/jira/thread.ts` | At each pass, the record of every open ticket is taken for its last vouching event, also when another process recorded that event. No run starts while a record waits |
| `src/state/store.ts` | A list of steps that only grows. The store holds no text |

Read on 22 December 2026, from the MCP specification and the documentation of Claude Code and Codex:

- Revision 2026-07-28 of MCP has no handshake. Each request carries its version and the client's capabilities in `_meta`, and a server must answer `server/discover`. A server may also serve clients that open with `initialize`, chosen by how the client opens. On standard input and output a message is one line of JSON, and the server writes nothing else there.
- Claude Code 2.1.323 and later asks a local server for 2026-07-28 and falls back to the handshake. It ends a server with SIGINT, SIGTERM after 100 ms and SIGKILL after another 400 ms.
- Claude Code has a hook that answers elicitations without showing them.
- We found nothing certain in either documentation on the environment and working folder a local server gets, except that Claude Code sets `CLAUDE_PROJECT_DIR`. Codex's documentation gives 60 seconds as its limit for a tool call unless configured otherwise. Tasks 1.1 and 1.2 try this.

Tried with Bun 1.4.5: `Bun.YAML` reads and writes, its output reads back to the same value, and it drops comments. It takes a key that is there twice without an error, the last one winning.

## Goals / Non-Goals

**Goals:**

- One implementation per action, for the CLI and the MCP server.
- The line between "acts directly" and "waits for the developer" is in one place, and what nobody classified waits.
- Nothing on the MCP path can confirm.

**Non-Goals:**

- Protection from a program that runs as the developer. It can write `config.yaml` or imitate a terminal. The protection is for a session that reaches the factory only through the MCP server, or runs commands without a terminal. The docs say this.
- Resources, prompts, subscriptions, sampling and tasks of MCP.

## Decisions

### D1. Shared actions in `src/control/`

`src/control/` holds functions that take plain values and return plain results: `status.ts`, `start.ts`, `config-change.ts`, `requests.ts`. The commands in `src/cli/` and the tools in `src/mcp/tools.ts` only translate. Each action takes a `Source`: `{ via: 'terminal' }` or `{ via: 'mcp', client }`, where `client` is what the client calls itself, made visible, on one line and cut at 100 characters. It is shown as a claim ("says it is").

*Alternative: the tools run the CLI and read its text.* Not taken: a text is no contract, and what waits for the developer differs between the two.

### D2. The two spec tools run the command as a process of its own

`start_spec` and `hand_off_spec` start `wozka spec … --json` as a detached process and read its JSON. When the client ends the server, the process goes on, so no half-made worktree or sandbox stays behind after the 500 ms that Claude Code gives. A cancelled call sends SIGTERM to that process, which cleans up as after Ctrl-C.

The process learns its source from `WOZKA_SOURCE` and `WOZKA_CLIENT` in its environment, as host steps learn their author. They only take rights away: the event says `mcp`, the limit of D8 holds, and errors follow D6.

*Alternative: run them in the server.* Not taken: a SIGKILL would leave a ticket whose name is used up, and a sandbox.

### D3. The protocol, written by hand

`src/mcp/protocol.ts` reads lines and answers. It knows `server/discover`, `tools/list`, `tools/call`, `notifications/cancelled`, and for older clients `initialize`, `notifications/initialized` and `ping`.

- A request with `io.modelcontextprotocol/protocolVersion` in `_meta` is served by itself. An `initialize` opens the older way for the process: the answer names the client's version when it is 2025-11-25 or 2025-06-18, and 2025-11-25 otherwise.
- An unknown version gets `-32022` with the known ones. A missing `_meta` without a handshake gets `-32602`, an unknown method `-32601`, a line that is no JSON `-32700`. A JSON list of messages is refused.
- Results of the new revision carry `resultType`, and `server/discover` and `tools/list` also `ttlMs` and `cacheScope: "private"`.
- Unknown tools are protocol errors. Wrong arguments and refusals are results with `isError`, so that the model reads them. Arguments are checked by hand against the same declaration that gives the input schema, and unknown ones are refused.
- Results hold `structuredContent` and the same JSON as text.
- A line over 1 MB ends the server with an error on standard error.
- Reading calls run side by side, acting calls one after the other.

*Alternative: the official SDK.* Not taken: it would be the first dependency at run time, for a handful of messages. If the trial with the real clients shows that this is more work than it looks, the SDK is the fallback within the same specs, recorded as a deviation.

*Alternative: only one of the two generations.* Not taken: which one Codex speaks is not confirmed, and older Claude Code versions use the handshake.

### D4. The tools

| Tool | Does | Kind |
|---|---|---|
| `status` | The factory, or one ticket; open requests | reads |
| `configuration` | The settings, without email addresses | reads |
| `approvals` | What is approved per repo: kind, date, fingerprint | reads |
| `shell_command` | The command that opens a ticket's shell | reads |
| `start_work` | `wozka start` | acts |
| `start_spec`, `hand_off_spec` | `wozka spec start` and `hand-off` | acts |
| `change_configuration` | `set`, `add` or `remove`; direct for `interval` and `status`, else a request | acts or asks |
| `request_approval`, `request_resume`, `request_spec_drop` | A request | asks |

Reading tools have `readOnlyHint: true`. `start_work`, `start_spec` and `hand_off_spec` have `readOnlyHint: false` and `openWorldHint: true`. Clients use these for display and for their own rules; the factory relies on none of them. `docs/mcp.md` shows how to make Claude Code ask before an acting tool.

A test goes over every tool with every argument filled with the id of an open request, and expects the request to be open afterwards.

*Alternative: mark acting tools with Claude Code's `anthropic/requiresUserInteraction`.* Not taken: section 10 says that starting work acts directly, and it would make them fail in `claude -p`.

### D5. Requests are files

A request is `requests/<id>.json` in the factory's folder, mode 0600, made with an exclusive create. The id is six random letters and digits without look-alikes. It holds `version`, `id`, `kind` (`config`, `approve`, `resume`, `drop`), `createdAt`, `source` and the plain arguments of the action. Files, because a configuration value can be a name or an address, and the state store holds no text.

- The same kind with the same arguments gives the request that is there.
- The count of 20, the expiry and the creation are done under a lock `requests.lock`. Expired files are removed then, and not listed.
- A file of another owner, writable by others, a link, or one that does not fit its form is listed as unreadable and never confirmed.
- Arguments are checked when asked, as the command would, without network calls. No free text is taken.

`wozka requests confirm` holds the file's bytes from the first read, shows, asks, and reads them again before it applies:

| Kind | Shows | Applies |
|---|---|---|
| `config` | The difference to the file as it is now, and whom it looked up | D7, with the bytes that were shown |
| `approve` | What `wozka approve` shows | The approval of exactly that content |
| `resume` | The pause, its reason and the counts | `resume` of `src/state/breaker.ts` |
| `drop` | The folder and how many files changed in it | `drop` of `src/cli/spec.ts` |

The question, the discarding of what was typed ahead and the margins move from `approve.ts` and `guard/request.ts` to `src/cli/ask.ts`, and are used by `approve`, `config` and `requests`.

*Alternative: a table in the state store with only fingerprints.* Not taken: then the content would have to live elsewhere anyway.

### D6. What an answer of the server may hold

Results are built field by field from the factory's own records, never by passing on an object from GitHub or Jira. Errors are of two kinds: those whose text the factory wrote, which pass through `visible` and are cut at 2,000 characters; and `GitHubError`, `JiraError` and errors of git, of which only the operation, the place and the status code are given, with the hint to run the command in a terminal. `safeMessage(error)` in `src/control/errors.ts` decides, and an error of a class it does not know is given as "failed for another reason". The commands show the whole message.

The `configuration` tool leaves out every value that is an email address, and the `fields` of required tickets, by naming what it gives.

*Alternative: give the title, marked as data.* Not taken: a mark is a request to the model, and no tool needs the title.

### D7. Changing `config.yaml`

`changeConfig(path, change)` in three steps:

1. **Work out the meaning.** Parse the file, apply the change to the value, and check the result with `checkConfig`. An invalid result is refused. The file may have a mistake before, when the change removes it.
2. **Write the text.** Replace only the lines of the changed part: the block of the top-level key, or of one entry of `projects`, with what `Bun.YAML.stringify` gives, at the same indentation. Then parse the new text and compare it with step 1. When it differs, as for a file in another style, replace the whole text, and compare again. When that differs too, refuse.
3. **Show and store.** Show the difference of the two texts. Under the lock `config.lock`, compare the file with the bytes the difference was made from, write `config.yaml.previous`, then the new file beside the old one, sync, and rename. Mode 0600 for a new file, the old mode otherwise.

A key that is there twice in one map, which Bun accepts silently, is found by the comparison only when it is in the replaced part. So step 1 also refuses a file with a top-level key that is there twice.

Which keys exist, whether one holds a list, whether it is a security setting, and from when it counts is one table in `src/config/keys.ts`. The classification has the default "security setting", and a test compares the table with the keys that `checkConfig` accepts. `jira.<site>` takes the address as its value, because a site holds dots. People are looked up in every change that adds one, also inside a new project, with the token of a repo of that project. Without a token the change is refused with the command that adds it. For `people`, `remove` takes the login; for `triage.rules`, the position from 1.

*Alternative: open an editor on a copy, as `visudo` does.* Not taken: it cannot serve the MCP server, and the developer can edit the file already.

*Alternative: a YAML library that keeps comments.* Not taken: a dependency for this alone. The comparison makes the simple replacement safe.

### D8. Starting work

`startWork(what, source)`:

1. Resolve the name against the configuration only: a repo or Jira project that is not there is refused before any call.
2. Look in the store: a ticket or thread that is known gives the answer without a call.
3. Read GitHub's time, then the issue or pull request, and the owner of the token. For Jira: the issue, with the time of that answer, and the owner of the token. The time comes first, or is rounded down, so that a change in the same moment is held back and not vouched for.
4. Refuse a closed or done one, and a Jira issue linked to open work.
5. In one transaction, as the poller does it: `recordTicketIn`, `recordThreadIn`, for Jira `recordJiraTicketIn`, and `recordEventIn` with the key `trigger-<id>`, the kind `triggered`, the developer's id and `terminal` or `mcp`. When the ticket was there already, nothing is recorded, so a poller at the same moment wins or loses as a whole.

The next pass of `wozka watch` takes the record for that event and starts the triage. Nothing changes in the dispatcher.

The limit of 10 an hour counts events that came by `mcp` in the last hour, by this machine's time, in the same transaction. The limit of 10 open specs counts tickets `spec-…` in the stage `spec` without a spec record.

*Alternative: set the label and the assignee on GitHub.* Not taken: it writes to the tracker, needs `wozka watch` to read it back, and the factory's token acts as the developer anyway.

### D9. Events and the state store

`assertEvent` allows `terminal` and `mcp` for `handed-over` and for `triggered`, and for nothing else. `triggered` keeps its rules for the thread and the person. The new step of the store adds an index over how an event came and when it was recorded, for the count of D8. An older release then refuses the store as a whole with its usual message, and does not fail at one event.

### D10. The log

`config-changes.jsonl`, mode 0600, one JSON object per line: `at`, `source`, `request`, `change` and the SHA-256 of the file before and after. It is appended after the rename. `wozka watch` at its start, and every change before it writes, compare the file with the last `after` in the log. When they differ, they add an entry with the source `outside`, the time of the last entry and the time of the file. So a kill between the rename and the entry shows as a change from outside, and is not lost. The first entry of a factory that had a file says `first seen`.

### D11. `wozka status`

It reads the state store, `config.yaml` for names, the requests and the watch lock. Web addresses are built from the tracker and the key. Without a state file it says that there is no ticket and makes none. What a ticket waits for is worked out from its stage, latest run, pause and new events, in fixed words.

## Risks / Trade-offs

- [A misled session starts work on a hostile issue, and with that vouches for its text] → It is only for configured repos, at most ten an hour, in a sandbox, and the result is a pull request that a person merges. The CLI shows title and author. `docs/mcp.md` names the risk and how to make Claude Code ask first. This follows from the decision in section 10 that starting work acts directly.
- [A session with a shell tool runs `wozka start` or imitates a terminal] → A hurdle and no proof of a person, as for `wozka approve`. The docs say it.
- [The developer confirms without reading] → The difference is short, a request names who asked, and requests hold no persuading text.
- [Clients change how they start servers] → The two trials with the real programs stay as a test that runs on request.
- [A server of an old release goes on after an update] → It opens the store for each call only, so it does not hold up the update, and a newer store refuses it with a message to restart the client's server.
- [PATH of the client lacks sbx or git-lfs] → Spec start fails with the message that names the missing program. Trial 1.1 shows what the clients pass on, and `docs/mcp.md` says how to set it.
- [A comment inside a changed project is lost] → The difference shows it, and `config.yaml.previous` has it.
- [The log can be edited by the developer's account] → It is for the developer, not evidence against a program that runs as them.

## Migration Plan

No step for the developer. The store's new step is made at the first use after the update. Going back to an older release works as after earlier steps: with the backup of the update. The new files in the factory's folder are ignored by older releases.

## Findings of the trials

Tried on 22 December 2026 on macOS, without signing in and without a model, each client in a configuration folder of its own. "Read" marks what comes from documentation only.

### 1.1 Claude Code 2.1.355, with `claude mcp list`

- **First message:** `server/discover` with the version 2026-07-28 in `_meta`, and a text as id. Then `tools/list` with the id 0.
- **Fallback:** after `-32601`, and after 3 seconds without an answer, it sends `initialize` with 2025-11-25. After `-32022` with versions it does not know, it fails without a fallback. A server that knows only the new revision works.
- **Results:** it took `server/discover` and `tools/list` also without `resultType`, `ttlMs` and `cacheScope`.
- **Environment:** everything is passed on, PATH as it is, and `CLAUDE_PROJECT_DIR` and variables of its own are added. The working folder is the one `claude` was started in. `-e KEY=value` works, also for PATH.
- **End:** SIGINT, SIGTERM after about 100 ms, and gone about 500 ms after SIGINT. The input was not closed first. The server shares the process group of Claude Code. A child in a group of its own went on.
- **Listing:** it asks for the tools and does not print them. Its exit code was 0 also when the connection failed.
- **Not tried:** a session, which needs a model.

### 1.2 Codex 0.179.0, with `codex app-server`

`codex mcp list` does not start the server. `codex app-server` does, lists its tools and calls one, without signing in.

- **First message:** `server/discover` with 2026-07-28, and the id 0. After `-32601` it sends `initialize` with 2025-06-18, and after 10 seconds without an answer as well.
- **Results:** `server/discover` fails when `resultType`, `ttlMs` or `cacheScope` is missing. It also asks for `resources/list` and `resources/templates/list`, and takes `-32601` for them.
- **`_meta`:** requests of the older way can carry `_meta` with a `progressToken` and no version. So the version key decides, and not whether `_meta` is there.
- **Environment:** cut down to a short list, with `HOME` and the whole PATH. `WOZKA_HOME` and other variables are dropped, unless `--env` or `env_vars` names them. The working folder can be `CODEX_HOME`.
- **Time limit of a call:** 300 seconds was seen, and the documentation says 60 (read). `tool_timeout_sec` changes it. At the limit the server gets `notifications/cancelled`, as after a cancel by a person. By D2 a spec start that is slower is then undone.
- **End:** the input is closed and SIGTERM comes at the same time. After about 2 seconds the whole process group is killed. An ordinary child died, and one in a group of its own went on. So "detached" in D2 means a process group of its own.
- **Not tried:** a turn with a model, which needs signing in.

Nothing here contradicts D2 or D3.

### 1.3 The replacement in `config.yaml`, with Bun 1.4.5

A script changed 26 files in five ways each: add a person, set `interval`, add a project, remove a project, remove `interval`. The styles were: comments between projects, Windows line ends, mixed line ends, a byte order mark, no last line end, JSON on one line and on several, lists on one line and over several lines, list items at the margin and with the dash on a line of its own, tabs in values, tabs as indentation, a key that is there twice (plain, in quotes, in JSON, inside a project), anchors, merge keys, tags, a text over several lines, document markers, two documents, a text with `#`, an empty file and a file with comments only. Each case gave the wanted value or a refusal. No case gave another value without saying so.

- Tabs as indentation, two documents and a top-level key that is there twice are refused.
- JSON, and lists and anchors that go over several projects, need the larger replacement. A key that is there twice inside a project is found by the comparison only when that project is not the changed part; when it is, the last value stays, as `Bun.YAML` reads it.
- Two things were improved after the trial: each line keeps its own line end, and the block of a top-level key is tried before the whole file.

The cases are the list of `test/config-change.test.ts`.

## Decisions during implementation

The choices of this change were taken as written when the unattended run started on 2026-12-22. The numbers below are of their own: "design decision D7" means the one above.

**D1. Errors that a session may read have their own class.** Design decision D6 of this change says that only texts that the factory wrote may reach a session. Many places in the code throw a plain `Error`, and some of those pass on a text of git or of a repo. So there is a new class `Told`, for an error whose whole text the factory wrote. `safeMessage` lets `Told` and eight known classes through, and says of every other error only that it failed for another reason. Errors of GitHub, Jira and git now also carry the name of the operation, and a refused repo gives its name and the command, but not its file names; an email address becomes "(an email address)". Letting every plain `Error` through was rejected, because a text of others could then get out. Source: spec `mcp-server`, "No text of others in an answer". Likelihood: Common. To undo: "revert D1", which makes the server give no reason for most refusals.

**D2. A spec process that the server starts gives its failure as JSON.** Design decision D2 says that the server reads the JSON of the process it starts, but not how a failure is given. When the source is the MCP server, `wozka spec` prints `{"error": …}` with the safe text and ends with code 1. The developer sees no difference in a terminal. Reading standard error was rejected, because it holds the whole message of GitHub, Jira or git. Source: design decisions D2 and D6. Likelihood: Common. To undo: "revert D2", which makes the tools say only that the command failed.

**D3. A changed setting is written in three tries, not two (deviation).** Design decision D7 replaces the changed block, and otherwise the whole file. In the trial, lists over several lines in one-line style failed the first try, and then every comment in the file was lost. There is now a try between the two: the whole block of the top-level key. Comments outside that key stay. Line ends and a byte order mark stay as they were, also in a file with mixed line ends. Keeping two tries was rejected, because it loses more of the file than needed. Source: spec `configuration-changes`, "The rest of the file stays". Likelihood: Rare (a file with lists over several lines in one-line style). To undo: "revert D3", which goes back to two tries.

**D4. Some settings can be set as a whole, and values have limits.** The parts of `author`, `tracker` and `tickets` are checked together, so the first of them could never be set alone. These three can be set as one map. A value is text, or YAML when it begins as a list or a map. Anchors and aliases are refused, because a short text can stand for very much data, and so is a value over 2,000 characters. Adding to a status that the file does not name starts from the default list. Allowing an incomplete part was rejected, because the file would then not be valid. Source: spec `configuration-changes`, "Settings are changed by their key". Likelihood: Common. To undo: "revert D4", which leaves these three to an editor.

**D5. Setting a default that is not in the file changes nothing.** The spec does not say what happens when somebody sets a value that already holds. The command then says that there is nothing to change, with code 0, and asks nothing. Removing a value that is written in the file does change the file, also when it is the same as the default. Writing the default into the file was rejected, because it changes nothing in the factory. Source: own choice, as for `wozka approve` with nothing to approve. Likelihood: Common. To undo: "revert D5", which writes the value and asks for a security setting.

**D6. A key that is twice inside one project is not always noticed.** Bun reads the last value of a key that is there twice, and gives no error. The command refuses a file with such a key at the top, as design decision D7 says. Inside the block that is written anew, the last value stays and the other one goes; the shown difference has both. A YAML reader of our own was rejected, because it is much code for this alone. Source: design decision D7. Likelihood: Rare (a mistake when editing by hand). To undo: there is nothing to revert; this is a limit.

**D7. The limit on handoffs is checked before the commit too.** Design decision D8 checks the limit in the transaction that records the event. For a handoff that is after the commit in the worktree. The limit is now checked before the commit and again with the record, so a refused handoff commits nothing. Only the second check was rejected, because the spec of the refusals says that nothing is committed. Source: spec `mcp-server`, "A limit on starts through the server". Likelihood: Rare (the eleventh start in an hour). To undo: "revert D7", which removes the first check.

**D8. The answer to `server/discover` names only the current revision.** A client asks with `server/discover` which revisions the server speaks. The answer names 2026-07-28 only, and the error for an unknown revision lists all three. The older two need the handshake, so a client that read them here could send them in `_meta` and be refused. Listing all three in both places was rejected for that reason. Source: the MCP specification. Likelihood: Rare (a client that chooses from the list). To undo: "revert D8", which lists all three in both.

**D9. A request without the client's capabilities is refused.** The current revision requires each request to name what the client can do. A request without that field gets the protocol's error with the name of the field. Accepting it was rejected, because the specification does not allow it. Claude Code sends the field. Source: the MCP specification. Likelihood: Rare (a client that does not follow the specification). To undo: "revert D9", which serves such requests.

**D10. The server ends at once when the client leaves.** The spec says that the server ends when its input ends. It ends with code 0 within a second, and gives up answers that are not there yet. A spec that is being started or handed over is a process of its own and goes on; every other change is made whole or not at all. Somebody who sends one request through a pipe can so miss a slow answer. Waiting for all calls was rejected, because Claude Code kills the server after half a second. Source: spec `mcp-server`, "The client goes away". Likelihood: Common. To undo: "revert D10", which makes the server wait for its calls.

**D11. The start on GitHub is dated one second early.** GitHub gives times in whole seconds, and the poller counts a comment of the same second as vouched for. `wozka start` reads GitHub's time first and records it minus one second. A comment written in the second of the start is then held back, and so is one from just before it in that second. The time as given was rejected, because a comment from just after the start could reach an agent. Source: design decision D8 and the escape of `vouched-thread`. Likelihood: Rare (a comment within a second or two of the start). To undo: "revert D11", which records the time as given.

**D12. A start in Jira uses the time of the answer that holds the issue.** The factory had no call that gives Jira's time. The start takes the `Date` header of the answer with the issue, and refuses to start without it. The clock of the Mac was rejected, because it can differ from Jira's. Source: design decision D8. Likelihood: Always. To undo: "revert D12", which removes the call `issueNow`.

**D13. A pull request of the factory is also recognised by its branch.** The spec refuses to start work on the factory's own pull requests. After a kill, the factory can have opened one that it did not record. The start therefore uses the same check of the branch as triage does. Looking only in the records was rejected, because such a pull request would become a second ticket. Source: spec `work-start`, "What cannot be started". Likelihood: Rare (a kill between opening and recording). To undo: "revert D13", which looks in the records only.

**D14. The limit on starts is checked before any call too.** Design decision D8 counts in the transaction that records the event. It is now also counted before the first call, so a session over the limit causes no calls to GitHub or Jira. A ticket that is open already is still answered. Only the check in the transaction was rejected, because each refused start would still read the issue. Source: design decision D8. Likelihood: Rare (the eleventh start in an hour). To undo: "revert D14", which removes the first check.

**D15. More ways to name work are understood.** The spec names the full name, the web address, the Jira key and a number alone. A Jira issue can also be named with its site, which is needed when two sites have the same project key. Keys in lower case and web addresses with something after the number work too. `acme/webshop/12` and `#12` were rejected, because the spec does not name them. Source: spec `work-start`, "How the work is named". Likelihood: Common. To undo: "revert D15", which takes only the forms of the spec.

**D16. `wozka start --json` also gives the result and the stage.** The spec asks for the ticket, the web address and whether `wozka watch` runs. Two more fields say whether work was started or was there already, and in which stage it is. The title and author are left out. Only the three fields were rejected, because a script could not tell the two cases apart. Source: own addition. Likelihood: Common. To undo: "revert D16", which removes the two fields.

**D17. What a ticket waits for is worked out on this machine.** The spec wants the status to say what each ticket waits for, and forbids network calls. `wozka status` works it out from the stage, the latest run, the pause and the new events, with the rules of `docs/poller.md`. The developer reads fixed words, and a command when one helps. It cannot see whether CI has finished, and the README says so. A call to GitHub was rejected, because the spec forbids it. Source: spec `factory-status` and design decision D11. Likelihood: Always. To undo: "revert D17", which leaves only the stage and the latest run.

**D18. A run that is recorded as running without `wozka watch` is shown as left behind.** When `wozka watch` is killed, the records still say that its run is running. The status then says that the ticket waits for `wozka watch` to go on with that run. Without this, the developer would wait for a run that does nothing. Correcting the record was rejected, because the status changes nothing. Source: spec `factory-status`. Likelihood: Rare (a killed `wozka watch`). To undo: "revert D18", which shows such a run as active.

**D19. The status also finds a ticket that has ended.** The other commands take only open tickets. `wozka status <ticket>` also shows one that has ended, with its runs and tokens. An open ticket is chosen before an ended one with the same key, and the command does not guess between two open ones. Finding only open tickets was rejected, because the use of finished work could then not be seen. Source: spec `factory-status`, "One ticket in detail". Likelihood: Common. To undo: "revert D19", which refuses ended tickets.

**D20. A mistake in `config.yaml` does not stop the status.** The status reads this file only for the names of the projects. When it has a mistake, the status says so and shows everything else. It does not repeat the message, because that can hold an email address, and names `wozka config show` for it. Failing was rejected, because the developer needs the status most when something is wrong. Source: design decision D11. Likelihood: Rare (a mistake when editing by hand). To undo: "revert D20", which makes the command fail.

**D21. The status hides email addresses in requests and odd names of models.** The status also goes to sessions through the MCP server. An open request can hold an address that another session gave, and the name of a model comes from a program in the sandbox. The status writes "(an email address)" for the first, and `unknown` for a name of a model with other signs than usual or over 60 characters. `wozka requests` shows the address in full. Leaving requests out for sessions was rejected, because the spec wants the same answer as `wozka status --json`. Source: spec `mcp-server`, "No text of others in an answer". Likelihood: Rare (a request with an address, or an agent that forges its report). To undo: "revert D21", which shows both as recorded.

**D22. The same wish in other words is the same request.** The spec wants one request when the same thing is asked twice. A wish is therefore written in one form first: the full name of the ticket or project, and a value without its comments and spacing. A person with a login only is the same as the login. This also keeps a comment in the value from reaching the developer. Comparing the text as it came was rejected, because a session could then fill the list with one wish. Source: spec `pending-requests`, "What a request holds". Likelihood: Common. To undo: "revert D22", which compares the text as it came.

**D23. A request for something that is there already is removed when it is confirmed.** The developer can have made the change by hand before they confirm it. The command then says that there is nothing to do, asks nothing, and removes the request. Something that cannot be done any more, such as a ticket that has ended, keeps its request and names the command that rejects it, as the spec says. Keeping both was rejected, because a request that is fulfilled has no use. Source: spec `pending-requests`. Likelihood: Rare (the change was made by hand). To undo: "revert D23", which leaves such a request until it is rejected.

**D24. The end of a pause and of a spec are compared again after the answer.** The spec wants nothing applied when something changed between showing and the answer. For a pause, the command compares its moment; for a spec, the names of the changed files and the branch's last commit. When one differs, nothing is done. A change of the content of a file that had already changed is not noticed. Comparing every file's content was rejected, because it is slow and the developer is told that the whole folder goes. Source: spec `pending-requests`, "What is confirmed is what was shown". Likelihood: Rare (a change within seconds). To undo: "revert D24", which removes both comparisons.

**D25. The configuration tool gives only settings that are named in it.** The spec wants no email address in the answer. The tool has a list of the settings that it gives. A setting that a later version adds is left out until somebody adds it to that list, and a test fails until they decide. Leaving out only the known addresses was rejected, because a new setting could then get out unseen. Source: design decision D6. Likelihood: Not today (a new setting would). To undo: "revert D25", which gives every setting but the addresses.

**D26. An old server says that it has to be restarted.** A server that Claude Code started goes on after an update of the factory, and then cannot use the newer records. Its error now ends with the hint to restart the server in the AI tool. The risk list of this design promised such a message, and the existing error did not have it. Checking the version at each call was rejected, because the store does that already. Source: this design, "Risks". Likelihood: Common (an update while a session is open). To undo: "revert D26", which removes the sentence.

**D27. The docs say which commands ask nothing.** `docs/mcp.md` has to say what the server does not protect from. A session that can run commands can use `wozka start`, `wozka resume` and `wozka spec drop`, because these need no terminal. The page names them. Adding a question to these commands was rejected, because no spec of this change asks for it and scripts can depend on them. Source: the non-goals of this design and the project rule "never claim more than is true". Likelihood: Common. To undo: "revert D27", which removes that sentence.

**D28. The example for Claude Code asks before four tools.** This design wants the docs to show how Claude Code asks before a tool acts. The example names `start_work`, `start_spec`, `hand_off_spec` and `change_configuration`. The three tools that only make a request are left out, because the developer decides on those in a terminal. A rule for all tools was rejected, because Claude Code would then ask before each look at the status. Source: design decision D4 and Claude Code's documentation. Likelihood: Always, for who copies the example. To undo: "revert D28", which puts one rule for all tools there.

**D29. The end-to-end tests run the server from source.** These tests need a server that talks to the stand-ins for GitHub and sbx. The compiled program cannot be pointed at another GitHub, on purpose. So a test program starts the same commands from source, and the runs use the compiled factory and the real Archon. A variable in the release that names another GitHub was rejected, because an attacker could use it too. Source: the convention of `test/host-step-main.ts`. Likelihood: Always. To undo: "revert D29", which removes the two end-to-end tests.

**D30. The tests with real clients have a variable of their own.** Task 8.2 wants tests that run only when asked for. The tests that connect use no model, so they run with `WOZKA_TEST_MCP_CLIENTS=1`, and only the conversation needs `WOZKA_TEST_MODEL=1`. The conversation uses the developer's sign-in, but none of their settings. One variable for all was rejected, because it would mix free tests with one that uses the maintainer's plan. Source: task 8.2 and `docs/testing.md`. Likelihood: Rare (only when somebody asks for these tests). To undo: "revert D30", which puts all behind one variable.

A separate review of the finished code led to D31 to D38.

**D31. A file that was not stored whole does not count.** The spec wants the configuration written whole or not at all. The code gave the text to the system once and did not look at how much was stored. On a full disk the file and its copy from before could both be cut off, and the command reported success. Now the whole text is written, its size is compared, and only then it replaces the old file. A check of the size alone was rejected, because it does not say why the writing failed. Source: spec configuration-changes. Likelihood: Rare (a full disk or a limit on the size of files). To undo: "revert D31", which brings the risk back.

**D32. The title and text of a GitHub issue are kept at the start.** The spec wants a start to vouch for the ticket as it stood. GitHub does not say what a title or text was before a change, and `wozka watch` can make its first pass days later. The design accepted what the pass then reads. Now the start keeps the title and text it read, in the file of the record, marked as no record of the trigger yet. A change after the start is held back. When the issue changed in the moment of the start itself, the record says that it cannot know what was there before. Only when the start is killed just after it recorded the trigger is nothing kept. A note in the record alone was rejected, because planted text would still reach an agent. Source: spec work-start, "The start vouches for what was there". Likelihood: Common, for the time between; Rare for a planted change in it. To undo: "revert D32", which takes the title and text as the first pass finds them.

**D33. Each line of what is asked for has a mark in front.** The spec wants no value to look like a line of the factory. A long value could fill a line of the terminal, so that its rest began a new line of its own. Now each line the terminal would make of a request begins with `│`, in `wozka requests`, `wozka status` and `wozka watch`. The width is that of the terminal, or 80 characters when there is none. To cut long values was rejected, because the developer must see all of what they confirm. Source: spec pending-requests, "What is shown cannot mislead". Likelihood: Always, for how it looks. To undo: "revert D33", which shows a request on one line.

**D34. The configuration tool cleans each text by itself.** The tool removed addresses from the whole answer at once. A status name with half an address and a quote in it made the answer unreadable, and each later call failed. Characters that cannot be seen were given as they are. Now each text is cleaned by itself, and such characters are shown as codes. To refuse such names was rejected, because Jira allows them. Source: spec mcp-server. Likelihood: Rare (a status name with such characters). To undo: "revert D34", which brings both back.

**D35. The interval is at most one day.** `interval` is changed without a question, and had no highest value. A session could set weeks, which nearly stops `wozka watch`. A number above about 24 days was even too large for the timer, which then ended at once, so that the passes ran without a pause. Both reviews found this. The main spec named only a lowest value, so the user was asked, and decided on 2026-12-22: the highest value is 86,400 seconds. The specs machine-configuration and event-watch of this change say so now. A file with a larger number, which was accepted before, is refused with a message that names the highest value. One hour was rejected, because it leaves no longer wait for a quiet project; a question for each change, because small changes would need it too. Source: the user's decision. Likelihood: Rare (a number above 86,400). To undo: "revert D35", which removes the highest value from the code and the two specs.

**D36. No Jira issue is made for a spec that cannot start.** In a project that requires tickets, the issue was created before the check of the sandbox. A session that tried again with new names left one issue behind each time. Now the check comes first. A limit on failed starts was rejected, because the developer would meet it too. Source: spec required-tickets. Likelihood: Rare (sbx is not ready). To undo: "revert D36", which creates the issue first.

**D37. A person is looked up again when the Jira site of the project changes.** The spec wants the developer to see whom a change lets in. The same address is another account at another site, and the command did not look it up. Now it does, for people with an address or an id for Jira. To look up all people at each change was rejected, because most changes do not concern them. Source: spec configuration-changes. Likelihood: Rare (a project moves to another Jira site). To undo: "revert D37".

**D38. Three small corrections.** A request now appears under its name in one step, so `wozka watch` cannot read it half made. The limit of open specs no longer counts tickets of a Jira project with the key `SPEC`. A confirmed end of a pause says how many events wait, as `wozka resume` does. Nothing else was a real option. Source: specs pending-requests, mcp-server and circuit-breaker. Likelihood: Rare, Not today for most, and Always for the count. To undo: "revert D38".

A code review that the user started led to D39 to D41.

**D39. Those who look whether `wozka watch` runs do it one at a time.** The only way to see that is to try to take the watcher's lock. Two who looked at the same moment took each other for the watcher, and a look could stop `wozka watch` from starting. Now a second lock (`watch-look.lock`) lets one look at a time, and `wozka watch` tries for half a second before it says that another one runs. A file with the process id was rejected, because it stays behind after a kill. Source: specs factory-status and event-watch. Likelihood: Common for several sessions that ask for the status; Rare for a start in that moment. To undo: "revert D39", which brings both wrong answers back.

**D40. A spec can be dropped by request also when its folder is damaged, and the question names the branch on GitHub.** The question did not say that a branch that a build had pushed is deleted on GitHub too; now it does. It could not be asked at all when the folder was gone or its `.git` file was changed. Now it says that the changes cannot be listed, and `yes` still ends the spec. To run git in such a folder was rejected, because a changed `.git` file can make git run programs. Source: spec pending-requests, "What is shown cannot mislead" and "What is confirmed is what was shown". Likelihood: Rare (a failed build that pushed, or a damaged folder). To undo: "revert D40".

**D41. Five corrections from the same review.** A stop of `wozka spec start` during the check of sbx now stops it, and nothing is recorded. One of the default status names can be removed, and the others are then written out. A `requests` folder that cannot be read no longer ends `wozka watch`: it says so once and goes on. A repo whose spelling in the configuration changed is recognised as the same ticket. An owner with an underscore, as in accounts that a company manages, is understood by `wozka start`. No other option was reasonable. Source: specs configuration-changes, event-watch and work-start. Likelihood: Common for the owners with an underscore, Rare for the others. To undo: "revert D41".
