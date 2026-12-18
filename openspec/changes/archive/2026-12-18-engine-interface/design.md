# Design

## Context

See `proposal.md` for why. What exists, and what this design builds on:

| Part | What it does today |
|---|---|
| `src/archon.ts`, `Archon` | Starts the pinned Archon with an environment built from nothing, from the empty launch folder, and refuses when Archon's `.env` sets a variable of the factory. `run` waits for the end with a time limit. Takes `author`, `gitLfs` and `sbx`, but `liveArchon` passes none of them |
| `src/exec.ts` | Starts a program in a process group of its own, can signal the group, and ends it with SIGTERM and then SIGKILL after a grace time |
| `src/sandbox/ticket-sandbox.ts`, `duringRun` | Takes the ticket's `active` lock without waiting, opens the ticket (worktree, guard, sandbox), lets the caller run Archon, and checks the `.git` file and the worktree once more at the end. A `NotApproved` comes out of it |
| `src/sandbox/locks.ts` | `active`, `run` and `sandbox` locks per ticket. `isHeld` tells whether another process holds one |
| `src/state/admission.ts`, `admitRun` | One transaction: event new, not the factory's own comment, ticket not paused and under its limits, run counted, event done |
| `src/host-steps/host-steps.ts`, `noticePause` | Posts the notice of a pause once per pause |
| `src/transition.ts` | `wozka update` writes `update.json`, sets Archon's hold with `HOLD_REASON`, waits until Archon has no running or pending run, and lifts the hold at the end |
| `e2e/agent-step.test.ts` | Shows on the real Archon that SIGINT or SIGKILL to Archon, and `archon workflow cancel` of a detached run, each end the run with the sandbox stopped and the `.git` file restored |
| `e2e/repo-guard.test.ts` | Shows the facts about `--workflow-source`: the factory's workflow wins over the worktree's of the same name, a pack in the root is ignored with it, and a child workflow with `trigger_rule: all_done` reads what an agent wrote |

A workflow source is a folder whose `.archon/workflows/<name>.yaml` files are the workflows (`sourceOf` in `e2e/repo-guard.test.ts`). Steps of the pinned Archon, as the tests write them: an agent step has `provider` and `prompt` or `command`; a host step has `bash`; a child workflow has `workflow`; `depends_on` orders them; `trigger_rule` says when a step runs after the steps it depends on.

## Goals / Non-Goals

**Goals:**

- One module that every later piece uses to run a workflow on a ticket, which keeps every rule earlier pieces handed on.
- Runs that cannot outlive the factory for long, cannot exceed the machine's limits, and leave a record of how they ended.
- A check of a workflow's shape that fails closed when Archon adds something.

**Non-Goals:**

- Choosing a workflow for an event, and a loop that takes events from the store (14).
- Runs of triage. `openTriage` gives the folder; how a triage run is started through the engine comes with piece 14, which can add a start for the triage folder on the same pattern.
- Following a run step by step. Archon's console and its logs show that.
- Making the engine replaceable beyond the interface: one implementation, for Archon.

## Decisions

### 1. Where the parts are

| File | What |
|---|---|
| `src/engine/engine.ts` | The interface: `start(request)`, `cancel(ticket)`, `status(ticket)`, the outcomes and reasons, and `EngineRefused` for a start that a check before the admission refused |
| `src/engine/archon-engine.ts` | The implementation on Archon: the order of decision 2, holding the run (3), ending it (4, 5) |
| `src/engine/workflows.ts` | Writing the source of a run (6) and checking its shape (7) |
| `src/state/runs.ts` | The records of runs (8) |
| `test/engine-stand-in.ts` | A stand-in that runs a workflow as a script, for the tests of later pieces |

`start` resolves when the run has ended, with its record. A caller that runs several tickets at once calls it for each without waiting.

A test lists every source file that calls `workflow run`, `workflow cancel` or `workflow runs` and allows only `src/engine/`, `src/smoke-test.ts` and `src/transition.ts` (which looks for active runs before an update).

- **Alternative: let callers build Archon's arguments**, as the example in `docs/sandboxes.md` does. Every caller would have to remember `--workflow-source`, `--no-worktree` and no `--detach`. The example moves to the engine.

### 2. The order of a start

1. Read the machine configuration with `readMachineConfig`: limits, `parallel`, `author`. A mistake refuses.
2. Clean up runs left behind (decision 5).
3. Refuse when `update.json` is there or Archon's hold is set.
4. Refuse when the ticket's `active` lock is held.
5. Check the token with `GitHub.checkToken` for the repo of the request.
6. Write the source of the run into a new folder and check the workflow (decisions 6 and 7).
7. `admitRun` with the limits, `parallel` and the workflow. It records the run as running in the same transaction (decision 8). Refused as handled or own: return that. Refused as paused: `noticePause`, then return that. Refused as full: return that.
8. Rename the source folder to the run's id, under `runs/` in the factory's folder.
9. Check again that no update has begun, then `duringRun` with the request's wish, and in it start Archon (decision 3).
10. Map the end to an outcome (decision 9), record it, and remove the run's folder.

Steps 3 to 6 change nothing, so a refused event stays new (`EngineRefused` names the check). From step 7 on, every way out records an outcome: an error of `duringRun` is `refused` with `not-approved` for a `NotApproved`, `busy` when the `active` lock was taken meanwhile, `update` when Archon refused because of its hold, and `failed` otherwise.

The update cannot slip in between: it writes `update.json` before it sets the hold, and Archon refuses a new run under the hold. A run that reached Archon before the hold makes the update wait, because the update looks for running runs. The update's check for quiet also looks at the runs recorded as running whose `active` lock is held, so the time in `openTicket`, before Archon is started, counts as a run too.

- **Alternative: take the factory's lock for a moment to see whether an update runs.** A `wozka update` at that moment would be refused as "another update is running".

### 3. Holding a run

Archon is started with `Archon.start`, new beside `run`: it returns a handle with the process, its end and `signal`, using the process group of `exec`. The arguments are `workflow run <name> --cwd <worktree> --no-worktree --workflow-source <run folder>`. The environment gets `author` from the configuration, `gitLfs` from `findGitLfs`, and `sbx` from the driver's program.

While it runs, the engine:

- learns Archon's id of the run, and records it: the one run in `workflow runs --all --status running` whose `working_path` is the worktree's folder and whose `metadata.execution_owner.pid` is the process the engine started. Tried on the pinned Archon on 18 December 2026 with two runs of one workflow in two folders (`e2e/engine.test.ts`, "a run started in the foreground is found by its folder and the process that runs it");
- reads the record every 2 seconds for a cancel asked by another process (decision 4);
- keeps a timer for the time limit.

- **Alternative: `--detach` and polling.** It reads `.env` files in the worktree (piece 8), and the run would not end with the factory.
- **Alternative: Archon's API.** See the proposal.

### 4. Cancelling

`cancel(ticket)` records that a cancel was asked on the ticket's running run. The process that holds the run sees it within 2 seconds and ends Archon as in decision 5. When no process holds the `active` lock, the run was left behind, and `cancel` cleans it up itself. A ticket without a running record: nothing changes, and `cancel` says so.

Ending Archon is SIGINT to its process group, which the e2e tests of piece 7 show leaves the sandbox stopped and the `.git` file restored, then SIGKILL after 60 seconds. `duringRun` then makes its own check of the `.git` file and the worktree, as after every run.

- **Alternative: `archon workflow cancel --run <id>` from the cancelling process.** It needs the id, which may not be known yet in the first seconds, and the holder would have to tell a cancel from a failure. The record says it plainly.

### 5. Ending with the factory, and runs left behind

While at least one run is active, the engine has handlers for SIGINT, SIGTERM and SIGHUP. Each ends every run of the process as in decision 4, records it as cancelled with the reason `stopped`, removes the handlers and sends itself the signal again. Ctrl-C in a terminal also reaches Archon, since it is in the terminal's group; the result is the same.

A process killed with SIGKILL runs no handler. Its `active` lock is gone, its records say running, and Archon may go on. At step 2 of every start, each run recorded as running whose `active` lock nobody holds is ended: with `archon workflow cancel --run <id>` when its id is known, otherwise by its folder and the process recorded in Archon's run, and recorded as interrupted with the reason `left-behind`. Its sandbox is stopped by Archon's cancel (piece 7's test). Until the next start, such a run goes on.

- **Alternative: a small program between the factory and Archon that ends Archon when its parent is gone.** macOS has no signal for the death of a parent; the program would have to poll. A second program to build and ship, for a case that the next start covers.

### 6. The source of a run

The engine writes a new folder with `.archon/workflows/` and `.archon/commands/`, each from two places, in this order: `workflows/` and `commands/` of the active release, then `workflows/` and `commands/` in the factory's folder. A file of the second replaces one of the first with the same name. Only `*.yaml` workflows and `*.md` commands directly in those folders count; other files are named on standard error and left out. Links are refused. Files are copied, so the run reads what was checked, and a change during the run changes nothing.

Beside them it writes `.archon/config.yaml` with `defaults: { loadDefaultWorkflows: false, loadDefaultCommands: false }`. Archon reads that file of the source when it captures the source of a run, and then leaves out its 22 bundled workflows and its default commands (tried on 18 December 2026: discovery says `bundled=0`, and a bundled name is not found). Nothing else is in that file.

The release gets empty `workflows/` and `commands/` folders now; the defaults come with pieces 14 to 17. The developer's folders are created by nobody: when they are missing, only the release's files count.

Repo workflows (configuration, section 1) are left to piece 14, which can add the kept tree of `repo-guard` as a third place.

- **Alternative: pass the developer's folder to Archon as it is.** A change during the run would count, and the check would look at other bytes than the run.
- **Alternative: Archon's home `.archon/workflows`.** `--workflow-source` would not replace them, and they would apply to every run without the check.

### 7. The check of a workflow

`checkWorkflow(source, name)` reads the workflow and every child workflow it can start, with `Bun.YAML`. It knows the format of the pinned Archon (commit `3ff489a9`, `packages/workflows/src/schemas/`), and allows only a list, confirmed by the maintainer on 18 December 2026:

| Where | Allowed |
|---|---|
| The workflow | `name`, `description`, `provider`, `model`, `effort`, `tags`, `nodes` |
| Every step | `id`, `description`, `display`, `depends_on`, `when`, `trigger_rule`, `model`, `provider`, `context`, `output_format`, `allowed_tools`, `denied_tools`, `idle_timeout`, `retry`, `effort`, `maxBudgetUsd`, `systemPrompt`, `fallbackModel`, `output_type`, `always_run`, `mutates_checkout` |
| Agent steps | `prompt`; or `command` with `with` |
| Host steps | `bash` with `timeout` and `on_timeout` |
| Child workflows | `workflow` with `input` and `with` |
| Ending the run | `cancel` |

Each step has exactly one of `prompt`, `command`, `bash`, `workflow` and `cancel`. Anything else is refused with its name: among Archon's keys `script`, `loop`, `loop_group`, `approval`, `wait`, `include`, `isolation`, `fan_out`, `hooks`, `mcp`, `skills`, `plugins`, `agents`, `tools`, `pi`, `settingSources`, `betas`, `sandbox`, `persist_session` and `asks`, and of the workflow `worktree`, `container`, `sandbox`, `budget`, `resource`, `requires`, `inputs`, `returns` and the rest. A key Archon adds later is refused the same way.

Then the rules of section 10:

- an agent step and a host step or child workflow of the same workflow that are not ordered by `depends_on`, followed through every step in between, are refused;
- a child workflow with a `trigger_rule` other than `all_success`, Archon's default, is refused;
- a child workflow that is not in the source, a `command` that is not in the source, and a cycle of child workflows are refused.

`mcp` is already off the list; its requirement keeps its own test. The message names the workflow, the step or steps, and the rule or the key. It names files by their name in the source and shows no text of them beyond that.

Each rule has an escape test that runs the real Archon on the same workflow without the check and shows the danger (task 5.3).

- **Alternative: check only the factory's own workflows, at the build.** The developer's own would be unchecked, and section 10 does not exempt them.
- **Alternative: a list of what is refused.** A key that Archon adds would pass. Failing closed costs nothing while no workflow needs more.

### 8. The records of runs

A new step in the state store adds `run (id, ticket_id, event_id, workflow, engine_id, state, reason, cancel_asked, started_at, ended_at)`. `state` is `running` until one update moves it, with `WHERE state = 'running'`, to an outcome. Reasons are a fixed list: `not-approved`, `busy`, `update`, `stopped`, `left-behind`, `time-limit`, `unknown-status`. The workflow's name is checked to be a plain name, as Archon allows it.

`admitRun(store, eventId, limits, { parallel, workflow })` gets a fourth answer, `full`, when `SELECT count(*) FROM run WHERE state = 'running'` reaches `parallel`, before anything is counted, and otherwise inserts the run in its transaction and returns its id. Its callers so far are tests; they pass the new argument.

- **Alternative: count the `active` locks for the limit.** A lock cannot be counted inside a transaction, so two processes could both take the last place.

### 9. From Archon's end to an outcome

| Archon | Factory |
|---|---|
| Exit 0, and `workflow runs` reports `completed` | `succeeded` |
| `failed`, or exit not 0 with any status but `cancelled` | `failed` |
| `cancelled`, or ended by a cancel of the engine | `cancelled`, or `interrupted` for the time limit and runs left behind |
| A status this version does not know | `failed`, reason `unknown-status` |
| `duringRun` throws after Archon ended | `refused` with `not-approved` for a `NotApproved`, `failed` otherwise |

### 10. What Archon keeps per worktree

Piece 6 noted that Archon keeps a project entry per worktree folder. Task 2.3 looks at what the pinned Archon keeps after a run in place, and whether its command line can remove it. The result goes into `docs/engine.md` and the handover to piece 16. Nothing is removed in this change.

### 11. Tests

- Unit tests in `test/engine.test.ts` with the stand-in Archon of `test/stand-in-archon.sh`, taught `workflow cancel` and runs in the foreground, and holders as programs of their own as in `test/shell.test.ts`: every check of decision 2 with its event still new, the admission answers, the outcomes of decision 9, cancel from another process, SIGINT and SIGKILL of the holder, the time limit with a short limit for the test, the parallel limit with two processes.
- `test/workflow-check.test.ts` on plain files for every rule of decision 7, and its controls in `e2e/engine.test.ts`.
- `e2e/engine.test.ts` with the real Archon and sbx, in the e2e suite (`bun run test:e2e`): the escapes listed in the proposal, and one run of a workflow with an agent step and a commit, start to end, as the example in `docs/sandboxes.md` described it.
- The time limit is a constant the tests can set lower through the engine's options; the factory itself has no option for it.

## Risks / Trade-offs

- **[A run left behind by a killed factory goes on until the next start]** → It is bounded by the time limit only when a process holds it. `docs/engine.md` says to run any start, or `wozka watch` from piece 14 on, after a crash. The circuit breaker bounds what it can post.
- **[Archon's id of a run cannot be learned from its folder]** → The fallback of decision 3 holds while the `active` lock is held. Task 2.1 decides before code depends on it.
- **[The check refuses a workflow that Archon would run safely]** → Fail closed is intended. The message names the rule, and a new kind of step is added with a test when a workflow needs it.
- **[An Archon upgrade adds a kind of step or a key]** → The check refuses it, so an upgrade cannot widen what runs unnoticed. `docs/testing.md` gets a step for pinning Archon: look at the schema again.
- **[The parallel limit counts a run while its sandbox is made]** → Intended: `openTicket` uses the machine as much as a step.
- **[A refusal after the admission uses up the event]** → The record says why, with the reason, and the caller decides (14). Undoing the admission could loop.
- **[4 hours is too short for a long story, or too long for a hung step]** → A constant now, easy to make a setting.
- **[SIGHUP when the terminal closes cancels the runs]** → Intended: the factory does not run without a session (section 8).

## Migration Plan

The step in the state store runs at the first use after an update. After it, the previous version no longer opens the store, as with every new form; an update that fails restores the copy (`docs/state.md`). No run exists before this change, so nothing is moved. `config.yaml` files without the new keys mean what they meant.

### For later pieces

| Piece | What to know |
|---|---|
| 13 | The outcome and reason of each run are in `run`. A ticket's status can follow them |
| 14 | Call `engine.start` for an event, and decide what to do with `EngineRefused`, `full`, `paused` and `refused` runs. Add the triage folder and repo workflows to the source. Start `wozka watch`'s loop only after the cleanup of decision 5 |
| 14 to 17 | Workflows pass the check of decision 7. The default workflows go into the release's `workflows/`, their prompts into `commands/`. A workflow that needs a key off the list adds it to the list with a test that shows it harmless |
| 16 | What Archon keeps per worktree (decision 10 and "Decisions during implementation"): no command removes a project; `archon workflow cleanup` removes the files of old runs. Who runs it, and when, is open |
| 21 | `wozka cancel` and starts without an event use `cancel` and add a start for them |
| 25 | Usage per run can hang on the run's record |

## Decisions during implementation

- **The maintainer's answers, 18 December 2026.** Every row of the proposal confirmed, with `parallel` 5 by default. The allow-list of decision 7, switching off Archon's bundled workflows and commands (decision 6), and leaving Archon's data per worktree to piece 16 were the recommendations after the facts below, and were accepted. Decision 6 also copies `commands/`, because with Archon's default commands off, a `command` step finds its prompt only in the source.

- **How a run is found (task 2.1), 18 December 2026.** The pinned Archon lists each run with `working_path`, the folder it works in, and `metadata.execution_owner` with `host`, `pid` and `uid` of the Archon process that runs it. The run's id is also printed early on standard error, in the line `[workflow] Transcript: <...>/logs/<id>.jsonl`. Decision 3 uses the folder and the process, not the printed line, which is text meant for people. A test in `e2e/engine.test.ts` pins it.
- **Archon has more statuses than decision 9 names.** `workflow runs` counts `pending`, `running`, `completed`, `failed`, `cancelled` and `paused`, and a run has an `outcome` beside its `status`. `paused` belongs to Archon's own approvals and waits. Decision 9 maps every status it does not name to `failed` with `unknown-status`, so `paused` would end as failed; whether the check of decision 7 refuses the steps that pause is part of the next point.
- **The workflow format of the pinned Archon is much larger than decision 7 assumed (task 2.2, read from `packages/workflows/src/schemas/` at commit `3ff489a9`).** Not built, because what to allow is a choice for the maintainer:
  - Eleven modes of a step, each chosen by one key: `command` and `prompt` (agent), `bash` and `script` (host), `loop` (an agent in a loop), `loop_group` (a sub-graph run again each round, which may hold any step, also another `loop_group`), `approval` (a gate in Archon), `wait` (a durable wait in Archon), `cancel` (ends the run), `include` (another workflow inlined when it is loaded, also with `fan_out`), and `workflow` (a child run, with `input`, `with`, `fan_out` and `isolation: inherit | worktree`).
  - About 35 keys shared by every mode, among them `depends_on`, `when`, `trigger_rule`, `context`, `hooks`, `mcp` (a path, or `{ path, optional }`), `skills`, `plugins`, `agents`, `tools`, `sandbox`, `settingSources`, `systemPrompt`, `persist_session`, `always_run`, `mutates_checkout`, `retry` and `asks`.
  - `trigger_rule` is one of `all_success` (the default), `one_success`, `none_failed_min_one_success` and `all_done`.
  - Keys of the whole workflow besides `nodes`: among them `provider`, `model`, `sandbox`, `worktree`, `container`, `budget`, `resource`, `requires`, `inputs`, `returns`, `waits` and `persist_sessions`.
  - So "agent, host, child" and "keys that only tune a kind" are not enough to fail closed. `loop_group` and `include` hide steps inside a step, `approval` and `wait` are Archon's own waits that section 12 does not use, `isolation: worktree` would make Archon create a worktree, and `hooks`, `plugins`, `sandbox` and the keys of the whole workflow can change what runs where. Answered with the allow-list of decision 7.
- **`--workflow-source` does not leave only the source.** Archon's discovery for a run in place printed `workflows=23 bundled=22 global=0 project=1`: its 22 bundled workflows and its default commands load beside the source (`source_config.load_default_workflows: true`), and so would workflows in Archon's home. They can be switched off with `defaults.loadDefaultWorkflows` and `defaults.loadDefaultCommands` in a configuration Archon merges for the run, where a repo's `.archon/config.yaml` wins (guarded by the approval since piece 8). The requirement "The factory names the workflows of every run" holds for a start, because the engine refuses a name that is not in its source, and for a child workflow through the check. Answered: they are switched off by the source's own `.archon/config.yaml` (decision 6), because Archon reads that file of the source, not the worktree's, when it captures a run's source (`run-source.ts`).
- **Archon keeps its own copy of the source for each run** (`metadata.workflow_source`, under `workspaces/_local/<folder name>/workflow-source/runs/<id>` in Archon's data, with a digest). A change during the run already does not reach it. The engine's copy of decision 6 stays, because the check has to read the same bytes that Archon copies.
- **What Archon keeps per folder (task 2.3), 18 December 2026.** A run in place registers the folder as a project (`archon project list`: an id and the key `_local/<last part of the folder's path>`), and makes `workspaces/_local/<that name>/` in Archon's data with a link to the folder, `logs/<id>.jsonl`, the run's artifacts and `workflow-source/runs/<id>/`, the copy of its whole source: 823 KB for one small workflow, because the bundled workflows and commands are part of it (`archon home status`). Every run keeps its row in the database. The command line has no way to remove a project: `project` has only `list`, `add` and `config`. Files of runs can be removed with `archon workflow cleanup [days]` (ended runs older than that, with their artifacts, logs and copies; 7 days by default), or `archon workflow cleanup --retention --yes` (the files of runs that ended more than `retention.days` ago, 14 by default, keeping their rows). Archon runs the retention pass by itself only under `archon workflow wake --watch`, which the factory does not run. Without a cleanup, Archon's data grows by about 0.8 MB per run, plus a project and a folder per worktree. It is in `docs/engine.md`, "What Archon keeps"; the handover to piece 16 is that no command of Archon's removes a project, so removing `workspaces/_local/<name>/` and the project's rows is the factory's own work, and `archon workflow cleanup` is the command for the files of old runs. Worktree folders end in the issue's number (`worktrees/github.com/acme/webshop/12`), so tickets of two repos can have the same last name. Tried: Archon then gives the second its own project and key (`_local/12-2`), and both runs complete.
- **The factory's own workflows and commands are compiled into its program (`src/engine/built-in.ts`), not shipped as folders of the release** (decision 6, task 5.1). A release is a set of downloaded files with checksums (the factory program, the Archon package, `install.sh`), and the release folder on a machine is made from them; an empty `workflows/` folder had no place there. Compiled in, they come with the release all the same, cannot be changed on the machine, and need no change of the release's form. The set is empty until pieces 14 to 17. A test checks that every one of them passes `checkWorkflow`. Task 5.1's part "`test/release.test.ts` finds `workflows/`" is replaced by that test.
- **The `active` lock is taken before the admission, and the outcome is recorded before it is let go** (decision 2, steps 4 to 10). `duringRun` got two hooks: `begin`, once the lock is held and before the ticket is opened, where the engine checks the journal again, admits the event and renames the source; and `end`, with how the run ended, while the lock is still held, where it records the outcome. So a run recorded as running always has its lock held until its end is recorded, and a lock that is gone with a record still running means a holder that was killed. In the order of decision 2, the admission would come before `duringRun` took the lock, and a start of another process in between would have taken the admitted run for one left behind. Step 4 stays as an early refusal; a lock taken meanwhile is the same refusal (`EngineRefused` with `active`), before anything is admitted. `duringRun` throws a `TicketBusy` for it.
- **A start names its event, and the ticket is the event's** (decision 1). `start({ event, workflow, wish })`; an event that is not recorded is refused with the check `event`. A ticket in the request could only disagree with its event.
- **How a run ended is read with `archon workflow get <id>`** (decision 9), which the pinned Archon answers with the run and its `status`, and with `ok: false` for an id it does not know. An id not found while the run was active is looked for once more among all runs, by folder and process. Without an id, the run counts as failed.
- **Archon has its own process group** (decision 5). `exec` and `flow` start every program in a group of its own, so Ctrl-C in a terminal reaches the factory and not Archon. The factory's handler ends Archon with SIGINT to its group, as for a cancel. Decision 5 said that Ctrl-C would reach Archon too; that does not hold, and nothing depends on it.
- **A cancel of a run left behind records it as interrupted** with `left-behind`, as the cleanup at a start does (decisions 4 and 5): the run was not ended by the cancel but by the death of its holder.
- **The update opens the store before it writes its journal, and a store it cannot open holds it up for nothing** (task 6.5). With the journal written, `openStore` would refuse to bring an older store to the current form. A store that this version cannot open, newer or damaged, holds no run that a process of this version could hold, and the new version's test looks at the copy as before.
- **`src/archon.ts` may name `workflow runs` too** (task 6.6). Its methods `activeRuns` and `openData` read runs for the update and the smoke test. The test allows `archon.ts` for exactly those two lines, and allows calls of those methods only in `transition.ts`, `smoke-test.ts` and `archon.ts`.
- **A commit without an author names the key** (requirement "What every run gets"). `wozka host-step commit` refuses with a message that names `author` in `config.yaml` when the engine passed no author, before anything is done.
- **Folders of sources that were never admitted** (`runs/new-*`), left by a process killed between writing and admitting, are removed by the cleanup at a start after an hour.
- **A workflow's `name` must be its file's name, and its file is read as Archon reads it** (decision 7). Archon finds a workflow by its `name`, the check by its file; a file named `fix.yaml` that holds `name: review` would let the check read one workflow while Archon runs another. The check parses the file with Bun's YAML parser after turning Windows line ends into plain ones, as Archon's loader does.
- **Archon does not refuse a run under its hold: the run waits as `pending` until the hold is lifted** (decision 2, requirement "Checks before the admission"). Found in the e2e test of the hold, which first assumed a refusal. A hold set before the start is refused by the engine (check `update`). A hold set after the admission keeps the run pending; an update refuses while a run is pending, and lifts its own hold when it gives up, so the run then goes on. The branch that recorded such a run as `refused` with `update` could never be reached and was removed. `refused` with `update` remains for an update whose journal appears between the admission and Archon's start. The reason `busy` is never recorded, because the lock is taken before the admission (see above); it stays on the list of the state store.
- **Archon cannot cancel a run in the foreground of another process, and records a run that a signal stopped as `failed`** (decisions 4 and 5, requirement "Ending runs"). `archon workflow cancel --run <id>` refuses such a run ("not a detached run ... interrupt the foreground command"), and Archon's handler of SIGINT and SIGTERM ends the steps and writes `failed` with `metadata.stop_reason: { reason: process_terminated, signal }`. Archon offers nothing else for a run in the foreground, and `--detach` is ruled out by the `.env` of the worktree. So a cancel, a stop and the time limit end Archon with SIGINT to its group, SIGKILL after the grace, and the factory's record says `cancelled` or `interrupted`, while Archon's own says `failed` with the signal. The scenarios that say "Archon's run is cancelled" hold in what they protect (the run ends, no further step runs, the end is recorded), not in Archon's word for it. The stand-in Archon of the unit tests now does the same.
- **A run left behind is ended through its process** (decision 4). The holder's death does not end Archon, which has its own process group. The next start or cancel finds Archon's process by `metadata.execution_owner.pid`, checks that its command line is the factory's Archon running `workflow run` (a reused process id is never signalled), and ends it as the holder would have. A run still `running` or `pending` whose process is gone is ended with `archon workflow abandon <id>`, which Archon records as `cancelled`. Then the run is recorded as `interrupted` with `left-behind`.
- **The escape test of a bundled workflow uses `archon-build`**, because `archon-assist` is not bundled with the pinned Archon. Neither `--dry-run` (it cannot be combined with `--no-worktree`) nor `archon validate workflows` resolves a child workflow, so the control runs one: with the source as the engine writes it, Archon answers "Unknown sub-run workflow 'archon-build'"; with its settings emptied, Archon finds it and stops it at its own first condition (it needs a forge remote) before any of its steps. The engine refuses the workflow before the admission. No bundled workflow is actually run, because they are large workflows that act on GitHub.
- **The control of "Nothing listens during a run" starts Archon's server from the build** (task 7.1). `archon serve` of the package downloads a server program from GitHub and gets HTTP 404, because the package leaves the server out; the build of `bun run build:archon` keeps it in `programs/`, as `e2e/real-archon.test.ts` uses it. The test looks for ports with `lsof` over every process that the factory's Archon started, during an agent step, and finds none; the control starts the server with the environment the engine gives Archon and finds its port with the same look. The test needs `WOZKA_E2E_WORK`, as the other tests of the real Archon do.
- **The control of "An `.env` in the worktree" shows the file taking effect in Archon's process in the background** (task 7.1). A run with `--detach` and an `.env` that sets `ARCHON_HOME` elsewhere fails with "Detached workflow child cannot find the run its launcher created": the background process took Archon's home from the file. The run through the engine sees neither the file's `ARCHON_HOME` nor its other values.
- **After the code review of 18 December 2026.** The review of the uncommitted change found ten points, each confirmed in the code or in Archon's source, and each fixed:
  - The check (decision 7): a child workflow that has an agent step, at any depth, counts as an agent step, so no host step or other child workflow may run beside it. A child workflow is refused also when a step before it has a `trigger_rule` other than `all_success`, because such a step turns a failure into a success for what follows. Every workflow file in the folder of a run must carry its own name, because Archon finds a workflow by the `name` in a file and takes the first (`router.ts`, `resolveWorkflowName`); one file that does not keeps every run from starting. Step kinds are matched only on a step's own keys.
  - A `bash` step may not use `$<step>.output` or `$LOOP_PREV.<step>.output`. Archon single-quotes the text it puts in, but in double quotes or an unquoted heredoc a `$(...)` of an agent's text would still run on the host; Archon only warns about that. This applies requirements section 10, "host steps treat agent output as data only, never as part of a command", which the allow-list of decision 7 did not cover. Agent text reaches host steps through files in `.wozka/out/`, as since piece 7.
  - The engine: after the time limit the holder polled without sleeping until Archon ended; it now waits `pollMs`. A failure while holding a run (the state store busy, an id Archon gave that the store refuses) now ends Archon before the lock is let go. A start after a signal is refused with the new check `stopping` before the admission, so its event stays new. A failed spawn of Archon no longer leaves a promise rejected without a handler.
  - The update skips the check of held runs only for a store it cannot use, newer or damaged (`StoreUnusable`); any other error opening the store, such as a store kept busy by another process, refuses the update.
  - Tests: unit tests for the check and for a start while stopping. Not covered by a test: the end of Archon when holding fails, the failed spawn and the busy store during an update; each needs a fault that the stand-ins cannot make on purpose yet.

