# Proposal

## Why

Without the GitHub App the factory posts under the developer's own account, so on GitHub its comments look exactly like the developer's, and the developer can start work. One comment of the factory taken for the developer's would start a run, which may post again: a loop that uses up the developer's subscription, or an agent's text that approves its own spec. Pieces 5, 9 and 10 built the parts: the state store keeps the fingerprint and id of each comment, the host step records them around posting, and the poller skips what the store knows. What is missing is what happens when that is not enough: a comment that is recognised too late or not at all, a step that is repeated, and a hard stop.

This is piece 11 of `docs/factory/build-plan.md`, layer 2. It comes before the engine interface (piece 12), which starts the first runs.

## What Changes

- **A comment recognised late is set aside.** When the host step learns the id of its comment after the poller already made an event of it (because GitHub gave the text back changed, so the fingerprint did not match), the event is set aside in the same transaction. It starts nothing and vouches for nothing.
- **When unsure, ignore it.** A comment from the developer's account that is not recognised, written while the factory was posting in that thread and had no answer yet, is not an event. The poller says that it ignored it, and the vouched thread marks it as data, like the factory's own.
- **Threads count from when the factory knows them.** On an issue or pull request the factory recorded later than the ticket's trigger, such as a pull request it found already open, comments and reviews from before it was recorded start nothing. A repo read for the first time already starts from that moment (piece 10).
- **A check before every run.** One call, for piece 12, that takes an event and in one transaction checks that it is new, that a comment is not the factory's or unsure, that the ticket is not paused and under its limits, records the run and marks the event done. No comment is handled twice, also by two processes.
- **A circuit breaker per ticket.** Too many runs or comments on one ticket within an hour or a day pause it. A paused ticket gets no run and no comment, except one notice on its issue that says why and how to go on. `wozka watch` says so once in the terminal. `wozka resume <ticket>` lifts the pause, and the counting starts again.
- **The limits are settings.** `limits` in the machine configuration, `config.yaml`, sets the four numbers for the whole machine. Without them the defaults hold. They are read at each use, so a change counts without a restart.
- **Events say what caused them.** Each event records how it came (a label, an assignment, a comment, a review, a merge or a close) and, when a comment caused it, which comment. The safeguards about comments use that, and not the form of the event's key, so a later signal that comes from a comment is covered without changing them.
- **A repeated comment step posts once.** When the step is repeated after a kill and the factory had no answer for the same text in that thread, it looks there first, and takes the comment it finds as its own instead of posting again.
- **No comment that reads as an approval.** The factory refuses to post a comment whose text is exactly `approved`, so an agent cannot approve its own spec through the developer's account.
- **The fingerprint is tried with the real GitHub**: a comment with line breaks, white space at the end and the invisible character comes back with the fingerprint it was posted with. Only when the developer names a repo for tests.

Chosen in this proposal. The maintainer confirmed every row on 18 December 2026, the first with the change to settings, and asked for the row about the events:

| Question | Choice | Why |
|---|---|---|
| The limits of the circuit breaker (requirements, section 5, names no numbers). Confirmed | Per ticket: 5 runs or 10 comments in any hour, 20 runs or 40 comments in any 24 hours, as defaults. The developer can set each in `config.yaml`, for the whole machine. A command that changes the file is piece 21 | The hour stops a tight loop after a few rounds; the day stops a slow one. Settings for one project can come later |
| Where events say what caused them. Confirmed | Two fields of each event: `via` and the comment's id. Events from before this version get them from their key; a trigger from before gets no `via` | The key was the only place that said it, and code that reads keys breaks when a signal is added |
| What counts as a comment. Confirmed | Every comment the factory announces on GitHub, also one that GitHub then refused. The notice of a pause does not count | Counting before posting cannot be fooled by a kill |
| What "unsure" is. Confirmed | A comment from the developer's account, not recognised as the factory's, created from 1 minute before to 5 minutes after an announcement in the same thread that is neither confirmed nor withdrawn | A call to GitHub ends after a minute; the margins cover the clocks of this machine and of GitHub. A real comment of the developer in that time is ignored and named on standard error |
| How the developer learns of a pause (red team finding 17, mitigation). Confirmed | A line on standard error of `wozka watch`, once per pause, and one comment on the ticket's issue | GitHub does not notify the author of a comment, and the factory comments as the developer; the comment is for the others on the ticket |
| How a pause ends. Confirmed | Only `wozka resume <ticket>` on the developer's machine. Events that came in during the pause wait and are handled after it, and the command says how many | Nothing from GitHub can lift a hard stop. How to stop or go on from a ticket is open (section 13, item 1) |
| Where the check before a run lives. Confirmed | In the state store, as one transaction, called by piece 12. Nothing calls it in this change | The run itself is piece 12; the rules about comments are this piece's |
| A comment `approved`. Confirmed | Refused before posting, on an issue and on a pull request | The poller reads it as an approval on a pull request. Refusing it everywhere keeps the rule simple |

Not decided here, and not built:

| What | Where it is open |
|---|---|
| One developer with two machines, and a claim marker on the ticket (red team finding 17, fix) | Requirements, section 13, item 10 |
| How to stop or go on from a ticket or PR alone | Section 13, item 1 |
| Caps on attempts and review rounds, and where a failure is reported | Section 13, item 2. The circuit breaker is a hard stop, not those caps |
| A visible marker in the factory's comments | A signed marker was dropped (section 5). An unsigned one could help only to ignore, and was not asked for |

Out of scope:

| What | Piece |
|---|---|
| Starting runs, and calling the check before each | 12 |
| Saying once in the ticket that something is held back | 14 |
| Replies to review comments, and how they count | 16 |
| A daily cap per machine | 25 |
| A command that changes the machine configuration, such as `wozka config` | 21 |
| Limits for one project | Not planned |
| Comments posted by a GitHub App | 24 |

### Requirements and findings covered

| Source | What this change implements | Tests | Not covered |
|---|---|---|---|
| Requirements, section 5, "Who posts the factory's comments": ids and fingerprints | A comment recognised late is set aside; a repeated step posts once | `test/own-comments.test.ts`, "recognised after the poller saw it" and "a repeated step posts once"; `test/state-store.test.ts`, "a late own comment is set aside" | |
| Section 5: "a thread it has no record of" | Threads count from when they were recorded; a repo from its first pass (piece 10) | `test/poller.test.ts`, "a pull request recorded late" | Comments on a ticket whose records were lost are read as the developer's in the vouched thread, as before |
| Section 5, safeguard 1: whose a comment is, before a run | The check before a run | `test/run-admission.test.ts` | The caller (12) |
| Section 5, safeguard 2: the circuit breaker | Limits per ticket, pause, notice, `wozka resume` | `test/circuit-breaker.test.ts`; `test/machine-config.test.ts`, "limits"; `test/watch.test.ts`, "a paused ticket is named once" | Limits per machine (25) |
| Section 5, safeguard 3: never handle a comment twice | Events once (piece 10), and the check before a run marks the event done in its transaction | `test/run-admission.test.ts`, "two processes, one run" | |
| Section 5, safeguard 4: when unsure, ignore | The window around an open announcement | `test/poller.test.ts`, "escape: the factory's comment changed by GitHub" | A comment of the factory that GitHub changes and that arrives after the window. It then starts at most as many runs as the breaker allows |
| Section 10, "Safe by default": only authorized people's comments | The factory's own text never counts as the developer's, also when it says `approved` | `test/own-comments.test.ts`, "escape: an agent writes approved"; the escape above | |
| Red team finding 17, mitigation | The developer is told when the breaker trips | `test/watch.test.ts`, "a paused ticket is named once"; `test/circuit-breaker.test.ts`, "the notice" | The claim marker and daily caps (section 13, item 10; piece 25) |
| The maintainer's request of 18 December 2026 | Events say what caused them; the limits are settings | `test/state-store.test.ts`, "what caused an event"; `test/own-comments.test.ts`, "a comment that caused another kind of event"; `test/machine-config.test.ts`, "limits" | |
| Build plan, piece 11 | All of it | All of the above; `github/contract.test.ts`, "a comment comes back with its fingerprint" | |

## Capabilities

### New Capabilities

- `circuit-breaker`: the limits per ticket, what a pause stops, how the developer is told, and how it ends.
- `run-admission`: the check that an event may start a run: once, not the factory's own, not unsure, not paused.

### Modified Capabilities

- `github-events`: a comment recognised late is set aside; a comment the factory may have written is ignored; threads count from when they were recorded.
- `host-steps`: a repeated comment step posts once; a comment `approved` is refused; a paused ticket gets no comment.
- `state-store`: events can be set aside and say what caused them; runs, comments and pauses are counted per ticket; a thread keeps when it was recorded.
- `vouched-thread`: comments the factory may have written are marked as data; a set-aside event vouches for nothing.
- `event-watch`: it names a paused ticket once.
- `machine-configuration`: the limits of the circuit breaker, their defaults and their checks, and that they are read at each use.

## Impact

- **Code.** New: `src/state/breaker.ts`, `src/state/admission.ts`, `src/cli/resume.ts`. Changed: `src/state/comments.ts`, `src/state/events.ts`, `src/state/threads.ts`, `src/state/store.ts` (one step), `src/poller/rules.ts`, `src/poller/read.ts`, `src/poller/thread.ts`, `src/poller/watch.ts`, `src/host-steps/host-steps.ts`, `src/config/machine.ts`, `src/commands.ts`.
- **State store.** One new step, which also adds `via` and the comment's id to the events already there. After an update the previous version no longer opens it, as with every new form.
- **GitHub.** One more call, only when a comment step is repeated: the comments of that one issue or pull request. No new rights.
- **The vouched thread.** A new mark, `unsure`, in `thread.json`. Nothing reads the file yet (piece 14).
- **Dependencies.** None.
- **Machine configuration.** A new optional key, `limits`. Files without it mean what they meant.
- **Docs.** `docs/configuration.md`, `docs/github.md`, `docs/poller.md`, `docs/state.md`, the README's list of commands. The decisions also go into the design docs, which are kept outside the public repo.
