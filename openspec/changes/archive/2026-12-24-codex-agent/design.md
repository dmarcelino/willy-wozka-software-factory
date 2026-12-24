# Design

## Context

See `proposal.md` for why and for the decisions, and the specs for what. What this design builds on:

| Part | What it does today |
|---|---|
| `src/layout.ts`, `src/archon.ts` | Write `bin/claude`, which starts `wozka agent-step`, and tell Archon to use it (`CLAUDE_BIN_PATH`) |
| `src/cli/agent-step.ts` | Starts a second program, the keeper, that survives when Archon kills the first, and leaves the sandbox stopped |
| `src/sandbox/agent-step.ts`, `claude-talk.ts` | Find the ticket by the folder they were started in, open its sandbox, and pass on what Archon and Claude Code say, line by line |
| `src/sandbox/ticket-sandbox.ts` | `open` sets the list of sites and tests it at every step; `settle` stops the sandbox and checks the `.git` files |
| `src/sandbox/toolchain.ts`, `install-tool.py` | Install tools before any agent runs. What was installed is part of the sandbox's fingerprint |
| `src/engine/workflows.ts` | `checkWorkflow` checks a workflow and its child workflows before a run |

Read in the source of the pinned Archon (3ff489a9), and not tried:

| Fact | Where, under `packages/` |
|---|---|
| Archon looks for Codex in `CODEX_BIN_PATH`, then in its settings, then in its own folder and in `~/.npm-global/bin`, `/opt/homebrew/bin` and `/usr/local/bin` | `providers/src/codex/binary-resolver.ts` |
| It starts `codex app-server` and speaks JSON-RPC over standard input and output, a line per message. It names no folder at the start. The first message with one is `config/read` | `providers/src/codex/app-server.ts`, `stream.ts` |
| Before a run it asks for the sign-in with `initialize` and `account/read`, with no word about the ticket. The answer `requiresOpenaiAuth: false` lets the run begin | `workflows/src/run-preflight.ts`, `providers/src/codex/native-account-status.ts` |
| It asks for `sandbox: danger-full-access` and `approvalPolicy: never` | `providers/src/codex/provider.ts` |
| Of the requests that Codex can make, Archon carries out one, `item/tool/call`, which runs a tool on the host. A workflow of the factory cannot declare such a tool. It answers all others with an error | `providers/src/codex/app-server.ts`, `native-tools.ts` |
| A key or token in its environment goes to Codex in `account/login/start` | `providers/src/codex/credential-env.ts`, `stream.ts` |
| A step ends with `turn/completed`. Archon closes the input and waits for the exit code, without a limit. Another code than 0 fails the step | `providers/src/codex/provider.ts`, `app-server.ts`, `workflows/src/dag/ai-turn.ts` |
| A step that says nothing for 30 minutes is ended, also before its first message. For Claude Code the factory sets a longer time for the first message, and Codex has no such setting | `workflows/src/utils/idle-timeout.ts` |
| It was built against the types of `@openai/codex` 0.175.0, and checks no version | `providers/package.json` |
| A `model` that is an alias or a level of Archon's settings wins over `provider` | `workflows/src/node-model-resolution.ts` |

Known of Codex and sbx, from their documentation, their source and trials with Codex 0.179.0 outside a sandbox against a server of our own:

| Fact | Source |
|---|---|
| sbx adds the stored key of the service `openai` to requests to `api.openai.com` | Docker's documentation on credentials. **Not tried** in a sandbox made from the image with Claude Code |
| sbx takes a ChatGPT sign-in too (`sbx secret set openai --oauth`). The browser opens on the Mac, and the tokens stay in its keychain | Docker's documentation. **Not tried** |
| With that sign-in, Docker's kit gives Codex a provider of its own at `https://chatgpt.com/backend-api/codex` with a placeholder as its token, and without WebSockets | The kit's description in the registry |
| sbx has rules for paths (`--path`), and a block for one sandbox wins over what is allowed for all | `sbx policy deny network --help`. **Not tried** for one site with both |
| Codex reads the used share of a plan and its reset from the headers of the model's answers | Source of Codex. Whether they come with sbx's sign-in is **not known** |
| Docker's own kit for Codex gives it an `auth.json` with a made-up key (`proxy-managed`) | The kit's description in the registry |
| Codex talks to OpenAI over WebSockets, and falls back to HTTPS | Source of Codex. Whether sbx adds the key there is **not known** |
| With full access, web search is on by default and runs at OpenAI | Tried |
| In a folder it trusts, Codex follows the repo's `.codex/config.toml` and starts the servers named in it. In one it does not trust, it leaves out `AGENTS.md` too | Tried |
| Codex reads `AGENTS.override.md` before `AGENTS.md` in each folder, and skills in `.agents/skills` | OpenAI's documentation, and tried for the skills |
| The packages for Linux on npm hold the whole program, with no install script | npm, 0.175.0 and 0.179.0 |

## Goals / Non-Goals

**Goals:**

- One path for both agents from the opened sandbox on: the same locks, checks, instruction files and end.
- What decides is the program between Archon and the sandbox. The check of a workflow only says it earlier.
- A message the factory does not know does not pass, so that a new version of Codex can break a step, but not the protection.

**Non-Goals:**

- A common form for the messages of both agents. They share only the cutting into lines.
- Any use of Docker's kits for Codex.

## Decisions

### 1. The experiment comes first

Some things can make the rest of this design wrong, and all of them need a real sandbox. They are tried before anything else is built. For the API key that takes a made-up key that sbx holds for one sandbox only (`sbx secret set openai --sandbox <name>`). OpenAI's refusal is expected to repeat part of the key it got, which shows the one that arrived, at no cost. When it does not, a server of the test's own takes its place:

| Question | When the answer is no |
|---|---|
| Does sbx put the stored key into requests to `api.openai.com` in a sandbox made from the image with Claude Code, also in the place of another key? | Stop and tell the maintainer. The other way that the factory has, a placeholder of its own (`keepSecret`), leaves another key as it is, so the spec "Only the developer's sign-in reaches OpenAI" would have to change |
| Does Codex 0.175.0 start there and reach the model with only `api.openai.com` open? | Take 0.179.0. When that does not either, stop and tell the maintainer |
| Can everything of `chatgpt.com` but `/backend-api/codex/` be closed for a sandbox, on a machine with the policy "Balanced", which allows the whole site? Also for paths with `..`, `%2e`, `//` and capitals | Stop and tell the maintainer. Opening the whole site gives a sandbox whatever the sign-in can do there, and only they can accept that. The API key does not depend on it |
| Does sbx add the plan's sign-in there, also in the place of another token, and renew it while `auth.openai.com` is closed for the sandbox? | Stop and tell the maintainer |
| Does `sbx secret ls --json` tell a plan from a key? | The check before a run only sees that something is stored. The step then fails when it is the wrong one, because only the site of the named sign-in is open |
| Does it work over WebSockets with the key added? | Give Codex a provider of its own through its arguments, at the same address, with WebSockets off |

The rules for paths need no sign-in, because sbx's log shows what was blocked. The rest about the plan needs the maintainer's own sign-in, and a real answer of a model uses their plan. Both are asked for once, at the start. Without them, the plan is built and tested against the stand-in only, and the docs say that it was never tried.

### 2. The factory answers until the folder is known

`bin/codex` starts `wozka agent-step --agent codex`. Only `app-server` as the whole of the arguments starts a conversation, and `--version` gets the pinned version. Everything else is refused, also Archon's `-c`, which comes only with things that a workflow of the factory cannot have.

`src/sandbox/codex-step.ts` answers `initialize` and `account/read` itself (`account: null`, `requiresOpenaiAuth: false`). The first `config/read`, `thread/start`, `thread/resume` or `thread/fork` names the folder. Only then it looks for the ticket, as a step of Claude Code does, and opens the sandbox. It then sends its own `initialize` to the real Codex and keeps the answer. A later message with another folder ends the step.

So the question before each run costs no sandbox, and when Archon closes the input without having named a folder, nothing was started.

Alternative: find the ticket by the id of the run in the environment (`WORKFLOW_ID`). Rejected: the factory learns that id from Archon only some seconds after the start, and the folder is what the rest of the code goes by.

### 3. Lists of messages, in both directions

`src/sandbox/codex-talk.ts` holds two lists, and writes every message again before it passes it on, as `Talk` does.

| Direction | Passes | Everything else |
|---|---|---|
| To the sandbox | `config/read`, `mcpServerStatus/list`, `thread/start`, `thread/resume`, `thread/fork`, `turn/start`, `turn/steer`, `turn/interrupt` | A request gets an error from the factory, also `account/login/start`. A notification is dropped |
| To Archon | An answer to a request that is open, once. The notifications that Archon reads: `error`, `item/started`, `item/completed`, `thread/tokenUsage/updated`, `mcpServer/startupStatus/updated`, `turn/started`, `turn/completed` | A request gets an error in the sandbox. A notification is dropped, also `account/rateLimits/updated`, which could only make Archon wait |

`dynamicTools` is taken out of `thread/start`. Of `mcpServerStatus/list`, Archon asks for the next page as long as there is one, so the factory leaves out `nextCursor` after 20 pages. A line can have 64 MB, as today. What Codex writes to standard error goes to the developer, as today.

A test compares both lists with the methods in the source of the pinned Archon, as `test/workflow-check.test.ts` does for the workflow format, so that a new pin shows what changed.

### 4. The end of a step

After `turn/completed` Archon closes the input. The factory closes that of Codex, gives it 10 seconds to write its conversation down, stops the sandbox, checks the `.git` files, and only then ends, with 0 or with an error. Archon counts the step as done only after a 0, so nothing has to be kept back as with Claude Code. Cancelling goes the way it goes today, through the keeper.

Two steps of one ticket take turns. A step of Codex that waits longer than its `idle_timeout` (30 minutes unless the workflow sets it) is ended by Archon. The factory's own workflows have no agent steps side by side. `docs/codex.md` says to raise it in one that has.

### 5. One provider per step

`open` in `ticket-sandbox.ts` gets the agent. `CLAUDE_SITES` becomes a list per agent: `api.anthropic.com`; for Codex with an API key `api.openai.com`; and for Codex with a plan `chatgpt.com`, of which only the path `/backend-api/codex/`. `Site` gets an optional `paths` for that. `rulesFor` allows the path and blocks the rest of the site for the sandbox, because the machine's own rules may allow it. `siteName` refuses `chatgpt.com` for a repo's list from now on, as it does Claude's sites. A shell, the smoke test and a triage use that of Claude Code. The list is changed while the sandbox is closed for everything, as for every change today, and `assertClosed` tests the agent's own address past the proxy, and that of the other agent through it.

`assertNoOtherCredential` takes the agent's service (`anthropic` or `openai`) in the place of the fixed one. In a step of Claude Code an OpenAI key in sbx then counts as any other credential does today: a repo that asks for `api.openai.com` is refused.

The site also decides who pays. sbx uses an API key when both are stored, also at `chatgpt.com`. A step on the plan never has `api.openai.com` open, so the worst case is a refusal and not a bill. The message then says to remove the key with `sbx secret rm openai` and to sign in again.

Alternative: both addresses open in every step of a ticket with Codex. Rejected: it saves some calls of sbx per step, and gives every program a second place to send data to, and a second account to spend.

### 6. Codex in the sandbox

- **When.** `checkWorkflow` returns the agents of a workflow and its child workflows. The engine passes them to `duringRun`, as it does the secrets, and `sandbox.codex` keeps it. `openTicket` makes the sandbox with Codex when the run or the record asks for it. A step for Codex in a sandbox without it fails: that is what stops a `model` that is an alias for Codex, which the check of the workflow does not see through.
- **How.** `install-tool.py` downloads `codex-<version>-linux-<arch>.tgz` from `registry.npmjs.org`, compares its SHA-512 with `pins.json`, and unpacks it to `~/.wozka/codex`. No npm and no Node takes part. The fingerprint gets the version only where Codex is asked for, so that other sandboxes are kept.
- **Start.** By its full path, as Claude Code, with `app-server` and the factory's switches as `-c` arguments, which win over every file: `web_search="disabled"`, `features.plugins=false`, `features.apps=false`, `analytics.enabled=false`, `feedback.enabled=false`, `check_for_update_on_startup=false`, with an API key `forced_login_method="api"`, and the worktree as a trusted folder, so that `AGENTS.md` counts.
- **Sign-in.** With an API key, the factory writes `~/.codex/auth.json` with a placeholder before each start. With a plan, it gives Codex a provider through its arguments, as Docker's kit does: the address above, a placeholder as the token, no WebSockets. An agent can change both, and gains nothing: the proxy puts the developer's sign-in into every request.
- **Its own sandbox** stays off, as Archon asks. The factory does not touch `sandbox` and `approvalPolicy`: both values are the ones it wants, and any other gets an error.

For Claude Code the factory avoids the mode that skips all questions, because an organization can forbid it. For Codex there is no such mode in between. An organization's rules for Codex reach a machine through its device management or through Codex's own ChatGPT sign-in. A sandbox has neither, also with a plan, because Codex there only sees a placeholder. `docs/codex.md` says that the factory does not see such rules, and to ask whoever manages a company's plan first.

### 7. Before a run

The engine reads `codex` with the other settings of a run. When the workflow has a step for Codex, it refuses with `EngineRefused('config')` without the key, and calls `assertReady` of the driver with the agent, which also looks for `openai` among the stored credentials. All of it comes before the admission, so the event stays new, as for a missing GitHub token. The step looks at `codex` again, and fails when it is gone or the file cannot be read.

`checkWorkflow` also refuses a `provider` that is neither agent, the four keys that Codex would ignore, and in a triage every step for Codex.

### 8. Tokens and limits

`thread/tokenUsage/updated` has the total of a conversation and the figures of its last request. What a step used is the last total less the total before its first request, which is how Archon counts (`stream.ts`). Conversations of subagents are counted each on their own. Reading from a cache is part of `inputTokens` and is taken out of it, so that the four columns mean the same as for Claude's models. The model is the one in the answer to `thread/start`, cut at 200 characters.

When a step ends at a limit, the message has the reset that Codex reported in its error or in `account/rateLimits/updated`, which the factory reads and does not pass on. Neither holds a later step or run: a share to keep free needs figures before a step, and there are none.

A step of Codex never asks for the Claude plan's use, and `heldBefore` is not called for it. One side effect stays: when the first step of a run is Codex's, a step of Claude Code after it is a later step of a run that began, so the share does not stop it, only the limit itself does.

### 9. The files that tell Codex what to do

`INSTRUCTION_FILES` gets `AGENTS.override.md` in any folder, and `.codex/` and `.agents/` at the root. They count for every agent step of a pull request ticket, as the others do. So a link from `.claude/skills/` into `.agents/`, which this repo has too, no longer shows the branch's text.

For other tickets the agent follows the files of its own branch, with either agent. That is as today.

### 10. The release

`archon-receipt.ts` gets the name of the provider, and `build-archon.ts` calls it for both. Archon's own build makes both programs already. The smoke test's `Claude provider` check becomes one check per provider, with a simulated step each. A step of Codex in a sandbox is not part of the smoke test, because it would download some 100 MB at each update for a feature that is off by default. The sandbox suite, which has to pass before a release is published, covers it.

## Risks / Trade-offs

- [`codex app-server` is marked experimental] → The version is pinned, the message lists are compared with Archon's source, and a message that is not known fails closed.
- [With a plan, a rule for paths is all that stands between a sandbox and the rest of the ChatGPT account] → The escape test runs with paths written in several ways, and the factory's attempts before each step get one for another part of the site. When sbx cannot do it, the plan is not built without the maintainer's word.
- [A plan used by the factory is used up for the developer's own work, or goes on with paid credits] → The cap on runs holds. `docs/codex.md` says it, and how to switch credits off when OpenAI offers that.
- [An agent can spend on the developer's OpenAI account while a step of Codex runs] → The same holds for the Claude plan today. The step has its own site only, runs per ticket and per machine are capped, and the docs advise a key of its own project.
- [What the provider fetches for a request, such as a web search or a picture by its address, is a way out that no rule for sites closes. A program can ask for it with its own request] → Accepted, and the same for Claude's API. The switches keep Codex itself from it. `docs/sandboxes.md` names it for both.
- [An earlier agent in the same sandbox can change the program or its settings, so that a review by Codex is not independent] → Red team finding 12 stays open. The factory starts Codex by its full path and with its own arguments. `docs/codex.md` says what is left.
- [An approved `.archon/config.yaml` can set `CODEX_BIN_PATH` for a run] → The same holds for `CLAUDE_BIN_PATH`. Approved content can start programs on the host in any case, and the developer saw it.
- [Changing the list of sites between two agents takes time] → Some calls of sbx per change. The experiment measures it, and the figure goes into this file.
- [A run of `story-build` with Codex cannot start while no key is stored, and the approval waits] → `wozka watch` says why, once, and the event stays new.

## Migration Plan

Nothing to do for a developer who does not use Codex. The state store gets one column at the first start after the update, and an older release then refuses it, as documented. To go back, remove the key `codex` and the steps from the workflows. Sandboxes with Codex are removed with their tickets.

## Results of the experiment

Tried on 2026-12-23 with sbx 0.56.0, in a sandbox made from the pinned image, with a made-up OpenAI key that sbx held for that sandbox only. No OpenAI account was used, so nothing here was seen with a real sign-in.

**The API key (1.1).** OpenAI's refusal repeats the start and the last four characters of the key that it got. For a request with the placeholder, with another key, with two keys, with basic authorization, with an `api-key` header and with none, it was always the stored key. The same request from outside a sandbox arrived with the other key. Past the proxy the connection is blocked. sbx puts the key into the start of a WebSocket too. `sbx secret ls --json` shows `(stored)` for a key and `(oauth configured)` for Claude's sign-in. That it shows the same for an OpenAI sign-in is likely, and was not seen.

**The paths of `chatgpt.com` (1.2).** A block by path wins over an allow for the whole site, and the rest of the site can be closed.

| What was tried | Result |
|---|---|
| Paths with `..`, `%2e%2e`, `..%2f`, `%252e%252e` | Blocked, or refused by sbx as not valid |
| `*` and `[!x]` in a pattern | One part of a path. `**` stands for several parts only when it is a whole part. `{a,b}` works. `?` is refused |
| Letter case | sbx compares paths without looking at it, so no rule can close `/BACKEND-API/…` and keep `/backend-api/…` open |
| `/backend-api/codex/**` allowed as a whole | Also lets through `..;/`, `..%5c`, `...` and `%00` after it. `..%5cme` was answered with a redirect to another part of the site, which is blocked |
| Only `POST /backend-api/codex/responses`, on a machine that allows `**.chatgpt.com` | Eight blocks close 57 other paths of a test server. What passes are other spellings of the same path: another letter case, `//`, `/./`, `%62` for a letter, `%2f` for a slash, and a `/` or a question mark after it |
| Those spellings at the real `chatgpt.com` | `//` reaches the same endpoint. `%2f` gives a redirect. Another letter case gives the public web page with the status 405, which has nothing of an account |

With an API key stored, sbx puts it into requests to `chatgpt.com` too, and OpenAI refuses it there with `api_key_not_supported`.

**Codex 0.175.0 (1.3).** It starts in the image without Node. The download of 156 MB took 3 seconds and the unpacking 2. From the start to the answer to `initialize` it took between 0.1 and 0.2 seconds, and 1.1 the first time. Closing the rest of `chatgpt.com` took 0.6 seconds for eight rules.

- With an API key it uses WebSockets first. After refusals it goes on with HTTPS. With the provider for the plan it only sent `POST …/responses`, also to shorten a long conversation.
- With the switches of decision 6 its requests offer no web search, also with `web_search = "live"` in the `.codex/config.toml` of the folder. Without them they do. The offer is not a tool in the list, but a part of the description of another tool (`web__run`).
- Without the switches it tried `github.com`, `api.github.com` and `chatgpt.com`, and sbx blocked them.
- The key `projects."<folder>".trust_level` is ignored on the command line. `projects={"<folder>"={trust_level="trusted"}}` works.

**The messages (1.4).** `initialize`, `initialized`, `config/read`, `thread/start`, `mcpServerStatus/list`, `turn/start`, then the notifications, up to `turn/completed`. After the input was closed Codex ended with 0 within half a second. A cancel (`turn/interrupt`) ended a running command and gave a turn with the status `interrupted`. A conversation went on after the sandbox was stopped and started. What differs from what this design expected:

- After `thread/resume` Codex first repeats the last figures of the earlier turn, under the id of that turn. After `thread/fork` it does not.
- It sends notifications that Archon does not read, such as `remoteControl/status/changed`, `configWarning` and `thread/status/changed`.
- `account/rateLimits/updated` has `primary` and `secondary`, each with `usedPercent` and `resetsAt` in seconds. The message at a used up plan names the reset as a text too.

**The sign-in to a plan (1.5).** The run was unattended, so the maintainer was not asked, and the plan was tried with a stand-in only.

## Decisions during implementation

**D1. Only one address of `chatgpt.com` is open, not a folder.** Decision 5 opens the path `/backend-api/codex/`. In the experiment, text after that path passed sbx's rules and could make the server look at another part of the site, for example `..%5cme`. So a step on a plan can only send `POST` to `/backend-api/codex/responses`, and Codex needs nothing else, also to shorten a long conversation. I did not keep the whole folder, because the rest of the site would then depend on how OpenAI's server reads odd paths. The spec "Only Codex's part of ChatGPT" gives the answer. **Always**, for a step on a plan. To undo: "revert D1" opens the folder again in `src/sandbox/sites.ts`.

**D2. The tokens of an earlier turn are not counted again.** Decision 8 takes the first total less the first request as the start of a step. After `thread/resume`, Codex first repeats the last figures of the earlier turn, so that rule would count that request twice. The factory now takes every figure that comes before the step's own turn as the start. I did not compare the ids of the turns, because the order alone is enough and cannot be changed by a later version. The spec "Tokens of Codex are recorded" gives the answer. **Common**: every step that continues a conversation. To undo: "revert D2" changes the count in `src/sandbox/codex-step.ts`.

**D3. The worktree is made a trusted folder with another form of the switch.** Decision 6 asks for the worktree as a trusted folder. Codex 0.175.0 ignores the form `projects."<folder>".trust_level` on the command line, and says so. The factory uses `projects={"<folder>"={trust_level="trusted"}}`, which works. Writing it into `~/.codex/config.toml` was the other option, but an agent can change that file. The experiment gives the answer. **Always**. To undo: "revert D3" changes one argument in `src/sandbox/codex-step.ts`.

**D4. A step for Codex forbids a `model` that Archon looks up in its settings.** Archon can read a `model` such as `@reviewer`, `small`, `medium` or `large` from its settings. The model that it finds there can belong to the other agent, and it wins over `provider`. The design relied on a check at the start of the step, which sees only whether the sandbox has Codex. So a step that names Claude Code and `denied_tools` could still run Codex, which ignores that key. The factory now refuses such a `model` in a workflow that has a step for Codex, and names the step. I did not refuse it in every workflow, because workflows for Claude Code alone use it today, and there the step itself refuses Codex. The spec "No option that Codex ignores" gives the answer. **Rare**: it needs an alias in the developer's settings or in the approved settings of a repo. To undo: "revert D4" removes the check in `src/engine/workflows.ts`.

**D5. The engine tells the step that the run has a step for Codex.** Decision 6 lets a step for Codex fail in a sandbox that was made without Codex. But a sandbox keeps Codex for the later runs of the ticket. A later workflow without a step for Codex could then still start it through an alias. The engine now sets the variable `WOZKA_CODEX` for Archon, only for a run whose workflow names Codex, and the step refuses to start without it. I did not look the workflow up again in the step, because an agent step does not know which workflow it belongs to. The spec "Codex only where the developer switched it on" gives the answer. **Rare**, as in D4. To undo: "revert D5" removes the variable in `src/archon.ts` and the check in `src/sandbox/codex-step.ts`.

**D6. A step without a `provider` always runs Claude Code.** The factory's check takes such a step for Claude Code. With two agents in the package Archon has no agent of its own choice any more, so such a workflow would pass the check and then fail. The settings of a repo could also choose Codex for it. The factory now writes `assistant: claude` into the settings that it gives each run, and these win over all others. I did not demand a `provider` in every step, because that would refuse workflows that work today. The spec "Only the two agents" and the check in decision 6 give the answer. **Common**: every workflow of a developer that names no agent. To undo: "revert D6" removes the line from `RUN_CONFIG` in `src/engine/archon-engine.ts`.

**D7. The settings that Archon sends for a conversation are cut to a list too.** Decision 3 lists the messages that pass, and removes one field. Archon can also send settings with a conversation, and these win over the arguments of decision 6. So a setting such as `web_search: live`, or a server with a key in it, would go in. The factory now passes only the fields that Archon needs, and writes `web_search`, `apps` and `plugins` as off each time. I did not refuse a conversation with other settings, because a new version of Archon would then stop every step. The specs "No credential goes in" and "What sends data elsewhere is off" give the answer. **Not today**: no workflow that the factory allows can make Archon send them. To undo: "revert D7" passes the settings on as they come, in `src/sandbox/codex-talk.ts`.

**D8. A step fails with what to do when OpenAI refuses the sign-in.** sbx keeps a plan and an API key under one name, and it can use the key where only the plan works. OpenAI then refuses, and its text says nothing about sbx. The factory adds one sentence with the commands of sbx to that message. It also removes everything that looks like a key, because OpenAI repeats the start and the end of a key. I did not refuse the run before it starts, because sbx does not say for certain which sign-in is stored. Decision 5 gives the answer. **Rare**: both sign-ins are stored, or one has ended. To undo: "revert D8" removes the sentence in `src/sandbox/codex-talk.ts`.

**D9. Codex that does not end by itself after its turn is a success.** Decision 4 closes the input of Codex after the turn, waits 10 seconds and then stops the sandbox. It did not say how the step ends when Codex does not stop in that time. The step then succeeds if the turn has ended, because Archon already has the result. A step whose turn has not ended fails. I did not fail both, because one slow end would then throw away finished work. Decision 4 gives the order. **Rare**: Codex ended within half a second in every trial. To undo: "revert D9" changes one line in `src/sandbox/codex-step.ts`.

**D10. The factory empties `/etc/codex` in the sandbox before each step of Codex.** Decision 6 says that the factory's `-c` arguments win over every file. A test with the real Codex showed that this is wrong: `/etc/codex/managed_config.toml`, its settings for a whole machine, wins over them. An agent with root could so switch web search on for a later step of the same ticket. The factory now removes that folder with root before each start, and the step fails if the folder cannot be removed. Steps of a ticket take turns and the sandbox is stopped between them, so no other step can write the file again before Codex starts. I did not make a new sandbox for each step, because that costs minutes and loses what the conversation needs. The spec "What sends data elsewhere is off" gives the answer: no file of the sandbox can switch one on. **Rare**: it needs an agent that uses root to write this file. An agent with root can still replace Codex itself, or send its own request. To undo: "revert D10" removes `clearMachineSettings` in `src/sandbox/codex-step.ts`, and the spec does not hold any more.

**D11. The trials with a real account were left out, as the tasks allow.** Tasks 1.5 and 6.2 need the maintainer to sign in to their ChatGPT plan, and to allow short trials that use it. This run was unattended, so nobody was asked, and no OpenAI account was used. I used the fallback that both tasks name: stand-ins, a made-up key, and a server in the place of the model. `docs/codex.md` says what was never tried: the sign-in to a plan, a valid key, and a real model. I did not wait for an answer, because no other task depends on it. The tasks give the answer. **Always**: until somebody tries it, nobody knows that a plan works here. There is nothing to undo: after `sbx secret set openai --oauth`, `WOZKA_TEST_CODEX_MODEL=1 bun run test:sandbox` makes the trial.

**D12. A default model that Archon looks up is refused beside a step for Codex.** Archon's settings can name a default model for each agent, for steps that name none. When that default is an alias such as `@review`, it can belong to the other agent, and Archon then starts that one. D4 checks only the workflow, so it did not see this. Before a run whose workflow has a step for Codex, the factory now reads Archon's settings, the developer's and the repo's approved ones, and refuses such a default with the agent named. I did not refuse it for workflows without Codex, because there the step itself refuses Codex (D5). The spec "No option that Codex ignores" gives the answer. **Rare**: it needs an alias as the default model in those settings. To undo: "revert D12" removes `assertModels` in `src/engine/archon-engine.ts`.

**D13. `wozka watch` shows a fixed sentence of the factory for a failed step of Codex.** The specs want the reason in `wozka watch`. It shows only the first line of the engine's message, which until now said no more than that the run failed. The rest is text of Archon, in which an agent can have written anything. The engine now looks in that text for the factory's own sentences: the time of the reset, no credit left, a refused sign-in, and why a step did not start. It adds only the sentence that it finds. I did not show OpenAI's own message, because an agent could then put its words into the factory's log. The specs "A limit of OpenAI fails the step" and "The sign-in is not valid" give the answer. **Common**: a used up plan. An agent can still print one of these sentences itself, and `wozka watch` would then name a wrong reason for a failed run. To undo: "revert D13" removes `codexReasonIn`.

**D14. An attempt that sbx did not log is made again, up to three times in all.** Before each agent step the factory tries addresses that have to be blocked, and wants each attempt in sbx's log. This change adds the addresses of the other providers to that check. In the sandbox suite and in trials, about one check in seventy failed right after a start, because one attempt was in no log. It also happened for an address that was checked before this change, and to wait for the log for five seconds did not help. The factory now makes only the missing attempts again, and still starts nothing when one stays out of the log or gets out. I did not leave out addresses, because the spec "Each step reaches its own agent's provider only" wants them tested. The rule of the check stays the same: each address was blocked, and sbx logged it. **Common**, by that figure: a factory with many steps would see it every day. To undo: "revert D14" restores `src/expect-blocked.ts`.

**D15. The engine writes the program for Codex when it is missing.** The installer and the update write `bin/codex`, which Archon starts in the place of Codex. But an update is carried out by the older release, and that one does not know this file. The first step of Codex after such an update would fail. The engine now writes the file before a run with a step for Codex when it is not there. I did not change the update, because the release that carries it out is already installed. The spec "Archon gets the factory's Codex", scenario "After an update", gives the answer. **Common**: once for each developer who updates from a release before this change. To undo: "revert D15" removes the line in `src/engine/archon-engine.ts`, and a second `wozka update` is then needed.

**D16. Seven long test files are split, and the tests for Codex have files of their own.** Tasks 4.1 and 4.2 name `test/ticket-sandbox.test.ts` and `test/engine.test.ts` for the new tests, and task 6.3 wants no test file above four minutes. In a full run, with one or two sandbox tests beside it for a part of the time, seven files were above that limit. Three of the seven were above it without this change too, in a run on the same evening and the same computer. The tests for Codex are now in `test/ticket-codex.test.ts` and `test/engine-codex.test.ts`, and a part of each of the seven files moved to a new file beside it, as `docs/testing.md` says. The tests moved as they were: no test was left out or changed. I did not raise the limit, and I did not leave the long files as they were, because the task does not allow it. **Common**: each full run of the tests. To undo: "revert D16" puts the tests back into the old files, and the names in `docs/` with them.

**D17. Two end-to-end test files wait up to a minute for Archon, not 15 seconds.** `e2e/superproject-archon.test.ts` and `e2e/engine-git.test.ts` let one step work until Archon has looked at the worktree for another step. In a full end-to-end run on a busy computer five of these tests failed, because the wait of 15 seconds in `e2e/side-by-side.ts` ran out first. With a wait of half a second two of them fail in the same way each time. The wait now has a limit of 60 seconds, and still ends as soon as Archon has looked, so a normal run is not slower. I did not make the groups of tests run one after another, because that costs minutes in each run. The file is not a part of this change otherwise. **Rare**: it needs a busy computer. To undo: "revert D17" puts the limit back in `e2e/side-by-side.ts`.
