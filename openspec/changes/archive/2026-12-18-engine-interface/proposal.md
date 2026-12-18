# Proposal

## Why

Pieces 1 to 11 built everything around a run: the worktree and its sandbox, the guard of a repo's `.archon/`, the host steps, the poller's events, and the check that an event may start a run (`admitRun`). Nothing starts a run of a ticket yet. Tests and the smoke test call Archon directly, each with its own arguments, and the rules that earlier pieces handed on (run inside `duringRun`, always `--workflow-source`, never `--detach`, end Archon with the factory, check the token first, name the author, pass `git-lfs`) live only in docs. Every workflow piece from 14 on needs one place that starts, cancels and reads runs, and keeps those rules.

This is piece 12 of `docs/factory/build-plan.md`, layer 2: "the few calls the rest of the factory uses to talk to Archon: start a run for a ticket in its worktree, cancel, read status". It answers item 4 of section 7 of `configuration.md`, the exact calls of the narrow interface.

## What Changes

- **One interface to the engine.** `start`, `cancel` and `status` for a ticket, in the factory's own words, with one implementation for Archon and a stand-in for tests. Nothing else in the factory calls Archon's workflow commands; a test checks that.
- **Archon's command line only.** The engine starts no Archon server. Archon has no key for a factory on SQLite (requirements, section 10), so the key and origin check stays with whoever first starts the server, such as a console. An escape test shows that nothing listens on a port during a run.
- **A run starts only for an admitted event.** Before it: no update in progress, the repo's token works, a free place under the parallel limit, no other run of the ticket, and a workflow whose shape is allowed. These checks change nothing, so a refused event stays new. Then `admitRun` admits the event and records the run in the same transaction. A paused ticket gets `noticePause`.
- **Inside `duringRun`, in place.** Archon runs with `--cwd <worktree> --no-worktree --workflow-source <folder>`, never with `--detach`, from the factory's empty launch folder, with the author, `git-lfs` and `sbx` of the machine. A refusal after the admission, such as content to approve, is recorded on the run with its reason.
- **The workflows of a run are named by the factory.** For each run the engine writes one folder from the release's workflows and commands and the developer's own, the developer's replacing a built-in one of the same name, with Archon's bundled workflows and commands switched off. Workflows of a repo are not used (piece 14). Before every run the engine checks the workflow and its child workflows against the rules of section 10 and a list of what is allowed: no host step or child workflow beside an agent step, no child workflow that runs after a failed step, no `mcp:` file, and nothing of Archon's format that is not on the list.
- **A run ends with the factory.** Archon runs in the foreground as a child of the factory's process. When that process is asked to stop, it cancels its runs and waits for them. A run left behind by a process that was killed is cancelled before the next start. A run that goes over a time limit is cancelled.
- **Cancel and status.** `cancel` ends the active run of a ticket from any process of the factory; the sandbox is stopped and the `.git` file checked, as after any step. `status` gives the latest run of a ticket: running, succeeded, failed, cancelled, refused or interrupted, its workflow and its times. A status of Archon that the factory does not know is never taken for success.
- **Two new keys in `config.yaml`:** `parallel`, the number of runs at a time on the machine, and `author`, whose name the commits get.
- **Runs in the state store.** One record per run: its ticket, its event, its workflow, Archon's id, when it began and ended, and how. No text.

Chosen in this proposal. The maintainer confirmed every row on 18 December 2026, with 5 in place of 4 as the default of `parallel`, and answered the three rows that the facts of the pinned Archon added (the last three):

| Question | Choice | Why |
|---|---|---|
| Command line or API | The command line only. No server is started | The package has no server, the API would need the key of finding 7, and the CLI in the foreground ends with the factory |
| The calls (configuration, section 7, item 4) | `start(ticket, event, workflow)`, `cancel(ticket)`, `status(ticket)` | The three named in the build plan. A start without an event comes with the piece that needs it (21) |
| How a run is held | Archon runs in the foreground as a child process, for its whole run. No `--detach` | `--detach` reads `.env` files in the worktree (piece 8). The `active` lock of `duringRun` is held for the run |
| A run left behind by a killed factory | Cancelled with `archon workflow cancel` before the next start of any run, when no process holds its ticket's `active` lock | macOS cannot end a child with its parent. The e2e test of piece 7 shows that a cancel by id ends a run of another process |
| Where a run's workflows come from | A folder per run, written from the release's `workflows/` and the developer's own `workflows/` in the factory's folder, the developer's winning. Repo workflows: piece 14 | Configuration, section 1: the more specific source replaces the more general one. A copy cannot change during the run |
| Checking a workflow's shape | Before every run, also for the developer's own workflows, and failing closed on a step the check does not know | The rules of section 10 hold for every workflow that runs, not only the factory's |
| The author of commits (section 13, item 4) | A key `author` with `name` and `email` in `config.yaml`, with no default. Without it, runs start, and a step that commits fails as today. Who the author should be stays open | Since piece 9 whoever starts Archon has to name one. This gives the developer the place to do it and decides nothing for them |
| The parallel limit (section 8). Changed | `parallel` in `config.yaml`, 5 by default, counting runs that are active. A ticket that waits does not count | The maintainer's number. Section 7: a waiting ticket does not count |
| A time limit per run | 4 hours, fixed for now. The run is cancelled and recorded as interrupted | A hung run must not hold a place forever. Long enough for a story; a setting can come later |
| A refusal after the admission | The event stays done; the run is recorded as `refused` with a reason from a fixed list, such as `not-approved`. Starting again is for the caller (piece 14) | Undoing the admission would count the run again and could loop. How a ticket shows that it waits for an approval is open (section 13, item 15) |
| The sweeper during a ticket (section 10) | Not during a ticket. It stays at the start of `wozka watch` | Runs stop their sandbox after each step, and orphan runs are cancelled at the next start |
| The token | Checked with `GitHub.checkToken` before every admission, for every run | Handed on by piece 9. A missing token is otherwise noticed only at the first push |
| Which parts of Archon's workflow format a workflow may use. Added | Steps `prompt`, `command`, `bash`, `workflow` (without `isolation` and `fan_out`) and `cancel`, with a list of keys known to be harmless. Everything else is refused, among it `script`, `loop`, `loop_group`, `include`, `approval`, `wait`, `hooks`, `mcp`, `plugins`, `sandbox` and the workflow's `worktree` and `container` | The pinned Archon has eleven kinds of step and about 35 shared keys, not three kinds. `approval` and `wait` are Archon's own waits, which section 12 does not use |
| Archon's bundled workflows and commands. Added | Switched off for every run, by an `.archon/config.yaml` in the folder of the run | `--workflow-source` alone leaves Archon's 22 bundled workflows and its default commands beside the source |
| What Archon keeps per worktree. Added | Left to piece 16. Archon keeps about 0.8 MB per run and a project per worktree; `archon workflow cleanup` removes the files of old runs, and nothing removes a project | Ending a ticket is piece 16 |

Not decided here, and not built:

| What | Where it is open |
|---|---|
| Who the author of the factory's commits is, and signed commits | Requirements, section 13, item 4 |
| How a ticket shows that it waits for an approval | Section 13, item 15 |
| How to stop the factory from a ticket or PR alone | Section 13, item 1 |
| Caps on attempts and where a failure is reported | Section 13, item 2 |
| The key and origin check for Archon's API | Section 10, for the piece that first starts the server |

Out of scope:

| What | Piece |
|---|---|
| Deciding which events start which workflow, and starting runs from `wozka watch` | 14 to 18 |
| Workflows of a repo, from the kept tree | 14 |
| The factory's default workflows | 14 to 17 |
| Ending a ticket and what Archon keeps per worktree | 16. This change looks at what Archon keeps and records it |
| Commands such as `wozka cancel` and starting work by hand | 21 |
| Usage per run | 25 |
| `GIT_DIR` in Archon's environment (piece 7's suggestion) | Not planned |

### Requirements and findings covered

| Source | What this change implements | Tests | Not covered |
|---|---|---|---|
| Build plan, piece 12 | All of it | All of the below | |
| Requirements, section 12, and configuration, section 2: a narrow interface; the poller is the only source of events | `start`, `cancel`, `status`; every start names an event | `test/engine.test.ts`; "only the engine calls Archon's workflows" | Starting from `wozka watch` (14) |
| Section 3: a chain of short runs | A run in the foreground with a time limit | `test/engine.test.ts`, "the time limit" | |
| Section 5, safeguard 1: whose a comment is, before a run | The caller of `admitRun` | `test/engine.test.ts`, "an own comment starts nothing" | |
| Section 5, safeguard 2: the circuit breaker | `noticePause` when an admission pauses a ticket | `test/engine.test.ts`, "a paused ticket" | |
| Section 8: tickets in parallel per machine | `parallel` | `test/engine.test.ts`, "the parallel limit" | |
| Section 10, "Local control surfaces need a key" (finding 7) | No server is started | Escape: `e2e/engine.test.ts`, "nothing listens during a run" | The check itself, when a server is started |
| Section 10, "Host commands never trust the worktree" (finding 2) | Archon from the launch folder, never `--detach` | Escape: `e2e/engine.test.ts`, "an `.env` in the worktree", with the detached run as control | |
| Section 10, "A repo's `.archon/` content is checked before every start" | Every run inside `duringRun`; a refusal recorded | Escape: `e2e/engine.test.ts`, "unapproved content starts nothing" | |
| Section 10, "Rules for the factory's workflows" | `--workflow-source` always, and the shape check | Escapes in `e2e/engine.test.ts`: a repo's workflow of the same name, a pack in the root, a child workflow beside an agent step, `trigger_rule: all_done`, an `mcp:` file; each with its control | |
| Section 10, the sweeper | Decided: at the start of `wozka watch` only | | |
| Red team finding 17: cost and denial of service | The parallel limit, the time limit, and cancelling orphan runs | `test/engine.test.ts` | Daily caps (25) |
| `factory-update`: no run starts during an update | The check before admission, and Archon's hold | `test/engine.test.ts`, "during an update"; `e2e/engine.test.ts`, "Archon's hold" | |
| Handovers of pieces 1, 6, 7, 8, 9 and 11 | No start while the factory's lock is held; what Archon keeps per worktree is looked at; a cancelled run stops the sandbox; `duringRun`, `--workflow-source`, never `--detach`, end with the factory; `checkToken`, the author, `git-lfs`; `admitRun` and `noticePause` | The tests above | `GIT_DIR` |

## Capabilities

### New Capabilities

- `engine-runs`: starting, cancelling and reading the runs of a ticket through one interface to the engine: the checks before a run, how it is held and ended, its time limit, the parallel limit, and its status.
- `workflow-source`: which workflows a run may use, where they come from, and the rules of shape every one of them is checked against before a run.

### Modified Capabilities

- `run-admission`: admitting an event also records the run, in the same transaction.
- `state-store`: runs are recorded with their ticket, event, workflow, Archon's id, times and outcome.
- `machine-configuration`: the keys `parallel` and `author`, their defaults and their checks.

## Impact

- **Code.** New: `src/engine/engine.ts` (the interface), `src/engine/archon-engine.ts`, `src/engine/workflows.ts` (the source and its check), `src/state/runs.ts`, a stand-in engine for tests. Changed: `src/archon.ts` (a run in the foreground that can be ended), `src/state/admission.ts`, `src/state/store.ts` (one step), `src/config/machine.ts`, `src/layout.ts` (the developer's `workflows/` and the folders of runs), `src/transition.ts` (the update also waits for runs the store records), the release build (an empty `workflows/` folder).
- **State store.** One new step with the table of runs. After an update the previous version no longer opens it, as with every new form.
- **Machine configuration.** Two new optional keys. Files without them mean what they meant.
- **Archon.** Only its command line, as before: `workflow run`, `workflow runs`, `workflow cancel`, `hold list`. No new Archon version.
- **GitHub.** No new calls: `GitHub.checkToken` exists.
- **Dependencies.** None.
- **Docs.** `docs/engine.md` (new), `docs/configuration.md`, `docs/sandboxes.md` (the example run goes through the engine), `docs/state.md`, `docs/testing.md`. The decisions also go into the design docs, which are kept outside the public repo.
