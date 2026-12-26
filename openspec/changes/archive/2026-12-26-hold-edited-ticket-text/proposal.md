# Proposal

## Why

The action of someone who can start work vouches for the ticket as it stands then (`docs/factory/requirements.md`, section 10). On GitHub the first record of a ticket does not hold to that. It takes the title and text as they read when `wozka watch` first looks, and only notes that a change in between cannot be seen. The design accepted this as a gap of one interval. But the reading position is stored, so the gap lasts as long as the watcher was off: a label set on Friday and read on Monday vouches for whatever a stranger wrote over the weekend.

It is finding 2 of the design audit of 24 December 2026. The maintainer chose its option A, "Read Who Edited Last", on 25 December 2026.

## What Changes

- **The first record of a ticket on GitHub looks at who edited it.** The factory asks GitHub for the edits of the issue's or pull request's text, with their editors, and reads who changed the title.
- **A ticket that someone else edited after the trigger is held.** No run starts, the changed text is not kept, and the ticket gets one comment that asks someone who can start work to read it and comment. That comment then vouches for the text as it stands.
- **When GitHub does not give the edits**, any change of the issue after the trigger holds the ticket. This can be a false alarm, because a new label counts as a change too.
- **`wozka watch` and `wozka status` say which ticket waits for this.**
- **The docs stop calling the gap short**, and say what is left of it.

Decided by the maintainer on 25 December 2026: read who edited, hold the ticket and ask for a comment; without the edits, hold on any later change.

Decided in this proposal:

| Choice | Reason |
|---|---|
| Every edit after the trigger counts, not only the last one | A stranger's edit followed by a small one of the developer's would otherwise pass. The rule for Jira is the same: each change since then has to be by someone who can start work |
| An edit in the same second as the trigger counts as after it | GitHub gives times to the second, so the order cannot be told |
| An editor GitHub does not name, and a bot, count as someone who cannot start work | The same as for labels |
| The title is checked too | An agent reads it as it reads the text. GitHub lists a change of the title apart from the edits of the text |
| Hold, and do not go on with the text from before the edit | GitHub's list of edits has a field for the change, described as a summary. Nothing promises that it is the whole text. The maintainer chose to hold |
| A comment ends the hold, and adding the label again does not | A comment is already the action that vouches again. A second trigger of a known ticket starts nothing today |
| Later records keep their rule | They keep the text from before whenever the issue changed after the action. That is safe, only sometimes too careful |

Out of scope: tickets in Jira, which use the change history already; `wozka start`, which keeps the text of the moment it starts; and an edit of a comment by a person who can start work, made by somebody else with rights on the repo.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `vouched-thread`: the first record on GitHub takes the text only when nobody else edited it after the trigger. Otherwise it waits for a confirmation.
- `ticket-dispatch`: no run starts for a ticket whose text waits for a confirmation, and the ticket is told once.
- `factory-status`: such a ticket is shown as waiting for a comment.

### Requirements and findings covered

| Source | What this change does |
|---|---|
| Requirements, section 10, "An authorized person's action vouches for the thread as it stands", its known gap | Closes it for the first record as far as GitHub tells, with escape tests |
| Red team finding 3 | The part "the body can be edited after the label is set" |
| Design decision 7 of `github-poller` | Takes up what was put off there: GitHub's edit data |

It is no piece of `build-plan.md`. It completes pieces 10 and 14.

## Impact

- `src/github/api.ts` (one more GraphQL query), `src/poller/items.ts`, `src/poller/thread.ts`, `src/dispatch/dispatch.ts`, `src/triage/` (the comment), `src/state/notices.ts`, `src/control/status.ts`.
- The stand-in for GitHub and the contract tests: edits with their editors, and changes of a title.
- `docs/poller.md`, `docs/github.md`, `docs/testing.md`; the local `docs/factory/requirements.md` and `red-team-review.md`, which git ignores.
- The record in `thread.json` gets a new optional field. A record from before means what it meant. No new right for the token is expected; task 1.3 tries it.
