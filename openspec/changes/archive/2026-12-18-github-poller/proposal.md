# Proposal

## Why

Nothing tells the factory yet that there is work: no run starts from a label, and no comment, approval, merge or close reaches it. The design makes the factory's own poller the only source of these events (build decision 6), because Archon's polling sees labels but not comments, approvals, merges or closes (spike 2). The poller is also where "safe by default" is decided: it is the one place that sees who set a label, who assigned a ticket and who wrote a comment.

This is piece 10 of `docs/factory/build-plan.md`, the first piece of layer 2.

## What Changes

- **`wozka watch`**, a command that runs in the foreground until it is stopped and reads GitHub at a fixed interval, for every project in the machine configuration. It does not run as a background service (requirements, section 8). Only one runs per factory folder. At its start it checks each repo's token and sweeps up leftover sandboxes.
- **A first machine configuration**, `config.yaml` in the factory's folder, holding only what the poller needs: the repos, the trigger label and mode, the approval label, and per project the people who can start work, as GitHub logins.
- **Events, each recorded once.** The poller turns what it reads into events and records them in the state store with a key of GitHub's own, so a restart, a page read twice or two passes never give the same event twice. The events: a ticket or pull request was triggered; a comment from someone who can start work; an approval; a submitted review; a pull request merged or closed; a ticket closed. Later pieces take the events and start runs; until then they wait in the store.
- **The rules for who counts**, from section 10 of the requirements: the trigger label and the assignment count only when someone who can start work set them; a comment starts something only when such a person wrote it; the approval label counts only when such a person set it, and a comment approves only when it is exactly `approved`; a review counts when its author has write access to the repo. The factory's own comments, comments of bots and comments of everyone else start nothing.
- **The thread as an authorized person vouched for it.** At each trigger or comment of someone who can start work, the factory writes down the ticket's text and comments as they were then, in a file per ticket in its folder. What others write or edit later is listed as held back until such a person acts again. Agents will read this record (piece 14).
- **Where reading stopped is kept** per repo, so nothing is missed between two runs of `wozka watch`. A repo that is watched for the first time starts from that moment.
- **Pull requests belong to their ticket.** The host step that opens a pull request records it, so the poller follows its comments, reviews, merge and close.
- **The stand-in for GitHub** learns the calls for reading events, comments and reviews, and people other than the developer. The tests with the real GitHub get the same calls, and the rules about other people run there when the developer names a second account.

Chosen in this proposal, for the maintainer to confirm:

| Question | Choice | Why |
|---|---|---|
| The machine configuration (configuration, section 10, item 1, open; its shape in section 3 is proposed) | A first file with only the poller's settings: `projects` with `repo` and `people`, `trigger` with `label` and `mode`, `labels.approved`, `interval`. Unknown keys are refused, so that later pieces can add theirs without old files meaning something else | The poller cannot run without knowing what to watch. The rest of the shape stays open |
| People who can start work | GitHub logins only. An email address is refused with a message for now | GitHub does not show another user's email unless they made it public (configuration, section 3). Email addresses come with Jira (piece 20) |
| Where the resolved ids are kept (configuration, section 10, item 6, open) | Not kept: each login is resolved to GitHub's numeric user id when `wozka watch` starts, and only ids are compared. A login that is not found stops the start and is named | This leaves the open question open. Logins can change; ids cannot |
| Who "the developer" is | The owner of the repo's token, asked from GitHub. All repos must have tokens of the same account, or the repo is not watched | Own-account mode: the token is the developer's own |
| Where the vouched thread is kept | A file per ticket in the factory's folder, readable by the user only. Never in the state store | The state store holds no text (spec `state-store`) |
| When the vouched record is taken | When the poller sees the action, within one interval. Comments written or edited after the action are held back. A ticket text that differs from the last record is taken only when GitHub shows no change to the ticket after the action | GitHub's REST API says nothing about when or by whom a ticket's text was edited. **Known gap**: on the first record of a ticket, an edit between the action and the read is taken as vouched |
| A repo watched for the first time | Starts from that moment. A ticket labelled before is triggered by removing the label and adding it again | Old labels on old tickets should not start work at once |
| What the poller reads | GitHub's lists for the whole repo of issue events and of comments, and the reviews of each open pull request of a ticket. Conditional requests, so that a pass without news does not count against the limit | Few calls per pass. GitHub's limit is 5,000 an hour per token |
| Interval | 30 seconds by default, never shorter than GitHub asks in `x-poll-interval` | Spike 2 used 15 to 20 seconds |
| A review from someone with write access (requirements, section 10, "Can review") | Recorded as an event, with GitHub's answer about the author's rights | Decided in section 10. What the review starts is for piece 16 |

The maintainer started the implementation (unattended) after these choices were listed, and did not confirm them one by one. The maintainer named a test repo and a second account on 18 December 2026, and task 8.2 ran with them.

Not decided here, and not built:

| What | Where it is open |
|---|---|
| One developer with two machines: both would pick up the same ticket | Requirements, section 13, item 10. Documented as a risk |
| The dedicated-account trigger mode | Section 13, item 13. The configuration refuses it |
| How to stop the factory from a ticket or PR, for example by removing the label | Section 13, item 1. A removed label is not an event |
| Showing a refusal of the repo guard on the ticket | Section 13, item 15 |
| Whether plain PR comments start a fix run | Section 13, item 7. The poller records the comment; what it starts is for piece 16 |

Out of scope:

| What | Piece |
|---|---|
| Starting runs from the events, and checking the token before each run | 12 and the workflows |
| "Acting only on what comes later" on a thread the factory lost its record of, and the circuit breaker. Here the poller only skips comments the state store already knows as its own | 11 |
| Saying in the ticket that something is held back | 11 and 14 |
| Ticket status | 13 |
| Labels that force a workflow | 14 |
| Approval by an approving review, which needs another identity | 24 |
| Jira as a second source | 20 |
| A webhook | Not planned |

### Requirements and findings covered

| Source | What this change implements | Tests | Not covered |
|---|---|---|---|
| Requirements, section 3, "A ticket's life is a chain of short runs" | The poller as the only source of events | `test/poller.test.ts`, "the poller is the only source of events, and only reads"; `test/state-store.test.ts`, "events" | Starting the runs (12) |
| Requirements, section 4 | Label plus assignee, and label only, both with the check of who set them | `test/poller.test.ts`, "label plus assignee triggers", "label only triggers", "a ticket is triggered once"; `test/poller-rules.test.ts` | The dedicated account (section 13, item 13) |
| Requirements, section 5, spec approval | The approval label set by someone who can start work, and the exact comment | `test/poller.test.ts`, "the approval rule" | The approving review (24) |
| Requirements, section 10, "Safe by default" and "Who is authorized" | Can start work, and can review. Can inform on GitHub, under the vouching rule. Escape tests for each | The five escape tests in `test/poller.test.ts` (a label, an assignment, a comment, an approval label, a review), each with its control; `test/watch.test.ts`, "a config.yaml in a repo"; `test/machine-config.test.ts` | The Jira roles (20). On the real GitHub, with a second account, in `github/poller.test.ts`; the review by someone with read access needs an organization's repo |
| Requirements, section 10, "An authorized person's action vouches for the thread" | The record and what is held back | `test/vouched-thread.test.ts` | The notice in the ticket (11, 14). Edits on the first record, as above |
| Requirements, section 10, "A sweeper removes sandboxes left behind" | It runs when `wozka watch` starts | `test/watch.test.ts`, "leftovers are swept at the start" | When it runs during a ticket (12) |
| Configuration, sections 2 and 3 | The poller, and the first settings of the machine configuration | `test/machine-config.test.ts`; `test/watch.test.ts`, "the checks at the start" | The rest of the configuration |
| Red team findings 3, 4 and 5 | Who triggered and who set the approval label is checked from GitHub's events. Other people's text is held back | The escape tests in `test/poller.test.ts`; `test/vouched-thread.test.ts`, "later text of others is held back" | The Jira rule (20) |
| Red team finding 17 | Reading costs few calls, and conditional ones | `test/poller.test.ts`, "few calls, and GitHub's limits"; `test/watch.test.ts`, "a list for which GitHub asks for more time" and "when GitHub says to wait"; `test/github-read.test.ts` | A claim marker, and the cap per ticket (11, 25). The costs were not measured on the real GitHub |
| Spike 2, "what the factory must build itself" | The poller with durable state and the author filters | `test/state-store.test.ts`, "where reading stopped" and "threads"; `test/poller.test.ts`, "an event is recorded once, and nothing is missed or taken from before" | The marker scheme, dropped in favour of piece 11 |
| Build plan, piece 10 | All of it. The stand-in for GitHub came with piece 9 and grows here | All of the above; `test/github-api.test.ts` with the contract in `test/github-contract.ts`; on the real GitHub `github/contract.test.ts` and `github/poller.test.ts` | |

## Capabilities

### New Capabilities

- `github-events`: what the poller reads from GitHub, which events it makes of it, and the rules for who counts.
- `event-watch`: the `wozka watch` command: what it does at its start, how often it reads, and how it stops.
- `machine-configuration`: the developer's own configuration file, what it holds so far, and how it is checked.
- `vouched-thread`: the record of a ticket's thread as an authorized person vouched for it, and what is held back.

### Modified Capabilities

- `state-store`: events recorded once, where reading stopped, and which pull requests belong to which ticket.
- `host-steps`: opening a pull request records it for its ticket.
- `test-harness`: the rules about other people are tried with a second GitHub account, only on request.

## Impact

- **Code.** New: `src/poller/`, `src/config/`, `src/cli/watch.ts`, `src/state/events.ts`, `src/state/threads.ts`. Changed: `src/github/api.ts` (reading lists, conditional requests, pages), `src/host-steps/host-steps.ts`, `src/state/store.ts` (one step), `src/layout.ts`, `src/cli.ts`.
- **The factory's folder.** `config.yaml`, written by the developer, and a folder per ticket with its vouched thread.
- **State store.** One new step. After an update the previous version no longer opens it, as with every new form.
- **GitHub.** Only reading, with the token of each repo, and no new rights: reading issues and pull requests is part of the rights asked for in piece 9. Whether the call for a user's rights on the repo works with that token is not documented, and is tried in the tests with the real GitHub.
- **Dependencies.** None. The configuration is read with Bun's own YAML parser.
- **Order.** Builds on `repo-guard`, which is implemented and not archived yet.
- **Docs.** A new `docs/poller.md` and `docs/configuration.md`; `docs/state.md`, `docs/github.md`, `docs/testing.md` and the README. The decisions also go into the design docs, which are kept outside the public repo.
