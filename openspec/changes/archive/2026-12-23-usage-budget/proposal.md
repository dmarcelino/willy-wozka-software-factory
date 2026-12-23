# Proposal

## Why

The factory works on the developer's own Claude plan. Nothing keeps it from using all of it, and then the developer cannot work with Claude either. When a limit of the plan is reached during a run, the factory does not notice: by its source, Archon then sleeps inside the run until the limit resets, and the factory ends the run after 4 hours and tells the ticket that the work failed. And where the plan has paid extra usage switched on, a run would go on and spend money.

Section 7 of `docs/factory/requirements.md` decides otherwise: "A usage budget leaves room for the developer's own work, the factory pauses and resumes when a limit is hit, and consumption per ticket is recorded." This is piece 25 of `docs/factory/build-plan.md`: "**Usage budget and pause.** Sits on piece 5 and on usage figures the sandbox driver collects itself, since Archon's are incomplete."

## What Changes

- **A budget.** `budget: { five_hour: 80, weekly: 80, runs: 100 }` in `config.yaml`: the share of the plan's five-hour and weekly limit, in percent, from which the factory starts no new run, and the most runs in 24 hours on the machine. These are the defaults, also without the key.
- **The factory reads how much of the plan is used**, before an agent step, from Claude Code in the ticket's sandbox. It uses no model, and counts the developer's own use too.
- **A run that meets a limit stops, waits and goes on.** It ends as `interrupted` with the reason `usage-limit`. The ticket is not told that anything failed. After the reset the factory continues it once, by itself.
- **Paid extra usage is never used on purpose.** At 100% of a limit no step starts, and a step ends when Claude Code says that it is using extra usage.
- **`wozka status` and `wozka watch` say it**: what is used, what is held, and until when. `wozka status <ticket>` shows the tokens per run.
- **`wozka resume --usage`** forgets the figures, so that the factory looks again.
- **A continued run is told that it is one**, so that its agents go on with what is there. Without this a build that was cut off after its spec was archived could not be continued.

The proposal was asked for with `-y`, so no questions were put to the maintainer. These are decisions of the proposal, and the apply run takes them as written:

| Decision | Why |
|---|---|
| The budget is on by default, at 80% | Section 7 asks for room for the developer without a setting. No use was measured yet, so 80 is a guess. 100 leaves no room |
| The share holds new runs. A run that began goes on, up to the limit itself | A run that is cut off starts again from its first step, which uses more than finishing. So the factory can go past the share by what the active runs still use |
| A cap on runs per machine, 100 in 24 hours | Red team finding 17 asks for a daily cap per machine. Runs are counted on the host, so it holds when the figures from a sandbox are missing or false. 100 is five tickets at their own daily limit |
| No cap in tokens or money | A plan's limits are not in tokens, and Claude Code's costs are its own estimate |
| At a limit the factory stops, also where extra usage is switched on | "Pauses and resumes when a limit is hit". Unattended work should not spend money that nobody agreed to |
| Nothing is posted on the ticket while it waits | It goes on by itself, and how much of a plan is used is the developer's business. `wozka status` and `wozka watch` show it |
| A continued run starts at its first step, as after Ctrl-C | Archon can resume at the step that failed, but the factory's own files for that step, such as the diff and a waiting merge, are gone by then |
| Throttling without a limit of the plan holds only that run, for 15 minutes | Claude Code has retried by then. Other runs may get through |
| `budget` is a security setting | It protects the developer's plan and money. A session asks for the change with a request |

Not built:

| What | Why |
|---|---|
| Choosing between the subscription and an API key | sbx holds the credential, and the factory uses what is signed in there. With an API key there are no plan limits to read, so only the cap on runs holds |
| A setting that allows extra usage | Nobody asked for it. The developer can use it in their own sessions |
| A budget per project or ticket | The plan is one per machine. The circuit breaker limits each ticket |
| Codex | Piece 26 |

### Requirements and findings covered

| Source | What this change implements | Tests | Not covered |
|---|---|---|---|
| Build plan, piece 25 | All of the above | All of the below | |
| Requirements, section 7, Claude sign-in | The budget, pause and resume at a limit, tokens per run | `test/usage-budget.test.ts`, `test/agent-step.test.ts`, `e2e/usage-limit.test.ts` | The setting for the sign-in, and the check of the plan's terms, which is not code |
| Red team finding 17 | The daily cap per machine | `test/usage-budget.test.ts` | The claim marker for two machines (section 13, item 10) |
| Requirements, section 10, nothing from a sandbox is taken at its word | Figures from a sandbox are bounded, and cannot lower an earlier one | Escapes, each with its control: a reset far away, a lower figure, figures that are no numbers | An agent with root can hide its use until the plan itself refuses. The cap on runs still holds |

## Capabilities

### New Capabilities

- `usage-budget`: how much of the Claude plan the factory may use, how it knows, what it holds and until when, and how a held run goes on.

### Modified Capabilities

- `agent-step`: tokens are recorded per run too; a step ends at a limit.
- `run-admission`: no admission while the budget holds; a run that met a limit can be continued.
- `engine-runs`: the outcome of a run that met a limit.
- `ticket-dispatch`: what is held starts nothing, and is continued later.
- `default-workflows`: agents of a continued run go on with what is there.
- `machine-configuration`: the key `budget`.
- `state-store`: the figures of the plan, and until when a run waits.
- `factory-status`: the budget, and what waits for it.
- `event-watch`: a line when runs are held and when they go on.

## Impact

- **Code.** New: `src/state/plan.ts`, `src/sandbox/plan-usage.ts`. Changed: `src/sandbox/agent-step.ts` and `claude-talk.ts`, `src/engine/archon-engine.ts` and `built-in.ts`, `src/state/admission.ts`, `runs.ts`, `usage.ts` and `store.ts`, `src/dispatch/dispatch.ts`, `src/work/input.ts`, `src/config/`, `src/control/`, `src/cli/status.ts`, `watch.ts` and `resume.ts`, and the stand-in for Claude Code.
- **Behaviour without the key.** New runs are held from 80% of a limit and after 100 runs in 24 hours. Before, nothing held them.
- **State store.** One table and two columns. An older release refuses the store after that, as with every change of its form.
- **Relies on** a request of Claude Code that its types mark as experimental (`get_usage`). The version is pinned, and a test in the sandbox suite shows when it changes.
- **Dependencies.** None.
- **Docs.** New: `docs/usage.md`. Changed: `docs/configuration.md`, `docs/engine.md`, `docs/poller.md`, `docs/sandboxes.md`, `docs/state.md`, `docs/workflows.md`, `docs/testing.md`, the README, and the factory's design docs.
