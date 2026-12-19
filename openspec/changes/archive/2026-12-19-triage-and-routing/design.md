# Design

## Context

See `proposal.md` for why, and the specs for what. What this design builds on:

| Part | What it does today |
|---|---|
| `src/poller/watch.ts`, `passes` | Reads every repo at the interval and records events. Starts nothing |
| `src/poller/thread.ts` | Writes `tickets/<number>/thread.json` at each trigger and each comment of someone who can start work: the vouched part, the held-back list, marks `person`, `factory`, `bot`, `unsure` |
| `src/engine/archon-engine.ts`, `start` | The order of a start (checks, `admitRun`, `duringRun`, Archon in the foreground in the worktree). Installs its own handlers for SIGINT, SIGTERM and SIGHUP while it holds runs, cancels them, and raises the signal again once the last one ended |
| `src/engine/workflows.ts`, `writeSource`, `checkWorkflow` | Writes the folder of a run from the built-in and the developer's files, and checks every workflow. `description` and `tags` are allowed keys |
| `src/engine/built-in.ts` | Empty: no workflow comes with the factory yet |
| `src/sandbox/ticket-sandbox.ts`, `openTriage`, `endTriage` | The light sandbox: a read-only copy of the base branch in `sandboxes/triage/<name>/code`, and an empty writable folder beside it that sbx needs. The guard of the base branch runs in `openTriage` |
| `src/sandbox/agent-step.ts` | Runs Claude Code in the sandbox of whatever place `findPlace` finds for the folder Archon started it in: a worktree or a triage copy |
| `src/state/admission.ts`, `admitRun` | One transaction: event new, comment not the factory's, not paused, under the limits and `parallel`, run recorded, event done |
| `src/state/tickets.ts` | Stages `triage`, `questions`, `spec`, `spec-approval`, `build`, `review`, `ended`, and `moveTicket(from, to)` |
| `src/host-steps/host-steps.ts`, `postComment` | Announces the fingerprint, counts the comment, applies the outgoing-text rules, posts, records the id. Takes its text from a file in the worktree's `.wozka/out/` |
| `src/guard/kept.ts` | Keeps the approved `.archon/` content of a repo as a git tree in the factory's clone |

## Goals / Non-Goals

**Goals:**

- The first loop from an event to a run, in one place, that pieces 15 to 18 extend with rows of one table (decision 3).
- A triage whose agent can be replaced by a developer's or a repo's workflow without being given GitHub, a credential or a writable view of anything the factory reads afterwards except one answer folder.
- The choice of workflow decided by code on plain data, so that every layer is tested without an agent.

**Non-Goals:**

- The text of the triage prompt beyond what the answer form needs. It will be tuned on real tickets.
- Any workflow after triage. Tests route to a stand-in workflow.
- A second watcher or a background service: runs live in `wozka watch`.

## Decisions

### 1. Where the parts are

| File | What |
|---|---|
| `src/dispatch/dispatch.ts` | After each pass: which event of which ticket starts which run (decision 3), calls to the engine, the lines it prints, and the refusals said once |
| `src/triage/input.ts` | Writes the input of a triage from `thread.json`, the list of workflows and what labels and rules decided, with the caps (decision 6) |
| `src/triage/answer.ts` | Reads and checks the agent's answer (decision 7) |
| `src/triage/choice.ts` | The layers of the choice, on plain data (decision 8) |
| `src/triage/triage.ts` | One triage from start to end: input, engine start, answer, choice, comments, stage, routing |
| `src/triage/notices.ts` | The fixed texts of the factory's comments, and which were said |
| `src/engine/built-in.ts` | The workflow `triage` and its command (decision 5) |
| `src/engine/archon-engine.ts` | A start in the triage sandbox (decision 4); the repo as a third source (decision 10) |
| `src/state/` | A new step: routes, continued runs, notices said (decision 9) |

### 2. The runs live in `wozka watch`

After each pass, `passes` hands the store to the dispatcher, which starts runs without waiting for them: each `engine.start` is a promise kept in a set, and the next pass goes on at its interval. The dispatcher starts nothing for a ticket that has a promise in the set.

The engine raises the signal again after its last run, which would end `wozka watch` with the signal instead of code 0. The watcher's engine gets an option to leave that to its owner: on a signal, the watcher stops starting runs, lets the engine cancel them, awaits the set, and returns 0. `--once` makes no dispatcher.

- **Alternative: a separate `wozka work` command** that only starts runs. Two foreground programs for one factory, and the developer would have to run both. Rejected.
- **Alternative: wait for each run in the pass.** A four-hour run would stop reading for four hours. Rejected.

### 3. Which event starts which run

One table, read per ticket, oldest ticket first, oldest event first:

| Ticket's stage | Event | Run |
|---|---|---|
| `triage` | trigger | `triage` |
| `triage`, `questions` | comment | `triage`, covering the ticket's other new comment events (decision 9) |
| `triage`, `questions` | close of the issue | none: ticket ended, `endTriage` |
| `spec` | the trigger or comment event that routed it, not yet continued | the routed workflow, continuing the triage run |
| any | an event whose latest run was stopped, killed or met an update | the same workflow, continuing that run |
| any other | any other | none; the event stays new |

A ticket whose record says it is a pull request gets no row: its events stay new, and the dispatcher says so once per ticket while it runs. Pieces 15 to 18 add rows.

Refusals before the admission (`EngineRefused`) are said once per ticket and message, kept in memory, and tried at every pass. `full` and `paused` are said nothing more than the engine and the watcher already say.

### 4. A triage start through the engine

`StartRequest` becomes a union: `{ event, workflow, wish }` as today, or `{ event, workflow, triage: { repo } }`. The order of a start stays the same up to the admission. Then, in place of `duringRun`, the engine takes the ticket's triage lock, calls `openTriage` (which runs the guard of the base branch and throws `NotApproved` before Archon starts), and runs Archon with `--cwd <copy> --no-worktree --workflow-source <folder of the run>`. After the run it stops the triage sandbox.

The engine refuses a triage start for an event whose ticket has an active run of either kind, as today for work.

Host steps check that the folder they are called from is the worktree of a ticket: `findPlace` returning a triage place is refused there with a message (escape test in `engine-runs`).

- **Alternative: run triage outside Archon,** as one agent step the factory starts itself. "Triage is itself a workflow" (configuration, section 7) asks for Archon. Rejected.

### 5. The workflow `triage` and its answer folder

The built-in `triage.yaml` is one `command: triage` step with no tag `ticket`. The command tells the agent to read `../input/triage.json`, look at the code in the current folder, and write its answer in `../answer/`. Relative paths work because sbx mounts every folder at its host path, and they hold no name of the machine.

The folder beside the copy that sbx needs to write to is renamed from `empty` to `answer`, and a third folder, `input`, is mounted read-only (the driver's `readOnly` becomes a list). The factory writes `input/` and empties `answer/` before each triage, while the triage sandbox is stopped.

### 6. The input

`input/triage.json`, written by the factory:

```json
{
  "ticket": { "repo": "github.com/acme/webshop", "number": 12, "pullRequest": false },
  "title": "…", "text": "…",
  "comments": [{ "author": "ana", "mark": "person", "at": "…", "text": "…" }],
  "heldBack": 1,
  "workflows": [{ "name": "bugfix", "description": "Use this when …" }],
  "decided": { "workflow": "bugfix", "by": "label" }
}
```

Only the vouched part of `thread.json` goes in; held-back items are counted, never quoted. `decided` is there when a label or rule chose, so the agent judges only completeness. Bot comments are cut at 4,000 characters; when the whole is over 200,000 characters, the oldest comments are dropped first, then the text is cut, each with a note. The caps are counted in characters of the JSON strings.

### 7. The answer

`answer/answer.json`, one of:

```json
{ "questions": "questions.md" }
{ "workflow": "bugfix", "why": "why.md" }
{ "workflow": null, "why": "why.md" }
```

The named text files are in the same folder. The factory opens each with `O_NOFOLLOW`, refuses anything but a regular file, reads at most 64 KB, and requires a name that is one of those three without a path. `workflow` must be a name on the list it was given. Anything else, or no answer, is a failed triage (decision 11). The texts go to the comment through the outgoing-text rules.

`postComment` today takes a file name in a worktree. It is split: the part that announces, counts, cleans and posts takes a text and the ticket, and the host step `comment` reads its file and calls it. The triage posts through that part, so every comment of triage counts for the circuit breaker and is known by its fingerprint.

### 8. The choice, on plain data

`choose({ labels, trigger, rules, listed, picked, fallback })`, where `labels` are the record's labels with whether someone who can start work added them:

1. The labels starting with `<trigger>:` that someone who can start work added. Two or more: failure naming them. One: its workflow, by `label`.
2. The first rule whose label is among those someone who can start work added: by `rule`.
3. `picked`, when it is a name: by `triage`.
4. `fallback`, the project's `triage.default` or `story`: by `default`.

The result must be on `listed`, or it is a failure naming the workflows that can be chosen. Steps 1 and 2 run before the agent too, so the input can carry `decided`.

`listed` is read from the folder the engine writes for the triage run: every workflow with `ticket` in `tags` and a non-empty `description`. The routed run gets its own folder later and checks again; a workflow removed meanwhile is an `EngineRefused` for `workflow`, said in `wozka watch` (decision 3).

### 9. The state store

One new step:

- `run.continues`: the run this one continues, unique, so a run is continued at most once. `admitRun` takes `continues` and checks, in the transaction, that the run belongs to the event, is its latest, and ended in a way that may be continued: a triage that routed to this workflow, or `cancelled`/`stopped`, `interrupted`/`left-behind`, `refused`/`update`.
- `run.routed_to` and `run.routed_by`: what a triage chose and how (`label`, `rule`, `triage`, `default`).
- `admitRun` takes `covers`: event ids of the same ticket, marked done in the transaction, or set aside when their comment is the factory's own.
- `notice(ticket, kind, fingerprint)`, unique: the held-back notice once per ticket, and the unapproved notice once per ticket and fingerprint of the missing content.

The routed workflow and the ticket's stage `spec` are written in one transaction with the end of the triage run, so a kill between them cannot leave a ticket in `triage` with a route, or in `spec` without one.

### 10. Repo workflows as a third source

`writeSource` takes the kept tree of the repo's latest approval of `.archon/` content when its fingerprint is the one of the base branch the guard is about to check, and adds its `.archon/workflows/*.yaml` and `.archon/commands/*.md` after the built-in and the developer's, replacing by name. Without such an approval it adds nothing, and the guard refuses after the admission as today. Every file passes the same checks; a repo file that fails makes the run refused with its name, like any workflow.

- **Alternative: read the repo's files from the base commit.** The kept tree is what the developer saw and approved; reading it is exact by construction. Chosen: the kept tree.

### 11. What the ticket is told

The factory's comments are fixed texts in `src/triage/notices.ts`, with agent text only inside the questions and the reason:

| When | Comment | Once per |
|---|---|---|
| Questions | The questions, under a line that says the factory needs answers before it starts | Triage |
| Chosen | The workflow, and the label, the rule, the reason, or that nothing fitted and the default was taken | Routing |
| Failed | That triage did not finish, and that a comment from someone who can start work tries again. A workflow that cannot be chosen is named with the list | Failed triage |
| Not approved | That the factory waits for the developer to approve the repo's files on their machine | Ticket and content |
| Held back | That text from people who cannot start work is held back until someone who can comments | Ticket |

The reason of a failure goes to `wozka watch` only. A comment that GitHub refuses is said there too; the triage's outcome stays as it was.

### 12. Labels in the record

When the poller takes the record, it reads the issue's events (as for the trigger, now also at a comment) and keeps, per label on the issue, whether the latest `labeled` event for it was by someone who can start work. The record also says whether the ticket is a pull request, from the issue's `pull_request` field.

## Risks / Trade-offs

- **[Text from an authorized person's thread steers the agent]** A quoted text in a vouched comment can ask the agent for a workflow without approval. → Labels and rules win over the agent, the default is `story`, and the choice is said in the ticket (configuration, section 7, accepted risk).
- **[A comment during a triage that routes]** A comment written while triage runs and routes is not read by that triage, and stays new for piece 16. → It is in the next record. Said in `docs/triage.md`.
- **[Labels count from the next record]** A forcing label added without a comment does nothing until someone who can start work comments. → Said in the docs: add the label before the trigger, or comment after it.
- **[A long triage holds a place]** A triage counts against `parallel` like any run. → Triage is one agent step on a read-only copy; the time limit of 4 hours still applies.
- **[The engine's own signal handling]** Two owners of the same signals. → One option of the engine, tested: "Ctrl-C during a triage" ends with code 0, runs cancelled, the store consistent.
- **[A replacement triage that writes another form]** → It is a failed triage with the reason; `docs/triage.md` documents the form.
- **[Many comments of the factory]** Questions, choice and notices each count for the circuit breaker. → At most three per triage; the defaults allow ten an hour.

## Migration Plan

- The state store gets one step, added only once no installation or update is open, as `docs/state.md` says for every step. After that an older release refuses the store.
- `config.yaml` without `triage` keeps working. The key is optional.
- The folder `empty` of a triage sandbox made by an older release is not found under its new name: `openTriage` makes the sandbox again, as for a missing copy.
- Rollback: an update whose smoke test fails goes back before the store changes. Once the new release has run, going back means an empty store, since the store has no backup.

## Open Questions

- The exact wording of the fixed comments, settled while writing `notices.ts` and shown to the maintainer with task 1.1.

## Decisions during implementation

- **Task 1.1.** The maintainer confirmed every row of "Chosen in this proposal" together, on 18 December 2026, when starting the unattended run. The wording of the fixed comments (decision 11) was not shown before; it is in `src/triage/notices.ts` and listed in the report of the run, for review.
- **Decision 10, the repo's files.** The engine reads the `.archon/` content of the latest base branch and uses its files only when their fingerprint is approved (`approvedOnBase` in `src/guard/guard.ts`), instead of reading the kept tree. Same bytes by construction, since the fingerprint is of exactly those files, and it needs no lookup of which approval matches. The fetch for it is made before the admission; a failure there is an `EngineRefused` with the check `workflow`.
- **Decision 3, which event a triage is for.** When a ticket in `triage` has its trigger and comments new at once, the triage is for the trigger event and covers the comments; otherwise it is for the newest comment and covers the older ones. The record it reads is the same either way: the newest.
- **Decision 3, what takes a place.** Only runs of the engine count against `parallel`. The end of a closed ticket and the notice of held-back text run beside them, one at a time per ticket, so a full machine does not delay them. The count includes the runs of other processes, from the state store.
- **Decision 3, which runs wait.** `waitingRuns` in `src/state/runs.ts` finds them: the latest run of its event, not yet continued, and one that `mayContinue` allows for its routed workflow or its own. The dispatcher continues one with `continues` set, which moved from the work request to both kinds of start so that a stopped triage is continued the same way.
- **Decision 2, the engine and the watcher.** The engine gets a public `stop()`, which ends the runs it holds as a signal would and refuses every start from then on, and a start takes an `admitted` callback, so that the line "started" is printed only for a run that was admitted. `wozka watch` makes its engine with `raiseAgain: false` and awaits its runs in a `finally`, so the store is closed only after each run was recorded.
- **Decision 12, lines without an agent's text.** A failed triage is said on standard error with the factory's own reason, or with only the first line of the engine's message: the lines after it are Archon's output, which can hold an agent's text.
- **Found by `e2e/triage.test.ts`: Archon runs a triage as a folder project.** The real Archon refuses `--cwd` in a folder that is not a git repository, and the triage's copy has no `.git` on purpose (`copyCommit`). The engine passes `--folder` for a triage, which registers the copy with Archon as a project of the kind `folder`, run in place; work runs are unchanged. The other way, a `.git` in the copy, would make Archon run git on the Mac in a folder made from the repo's content. The unit tests could not show this: the stand-in for Archon takes any folder. Archon keeps its artifacts of such a run in its own home, not in the copy (seen in the run's record).
- **Found by review: runs of a killed process.** Only `engine.start` ended runs left behind, and a full machine starts nothing, so a killed watcher's run could hold its place for good. Each pass that finds runs recorded as running for tickets it runs nothing for first calls the engine's `cleanUp()` (a new `cleanUp` in the dispatcher's options), which ends those no process holds as left behind; they are then continued as the table says. `pass()` is async for it, and the watcher awaits it; it still waits for none of the runs.
- **Found by review: the window of new events.** The dispatcher reads the 1000 oldest new events, and the events of later stages stay new for later pieces, so they could fill it and hide a new trigger. It reads only the events of tickets in `triage` or `questions`, the only stages whose events the table acts on (`newEvents` takes the stages).
- **Found by review, chosen by the maintainer (19 December 2026): a second Ctrl-C.** The first signal ends the runs and waits for them, and a line names the tickets it waits for; a second signal ends `wozka watch` at once, with code 128 plus the signal's number. Its runs stay recorded as running, and the next start ends them as left behind and continues them. Making a sandbox and fetching still take no abort signal.
- **Found by review, chosen by the maintainer: questions that cannot be posted.** The triage then fails as a run that fails does: the ticket stays in `triage`, watch says why, the failure comment is posted if it can be, and a comment from someone who can start work tries again. A choice that cannot be posted still routes: the work then starts without the comment that says why.
- **Found by review, chosen by the maintainer: a ticket whose records cannot be read.** The dispatcher skips it and says so once, naming the file but not its text, and goes on with the other tickets. A record that is no JSON is reported as "no record the factory wrote", not with the parser's message, which can quote the file. A failure to list the tickets at all starts nothing in that pass and is said once.
- **Found by review, left to piece 16:** a close of a routed ticket before its workflow is continued, and a ticket moved by another command during its triage. Both are noted in `build-plan.md`.
