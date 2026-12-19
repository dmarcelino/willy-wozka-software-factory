# Proposal

## Why

Layer 2 is built: `wozka watch` records events, the engine starts a run for an event, and host steps post comments and move statuses. Nothing connects them yet. A triggered ticket stays in the stage `triage` with its event new, and nothing reads the vouched thread. Section 3 of `requirements.md` starts every ticket's life with triage: decide whether the ticket has enough information, ask in one comment when it has not, and choose the workflow, saying what was chosen and why.

This is piece 14 of `docs/factory/build-plan.md`, the first of layer 3: "Triage and routing, with questions, re-triage, and the layered choice of workflow". Pieces 15 and 16 build on it to give the first complete path from a ticket to a merged pull request.

## What Changes

- **`wozka watch` starts runs.** After each pass it takes the new events of open tickets, oldest first, and starts runs through the engine, in the same process, up to the machine's `parallel` limit, while it goes on reading GitHub. Ctrl-C ends its runs as the engine does, then the watcher. `--once` still only reads.
- **Triage runs as a workflow, in the light sandbox.** A trigger of an issue starts the workflow `triage` in the ticket's triage sandbox (piece 7), through the engine. The agent gets three things the factory writes for it: the vouched thread, the workflows it may choose from with their descriptions, and what the forced label or a project rule already decided. It answers in a fixed form, written in a folder of its own: either the questions to ask, or the workflow and why. The factory checks the answer and does all posting itself. The agent holds no credential, reads the code only, and reaches only Claude.
- **The layered choice of workflow** (configuration, section 7), checked by the factory, not the agent:
  1. a label `<trigger label>:<workflow>`, such as `wozka:bugfix`, added by someone who can start work, forces that workflow;
  2. otherwise the first rule of the project in `config.yaml` whose label the ticket carries, added by someone who can start work;
  3. otherwise the agent picks from the workflows tagged `ticket`, each with its "use this when" description;
  4. otherwise the project's default, `story` unless configured.
- **Questions and re-triage.** When the ticket lacks information, the factory posts the agent's questions as one comment and moves the ticket to `questions`. A comment from someone who can start work on a ticket in `triage` or `questions` starts triage again, on the thread as that person vouched for it. Several waiting comments start one triage.
- **Routing.** When a workflow is chosen, the factory posts one comment naming it and why, records the choice, moves the ticket to `spec`, and starts the chosen workflow for the same event in the ticket's worktree. What that workflow does is pieces 15 to 17.
- **Repo workflows join the list.** Workflows and commands in a repo's approved `.archon/` content become a third source for a run's folder, replacing the factory's and the developer's own of the same name, as configuration section 1 says. Unapproved content is still refused.
- **What the ticket is told** (decided by the maintainer on 18 December 2026, items 2 and 15 of section 13):
  - when triage fails, or names a workflow that is not on the list: one comment that it did not finish and that a comment from someone who can start work tries again, with the reason in `wozka watch`. No automatic retry;
  - when a run is refused for `.archon/` content the developer has not approved: one comment per content that the factory waits for the developer to approve the repo's files on their machine, and the command in `wozka watch`;
  - when the vouched thread holds something back: one comment per ticket that text from people who cannot start work is held back until someone who can comments (requirements section 10).
- **The labels that force a workflow** are `<trigger label>:<workflow>` (decided by the maintainer on 18 December 2026, section 13, item 12). The prefix follows the trigger label of `config.yaml`.
- **Per project in `config.yaml`:** an optional `triage` with `rules` (each `when: { label }` and `workflow`) and `default`. Read at each triage.

Decided by the maintainer on 18 December 2026, before this proposal was written:

| Question | Answer |
|---|---|
| The labels that force a workflow (section 13, item 12) | `<trigger label>:<workflow>`, such as `wozka:bugfix` |
| Repo workflows in this piece | Yes: an approved repo's workflows join the list and replace those of the same name |
| What the ticket shows when the repo's files are not approved (section 13, item 15) | One comment per content, and the command in `wozka watch` |
| Where a failed triage is reported (section 13, item 2, for triage only) | One comment on the ticket, the reason in `wozka watch`, no automatic retry |

Chosen in this proposal. The maintainer confirmed every row on 18 December 2026, together (task 1.1):

| Question | Choice | Why |
|---|---|---|
| Who posts what triage decided | The factory, from the agent's answer file, through the outgoing-text rules. The triage workflow has no host step | Triage holds no credential (section 3). One fixed answer form keeps "triage is itself a workflow" replaceable without giving it GitHub |
| Which workflows triage may choose | Those of the run's folder tagged `ticket`, with a `description` | Workers are one-step workflows too (configuration, section 6) and must not be chosen for a ticket |
| Labels for project rules | Count only when someone who can start work added them, like the forcing label | A rule decides the workflow, and choosing one is "start work" (section 10). A label from someone else could steer a story to a workflow without approval |
| Where labels are read | In the vouched record, which the poller takes at the trigger and at each comment of someone who can start work, with who added each label | One read of GitHub for work, by the poller. A label added later counts at the next triage, not by itself |
| The run after routing | Admitted for the same event as the triage, continuing the triage run once, and counted by the circuit breaker | The poller stays the only source of events (requirements section 12), and one event still starts a bounded chain |
| A run ended by stopping the factory | Continued once, for the same event, at the next start of `wozka watch` | Ctrl-C would otherwise leave a ticket in `triage` that nothing starts again |
| The default workflow | `story`, configurable per project | Stories have the approval step (section 5), the safe choice when nothing fits. Until piece 17 a missing `story` is reported like a failed triage |
| The stage after routing | `spec` | Worktree and sandbox are made "when spec writing starts" (section 7). Pieces 15 to 17 move it on |
| Size caps on what triage reads | Each bot comment cut at 4,000 characters, the whole input at 200,000 | Section 10: "bot comments reach agents as marked data with a size cap", not built yet |
| A pull request that is a ticket | Left alone: its events stay new | Existing PRs and a developer's spec are pieces 18 and 19 |

Not decided here, and not built:

| What | Where it is open |
|---|---|
| Correcting a choice after routing, or stopping the factory from a ticket | Requirements, section 13, item 1 |
| Failure reporting and caps for the workflows after triage | Section 13, item 2, pieces 15 to 17 |
| How `WOZKA.md` hints reach triage | Configuration, section 10, item 3; piece 23 |
| One developer with two machines | Section 13, item 10 |

Out of scope:

| What | Piece |
|---|---|
| The workflows `bugfix`, `trivial` and `story`, and moving the status at `started` | 15 and 17 |
| Comments, reviews, merges and closes once a ticket is routed | 16 |
| Pull requests as tickets, and a developer's own spec | 18 and 19 |
| Jira: issue types and components in rules, picking among several repos | 20 |
| `WOZKA.md` | 23 |

### Requirements and findings covered

| Source | What this change implements | Tests | Not covered |
|---|---|---|---|
| Build plan, piece 14 | Triage, questions, re-triage, the layered choice | All of the below | |
| Requirements, section 3, steps 1 to 3 | Triage in a light sandbox; one comment of questions, then stop; an answer starts triage again; the choice said in the ticket | `test/triage.test.ts` with stand-ins for GitHub and Archon; `e2e/triage.test.ts` with the real Archon | Choosing among repos (20) |
| Section 3, "a chain of short runs, each started by an event" | `wozka watch` starts runs for events | `test/dispatch.test.ts` | |
| Section 6 and configuration section 7: the layered choice, self-describing workflows, a default | Forcing label, rules, the agent's pick from tagged workflows, default | `test/workflow-choice.test.ts` | Hints in `WOZKA.md` (23) |
| Section 6 and configuration section 1: repo workflows | A third source for a run's folder, approved content only | `test/workflow-source.test.ts` | |
| Section 10, "Who is authorized": force a workflow | Forcing and rule labels count only from someone who can start work | Escapes in `test/workflow-choice.test.ts`: a label by someone else, a label added after the record, each with its control | |
| Section 10, "vouches for the thread", the notice and the size cap | The agent reads only the vouched record; held-back text never reaches it; one notice; bot comments capped | Escapes in `test/triage.test.ts`: a held-back comment and an edit, each with its control | |
| Section 10, "Workers know and hold no more than they need"; "host steps treat agent output as data only" | The agent's answer is a file the factory reads as data, checked against a list, never followed as a link | Escapes in `test/triage.test.ts`: an unknown workflow, a name with a path, a link as the answer, an oversized answer, each with its control | |
| Section 10, a repo's `.archon/` content | Repo workflows only from approved content; refusal told on the ticket | Escape in `test/workflow-source.test.ts`: unapproved repo workflow, with its control | |
| Section 13, items 2, 12 and 15 | As decided above | As above | Item 2 beyond triage |

## Capabilities

### New Capabilities

- `ticket-triage`: the triage run of a ticket: what the agent reads and in which sandbox, its answer form, questions, triage again after an answer, and what the ticket is told when triage fails.
- `workflow-choice`: the layered choice of a ticket's workflow, the list of workflows triage may choose from, and starting the chosen one.
- `ticket-dispatch`: which events start which runs, in which order, and how `wozka watch` holds its runs.

### Modified Capabilities

- `engine-runs`: a start in the ticket's triage sandbox; the notice on the ticket when the repo's files are not approved.
- `run-admission`: an event admitted again to continue a run, at most once per run: for the workflow its triage chose, or after the factory stopped; one admission covering earlier waiting comments.
- `workflow-source`: an approved repo's workflows and commands as a third source.
- `machine-configuration`: the per-project key `triage`.
- `ticket-sandbox`: the triage sandbox's folder for the factory's input, read-only, and for the agent's answer.
- `vouched-thread`: the issue's labels in the record, with whether someone who can start work added each, and whether the ticket is a pull request.
- `event-watch`: `wozka watch` starts and holds runs, prints a line for each, and ends them on Ctrl-C.

## Impact

- **Code.** New: `src/triage/` (input, answer, choice, notices), `src/dispatch/` (events to runs). Changed: `src/engine/` (a start in the triage sandbox, the repo as a third source), `src/engine/built-in.ts` (the workflow and command `triage`), `src/poller/watch.ts` and `src/poller/thread.ts`, `src/sandbox/ticket-sandbox.ts` (the triage folders), `src/state/` (admission, the ticket's route, notices said), `src/config/machine.ts`.
- **State store.** A new step: the ticket's chosen workflow and how it was chosen, a second admission per event, the notices said per ticket.
- **Machine configuration.** One optional key per project.
- **GitHub.** No new kind of call. The issue's events, which the poller reads for the trigger, are also read when it takes the record at a comment, to know who added each label.
- **Archon.** None beyond the runs the engine starts. The triage workflow has one agent step and nothing beside it.
- **Dependencies.** None.
- **Docs.** New `docs/triage.md` (the choice, the labels, the answer form for a replacement workflow). Changed: `docs/poller.md`, `docs/engine.md`, `docs/configuration.md`, `docs/sandboxes.md`. The decisions also go into the design docs, which are kept outside the public repo.
