# Design

## Context

- `takeRecord` in `src/poller/thread.ts` writes the record of a ticket at each vouching action. Without an earlier record it takes the title and text as read and sets `textNote` to `AS_READ`. With one, it keeps the earlier text when the texts differ and the issue's `updatedAt` is later than the action.
- `takeRecord` already reads the issue's events, up to 10 pages, for who added its labels. GitHub lists a change of the title there as `renamed`, with its actor and time.
- `src/github/api.ts` has one private method for GraphQL, used for Projects. It turns "too many requests" into a wait and gives other errors back.
- `wozka watch` watches no repo without a token, so GraphQL, which needs one, can always be asked.
- The dispatcher starts nothing while `waitsForRecord` says that the last action has no record yet. `wozka start` writes a record of its own (`keepAsStarted`) before the first pass.

**Tried on 25 December 2026**, read only, on a public repo with the token of `gh`: `Issue` has `lastEditedAt`, `editor`, `includesCreatedEdit` and `userContentEdits`. On four edited issues the edits came newest first, each with `editedAt` and an editor, and the oldest entry stood for the text the issue was created with. An issue that was never edited had none. A change of a title was in the REST events as `renamed`, with an actor. Not tried: a fine-grained token, a pull request, an edit by an app, and an editor whose account is gone.

## Goals / Non-Goals

**Goals:**
- One rule for the first record, in one place, which the dispatcher and `wozka status` read from the record.
- What GitHub does not say counts against taking the text.

**Non-Goals:**
- Showing the developer what changed. GitHub shows it on the issue under "edited".
- Finer rules for later records.

## Decisions

### 1. The edits are read after the text

`GitHub.textEdits(number)` asks for `repository.issueOrPullRequest(number)` and in it, for an issue and for a pull request alike, `createdAt` and `userContentEdits(first: 100)` with `totalCount`, `editedAt` and the editor's `databaseId`. The operation is named `TextEdits`, as the stand-in answers GraphQL by name.

`takeRecord` reads the issue, then the events, then the edits. An edit made between two of the calls is then in the edits although the text read is the older one, and the ticket waits. The other order could take a new text with old edits.

The entry for the text the issue was created with is left out: it is the one whose time is the time of creation.

Rejected: `lastEditedAt` and `editor` alone. They name the last editor only, so an outsider's edit before one of the developer's passes. The list costs the same: one call, one point of GitHub's budget.

### 2. When the text is taken

A function on plain data, `textChanges`, gets the edits, the `renamed` events, the time of the action and who can start work. It gives nothing, or the first change that counts against the text. It looks at everything at or after the action's time.

| What GitHub says | Result |
|---|---|
| No edit and no change of the title since the action | The text is taken |
| All of them by people who can start work | The text is taken |
| One by somebody else, a bot, or nobody named | The record waits |
| More edits than were read, and the oldest one read is not before the action | The record waits |
| More pages of events than were read | The record waits: a change of the title can be missing |
| The edits are refused, or are not in the answer | The text is taken only when the issue's `updatedAt` is not later than the action |
| No answer, or a request to wait | `takeRecord` throws, as for its other calls. No record, and the next pass tries again |

`textNote` keeps its meaning for the text of `wozka start` and for specs from the terminal. `AS_READ` is no longer set by the first record.

### 3. How a record waits

`ThreadRecord` gets an optional `unconfirmed: { at, by? }`. The title and text of such a record are empty and `heldBack` has an entry of the kind `text`. The version stays 3: a record without the field means what it did.

An earlier record with `unconfirmed` counts as no earlier record for the title and text, so the next vouching action goes through decision 2 again with its own time. For the comments it stays the earlier record. A colleague's review does not move `vouchedAt`, so the same edit still counts and the record still waits.

Rejected: writing no record at all, as for a missing answer. The dispatcher and `wozka status` could then not tell the two apart, and the calls would be repeated in each pass.

### 4. The dispatcher

After the rows for a close or a merge, a ticket whose record is `unconfirmed` gets a step of its own, `unconfirmed`, in every stage. It comes before `decidePull`, so no CI is read. The step posts the comment through `claimTicketNotice` with a new kind `text-changed` and the hash of the record's action key as its fingerprint: one comment for each record that waits. The line in `wozka watch` goes through `sayOnce`. The row that posts the notice of held-back text is not reached.

The comment, of the factory's own words only:

> The title or the text of this ticket was changed after it was handed to the factory, and not only by people who can start work here. Nothing starts until someone who can start work has read it as it is now and comments here.

For the case without the edits, "and not only by people who can start work here" is replaced by "or something else on it was, which the factory cannot tell apart". The comment counts for the circuit breaker, as each comment does.

An `unconfirmed` record is refused by `prepareWork` and by the input of the triage too, with an error. That is a second check: a new path that starts a run would otherwise hand an agent an empty ticket.

### 5. The comment that confirms

It is an ordinary comment event. The trigger is still new, so the triage starts for the trigger and covers the comment, as it does today for a comment that came before the first triage.

## Risks / Trade-offs

- **Bots that edit issues**, such as one that keeps a list of tasks, make every ticket wait → The comment says what to do, and one comment solves it. Taking the edits of named bots would be a setting of its own, and nobody asked for it.
- **The developer comments without reading the change** → Nothing can prevent that. The notice asks to read it first.
- **An edit between the developer's last look and their label** → It is before the trigger, so it is vouched for. GitHub cannot say what somebody saw. The docs name it.
- **The edits are refused for a fine-grained token** → The rule without edits takes over, with false alarms. Task 1.3 tries it and the docs say which of the two holds.
- **GitHub's time of a comment and `updatedAt` differ by a second** → Without the edits, the confirming comment would then not confirm. Task 1.3 compares the two. If they differ, allow what was measured, at most 2 seconds, in that case only, and record it here.

## Migration Plan

Nothing to migrate. A ticket whose first record was taken before the update keeps it. Going back to an older release is not possible for the factory (`docs/releasing.md`).
