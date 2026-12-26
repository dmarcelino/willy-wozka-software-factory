# The engine

The engine starts, cancels and reads the runs of tickets, and forgets them when a ticket ends. The code is in `src/engine/`: `engine.ts` is the interface, and `archon-engine.ts` its one implementation on Archon. No other part of the factory starts a run of Archon's, and `test/engine-boundary.test.ts` fails when a file outside `src/engine/` tries. Only `src/transition.ts` and `src/smoke-test.ts` still ask Archon about runs, for an update.

`wozka watch` uses it, through the dispatcher ([poller.md](poller.md#runs)), with `raiseAgain: false`: it ends its runs itself on a signal, and then ends. The ticket's commands come later.

## The four calls

```ts
import { type Engine, EngineRefused } from '../src/engine/engine.ts';

/** Starts a run of `workflow` for a recorded event, and says how it went. The engine is an `ArchonEngine`. */
export async function runFor(engine: Engine, event: number, workflow: string): Promise<string> {
  try {
    const result = await engine.start({ event, workflow, wish: { repo: 'github.com/acme/webshop', title: 'Cart' } });
    if (!result.started) return `Not started: ${result.why}`;
    return `${result.run.workflow}: ${result.run.state}${result.error === undefined ? '' : `. ${result.error.message}`}`;
  } catch (error) {
    if (error instanceof EngineRefused) return `Refused (${error.check}): ${error.message}`;
    throw error;
  }
}
```

| Call | Does | Answers |
|---|---|---|
| `start({ event, workflow, wish })`, or `start({ event, workflow, triage })` for a [triage](#a-triage-start) | Starts a run of `workflow` for a recorded event, and resolves when the run has ended | `started: true` with the run's record. Otherwise `why`: `handled`, `own`, `paused` or `full`. Throws an `EngineRefused` for a check before the admission |
| `cancel(ticket)` | Ends the active run of a ticket, from any process of the factory, and resolves when the end is recorded | `cancelled: true` with the run's record, or `cancelled: false` when no run was active |
| `status(ticket)` | The latest run of a ticket | Its record, or `undefined` when the ticket never had a run |
| `forget(folders)` | Removes Archon's project folders of these folders, a ticket's worktree and triage copy, once the ticket has ended or starts over: [what Archon keeps](#what-archon-keeps). Call it only while nothing runs there | The project folders it removed |

What a caller does with each answer:

| Answer | The event | What to do |
|---|---|---|
| `started: true` | Done | Read `run.state`. `error` says why the run failed or was refused, when the factory knows: show it to the developer. A `NotApproved` names the command that approves |
| `handled` | Done or set aside already | Nothing |
| `own` | Set aside now: a comment of the factory's own caused it | Nothing |
| `paused` | Still new | The ticket waits for the developer. `notice` says why its notice was not posted, when it was not |
| `full` | Still new | Try again later: as many runs as `parallel` are active on the machine |
| `held` | Still new | Try again after `hold.until`: the [budget](usage.md) holds all runs, or the run to continue waits for a limit. `hold.for` says which |
| `EngineRefused` | Still new, nothing counted | Show the message. `check` says which check refused: `event`, `stopping`, `config` (also for a step for Codex that cannot run), `update`, `active`, `token` (also for the GitHub App that posts) or `workflow` |

Tests: `test/engine.test.ts`, "a run starts only for an admitted event", "a paused ticket is told", "checks before the admission", `test/engine-end.test.ts`, "the parallel limit".

## The order of a start

1. Read the event. A start is always for a recorded event, which gives the ticket. Refuse when the process is stopping after a signal.
2. Read `parallel`, `budget`, `author` and `codex` from `~/.wozka/config.yaml`, at each start: a change counts from the next run ([configuration.md](configuration.md)).
3. End the runs left behind by a process that was killed (see [After a crash](#after-a-crash)).
4. Refuse during an update: its journal, or Archon's hold.
5. Refuse when a run of the ticket is active, for work or a triage.
6. Check the GitHub token of each repo of the ticket. Where the configuration names [a GitHub App](github-app.md) for the owner of a repo that the run may change, look the app up there too: its key, whether it is installed on that repo and not suspended, and its rights. When it cannot be used, the start is refused as `token`, with what to do (`test/engine.test.ts`, "the app of the owner"; for a submodule `test/superproject-start.test.ts`, "the app of the owner").
7. Write the folder of the run and check the workflow (see [The workflows of a run](#the-workflows-of-a-run)). When it or a child workflow has a step for Codex, refuse as `config` unless the configuration has [`codex`](codex.md), with the step and the key named, and unless sbx has the sign-in to OpenAI that `codex` names, with the command that stores it. The folder is removed again (`test/engine-codex.test.ts`, "not switched on" and "no sign-in stored"; "wozka watch says each reason once…").
8. Take the ticket's lock, refuse when an update began or a signal came meanwhile, and admit the run. The admission checks the event, the pause, the budget and `parallel`, and records the run, all in one transaction of the [state](state.md).
9. Open the ticket's sandbox and worktree, call the request's `prepare` when it has one ([below](#what-a-run-for-work-is-given)), and run Archon in the foreground: `workflow run <name> --cwd <worktree> --no-worktree --workflow-source <folder of the run> --config <a file there>`. A triage opens its triage sandbox in their place, and adds `--folder`: its copy has no `.git`, and Archon runs in a folder that is no git repository only as a project of the kind `folder`. [A triage start](#a-triage-start).
10. Check the worktree after the run, record the outcome while the lock is still held, and remove the folder of the run.

Steps 1 to 7 refuse with an `EngineRefused`, and nothing is counted. From step 8 on, every start has a record.

Archon gets only the factory's own environment, [a `git` for this run](worktrees.md#the-git-of-a-run), the place of `git-lfs` and `sbx`, and the `author` of `config.yaml` for a host step that commits. Nothing else of yours reaches it, and the shell of a host step does not read your `~/.bashrc` (`test/factory-folder.test.ts`, "escape: the shell of a step"). Without an `author`, a run starts, and a step that commits fails with a message that names the key. Tests: "what every run gets".

Only for a workflow with a step for Codex does the ticket's sandbox get Codex, and is Archon given `WOZKA_CODEX=yes`, without which no step of Codex runs. A sandbox made without Codex is made again, and one that has it keeps it (`test/engine-codex.test.ts`, "switched on").

## What a run for work is given

```ts
await engine.start({ event, workflow: 'bugfix', wish, prepare: worktree => prepareWork(options, ticket, worktree.folder, 'bugfix') });
```

`prepare` gets the opened worktree after `openTicket`, with the sandbox stopped, and before Archon starts. It writes what the run's agents read; the dispatcher writes the ticket into `.wozka/in/` with it ([workflows.md](workflows.md#what-the-agent-reads)). What it throws records the run as `failed` with that error, and Archon does not start. Tests: `test/engine.test.ts`, "a prepare for a run for work".

## A triage start

```ts
await engine.start({ event, workflow: 'triage', triage: { repo, prepare, answered } });
// Among several repos, of which the triage chooses one:
await engine.start({ event, workflow: 'triage', triage: { repos, prepare, answered } });
```

The same order as any start up to the admission, with these differences:

- No worktree and no sandbox for work are made. The ticket's triage sandbox is opened with `openTriage`, which checks the base branch's `.archon/` content first: unapproved content records the run as `refused` with `not-approved`, and no step runs. Archon runs with `--cwd` at the triage's copy of the base branch, which nothing in the sandbox can write to.
- With several `repos`, the token of each is checked, the content of each has to be approved, and the triage's folder holds a copy of each. The run's workflows are then the factory's and yours alone: a repo's `.archon/` is approved for that repo, and the work may be for another (`test/jira-repos.test.ts`). `prepare` finds in `copies` which folder is which repo.
- `prepare` gets the place of the triage, with the sandbox stopped: the copy (`folder`), `input`, `answer` and the folder of the run's workflows (`source`). It writes the input there. `answer` is empty by then. An agent reaches them as `../input/` and `../answer/` ([sandboxes.md](sandboxes.md#a-triage)).
- When Archon's run succeeded, the triage sandbox is stopped, and then `answered` reads the answer. What it throws makes the run `failed` with that error. What it returns is written in the transaction that records the end, so a route and the run's end are written together or not at all.
- A ticket never has a triage and a run for work at once: each takes its own lock and then checks the other's, and a start while either is active is refused with `active`.

Tests: `test/engine-end.test.ts`, "a triage start".

## Outcomes and reasons

| State | Reason | When |
|---|---|---|
| `running` | | Admitted, and not ended yet |
| `succeeded` | | Archon ended with success, and reports the run as completed |
| `failed` | | Archon ended otherwise, or the factory could not run it |
| `failed` | `unknown-status` | Archon reported a status the factory does not know, also when it ended with success |
| `cancelled` | | Ended by `cancel` |
| `cancelled` | `stopped` | The process that held the run was stopped: SIGINT, SIGTERM or SIGHUP |
| `refused` | `not-approved` | The repo holds content that can start programs on your machine and that you did not approve ([sandboxes.md](sandboxes.md#what-a-repo-may-do-on-your-machine)) |
| `refused` | `update` | An update began between the admission and Archon |
| `interrupted` | `time-limit` | The run took longer than its time limit, 4 hours |
| `interrupted` | `usage-limit` | A step met a limit of the Claude plan or the budget ([usage.md](usage.md)). The record says until when the run waits, as `waitsUntil`, and `wozka watch` continues it after that |
| `interrupted` | `left-behind` | The process that held the run was killed, and a later start or cancel ended it |

A run ends once: a second end does not change it. Archon keeps its own record of each run, which `archon workflow get <id>` shows. Archon's id of a run is in its record as `engineId`. Tests: "the status of a ticket's runs", "a time limit per run".

## Ending runs

A run belongs to the process that started it: Archon runs in the foreground, as a child of that process, in a process group of its own.

- **`cancel`** asks the holder, through the state, to end the run. The holder sends SIGINT to Archon's group, and SIGKILL when it has not ended a minute later. Archon then ends its steps and records the run as `failed` with the signal as its reason to stop: Archon has no other way to end a run in the foreground. No further step runs, the sandbox is stopped and the `.git` file is checked, as after every run.
- **SIGINT, SIGTERM or SIGHUP** to the holder, for example Ctrl-C: it ends its runs the same way, records them as `cancelled` with `stopped`, and then ends with the same signal. An owner that ends on the signal itself, such as `wozka watch`, passes `raiseAgain: false`: the engine then leaves the process running once its last run is recorded ("with raiseAgain false, the owner ends on the signal").
- **The time limit** ends a run the same way, and records it as `interrupted` with `time-limit`.
- **A limit of the Claude plan** ends a run the same way. The agent step records until when the run waits, and the holder sees that at its next look, within about 2 seconds. A cancel, a stop or the time limit that came first keeps its own outcome. No run of Archon's is left waiting: a waiting run is a row in the [state](state.md), and holds no process, sandbox or place. `test/engine-limit.test.ts`, "a run that met a limit of the plan".

Each run is given a file with settings, `run-config.yaml` in its folder (`--config`), which count before those of the repo. They count before those in Archon's data too (read in Archon's source, not tried). It holds two:

- `assistant: claude`: a step that names no `provider` runs Claude Code, also when the repo's approved `.archon/config.yaml` says `assistant: codex` (`e2e/codex.test.ts`, "a step that names no provider").
- `workflows.autoResumeOnQuotaReset: false`: by default Archon itself sleeps within a run until a limit of the plan resets. So when Claude Code says a limit in a way that the agent step does not know, the run fails in place of sleeping ("every run is given the file that switches off Archon's own waiting for a limit", and with the real Archon `e2e/usage-limit.test.ts`).

A used up plan of OpenAI holds nothing: the run fails. The first line of its `error` then says why in a fixed sentence of the factory, and `wozka watch` shows that line: a used up plan, with the time of the reset when Codex reported one, no credit left, a refused sign-in, or why the step did not start. It holds only the factory's words: the lines after it are Archon's output, which can hold an agent's text (`test/engine-codex.test.ts`, "a failed step of Codex…"; `e2e/codex.test.ts`, "…the run fails and does not wait…"). An agent that prints one of these sentences can make the line name a wrong reason.

Tests: "cancelling a run", "a run ends with the factory", and in `e2e/engine.test.ts` "one run, end to end".

### After a crash

When the holder was killed, Archon goes on with the run until the next start or cancel. That one finds the run recorded as running while nobody holds the ticket's lock, and:

1. sends SIGINT to the Archon that runs it, found by Archon's record of its process, and SIGKILL a minute later;
2. abandons the run in Archon when its process is gone, which Archon records as cancelled;
3. records it as `interrupted` with `left-behind`, before the next run starts.

A run killed right after the admission, before Archon started, is recorded the same way. You do not have to do anything. To end such a run before the next start, cancel the ticket's run.

An update waits for runs: it refuses while Archon has a run running or waiting, and while a run that the state records as running still holds its ticket's lock. A run waiting under Archon's hold of an update starts when the hold is lifted.

## The workflows of a run

Archon takes the workflows of a run only from the folder that the engine writes for it, in `~/.wozka/runs/`:

| Comes from | Where |
|---|---|
| The workflows and commands the factory comes with | Compiled into the program |
| Yours | `~/.wozka/workflows/` and `~/.wozka/commands/`, files named `<name>.yaml` and `<name>.md` |
| The repo's, once you approved them | `.archon/workflows/<name>.yaml` and `.archon/commands/<name>.md` of the repo's latest base branch, when you approved exactly that `.archon/` content with `wozka approve` |

One of yours with the name of the factory's takes its place, and one of the repo's takes the place of both. The repo's files count only while their content is the one you approved: after a change on the base branch the guard refuses the run until you approve again, and a ticket's worktree adds nothing (`test/workflow-source.test.ts`, "approved repo workflows"). The folder is fixed for the run: a change to yours counts from the next run. Archon's own workflows and commands are switched off, and nothing in the worktree counts, not its `.archon/` folder and not a pack in its root. Of the repo, only the approved workflows and commands above count, never its `.archon/config.yaml` or scripts. Links are refused, and other files are left out with a warning.

Tests: `test/workflow-source.test.ts`, and in `e2e/engine.test.ts` "the factory names the workflows of every run".

### What a workflow may use

Before every run, the engine checks the workflow and every child workflow it starts. A workflow that does not pass starts nothing and counts nothing. The rules:

- **No step beside an agent step.** An agent step is a `prompt` or a `command`, and a child workflow that has one, at any depth, counts as one. A host step (`bash`) or a child workflow that could run at the same time as one would read what the agent writes before the factory checks it. Let one depend on the other.
- **No child workflow after a failed step.** A child workflow runs only with the default `trigger_rule: all_success`, and only when no step before it has another rule: such a step passes a failure on as a success.
- **No output of a step in a host step's script.** Archon puts the text of `$<step>.output` into the script, and in quotes or a heredoc an agent's text could run as a command on your machine. Let the agent write a file in `.wozka/out/` and read that.
- **No MCP file from the run's folder.** An agent step that names an `mcp` file is refused.
- **Two agents.** `provider` is `claude` or `codex`. A step for Codex has none of the keys that Archon does not apply to Codex, and is not in a triage. Beside one, no step has a `model` that Archon looks up in its settings, and those settings have no such default model (`assistants`; `test/engine-codex.test.ts`, "a default model that Archon looks up…"): [workflows.md](workflows.md#your-own-workflow-or-command), "Which agent a step runs".
- **Only what is on the list.** Steps: `prompt`, `command`, `bash`, `workflow` and `cancel`. The keys of a workflow and of a step are listed in `src/engine/workflows.ts`. A child workflow with `isolation` or `fan_out`, and Archon's own waits, loops, includes, hooks and settings of a worktree or sandbox are refused.
- **Fail closed.** A key that a later Archon added, a missing workflow or command, a file that cannot be read, and steps that depend on each other in a circle are refused, with what is wrong named.
- **Every workflow file names itself.** Archon finds a workflow by the `name` in its file, not by the file's name, and takes the first it finds. So every file in the folder of a run, also one the run does not use, has to name the workflow after its file, or no run starts.

A refusal names the workflow, the steps and the rule, and holds no text of the file beyond names:

```
The workflow fix cannot run: the child workflow review can run at the same time as the agent step code. Let one depend on the other. Nothing was started.
```

Tests: `test/workflow-check.test.ts`, and in `e2e/engine.test.ts` "the check of a workflow, with its controls". The lists were read from the pinned Archon; read them again when Archon is pinned again ([testing.md](testing.md#look-at-archons-workflow-format)).

## What Archon keeps

Archon treats each worktree folder as a project of its own, in `~/.wozka/archon-home/workspaces/_local/<folder>/`: a link to the worktree, the logs and artifacts of its runs, and the frozen workflows of each run, about 1 MB a project. The database keeps a row for every run.

- `archon workflow cleanup [days]` removes the runs that ended more than that many days ago, 7 by default, with their logs, artifacts and frozen workflows.
- `archon workflow cleanup --retention --yes` removes the files of runs that ended more than 14 days ago, and keeps their rows. Without `--yes` it lists them.
- `archon home status` shows what each project holds.
- No command of Archon's removes a project. The factory does, when a ticket ends or starts over ([review.md](review.md)), and when a triage copy goes: the engine's `forget` reads `archon project list --json` and removes the folder of each project whose folder is one of the ticket's, a worktree or the copy of a triage, with all it holds. It checks that `workspaces` and the folder above each project are real folders, and removes a link as a link, never what it leads to (`test/ticket-close.test.ts`, "Archon's folders are removed without following a link"). The project's rows in Archon's database stay.
- A triage copy is a project of the kind `folder`, in `workspaces/_folder/code/`, then `code-2` and on, because every copy's folder is named `code`; it holds no link. A worktree is a project of the kind `repo`, in `workspaces/_local/<folder>/`, with a link `source` to the worktree (`e2e/engine.test.ts`, "Archon's project folders").
- A triage copy's project goes with the copy: when triage routes the ticket, when the issue is closed in `questions`, and when a triage replaces the copy with one for a newer base commit (`test/triage.test.ts`, "Archon's folder of a triage copy goes with the copy").

## What a caller has to do

- **Start runs only through the engine.** It names the workflows, keeps the `.env` of a worktree out of Archon (it never uses `--detach`) and records every run.
- **Pass the recorded event.** A start is for an event, so the same comment never starts two runs.
- **Show the `error` and the `EngineRefused` messages.** They say what to do.
- **Keep the process that holds a run alive until the run ends**, and stop it with a signal, not SIGKILL: a run left behind goes on until the next start or cancel.
- **Treat the files in the worktree as an agent's**: [worktrees.md](worktrees.md), "Look at a worktree safely".
