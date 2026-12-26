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
| More pages of events than were read | A change of the title can be missing, so the text is taken only when the issue's `updatedAt` is not later than the action (D10) |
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
- **GitHub's time of a comment and `updatedAt` differ by a second** → Without the edits, the confirming comment would then not confirm. Task 1.3 compares the two. If they differ, allow what was measured, at most 2 seconds, in that case only, and record it here. Measured on 26 December 2026: the same second for three comments and a label, so nothing is allowed.

## Migration Plan

Nothing to migrate. A ticket whose first record was taken before the update keeps it. Going back to an older release is not possible for the factory (`docs/releasing.md`).

## Decisions during implementation

**D1. A colleague's review does not set the time from which edits count (deviation).** The design says that a colleague's review "does not move `vouchedAt`", which is the time of the action that vouches for the text. That held only for a review after the first record. When the review and the trigger came before the same pass, the first record took the time of the review, and an outsider's edit between the two counted as read. The function `takeRecord`, which writes the record of a ticket, now uses the last trigger, comment or review of someone who can start work. The same rule makes a developer's comment confirm the text when a colleague's review follows it in the same pass. Rejected: the time of the review, because it lets the outsider's text through, and the time of the trigger alone, because the confirming comment would then not count. Source: the requirement of the spec that a colleague's review confirms nothing. Likelihood: **Rare**, it needs a review on a pull request ticket before the factory reads the trigger. Undo: "revert D1" removes the function `lastOfStarter` and its tests, and opens that gap again.

**D2. The order of GitHub's list of edits is checked, not assumed.** The factory reads at most 100 edits of a text. With more than 100, the design takes the text when the oldest one read is from before the action. That is right only when GitHub lists the newest first, which its documentation does not promise. The function `textChanges` therefore checks the order, and the ticket waits when it is another one. It also compares times as times and not as texts. Rejected: to trust the order, because an unread edit could then be newer. Source: design decision 2, and the tests with GitHub, which found newest first. Likelihood: **Not today**, only when GitHub changes the order. Undo: "revert D2" removes the check of the order.

**D3. What counts as "GitHub does not show the edits".** The design names a refusal and an answer without the edits, and separates them from no answer and from a request to wait. The client `GitHub.textEdits` treats a refusal (the types `FORBIDDEN`, `NOT_FOUND` and `INSUFFICIENT_SCOPES`, and the statuses 401, 403 and 404) and an answer with a missing or unreadable part as "not shown". The rule without the edits then applies, which can only make a ticket wait more often. Any other error, a lost connection and "too many requests" stop the record, and the next pass asks again. At first any error in an answer counted as "not shown". A review showed that a short failure inside GitHub then held a ticket, against the spec, so this was changed. Rejected: to stop on an unreadable answer too, because the ticket would then be stuck with an error in each pass and with no comment that says what to do. Source: design decisions 1 and 2. Likelihood: **Rare**, a token without the right or a change of GitHub's answer. Undo: "revert D3" makes an unreadable answer an error.

**D4. The second comment text is also used when there was too much to read.** The design has two texts of the comment. One says that people who cannot start work changed the ticket, the other that the factory cannot tell what was changed. The second one was meant for refused edits. It is now also used for a text with more than 100 edits since the action and for an issue with more than 1,000 events, because the factory does not know there who changed what. In the record, the field `by` is missing in these cases. Rejected: the first text, because it would claim something that the factory did not see. Source: the project's rule never to claim more than is true. Likelihood: **Rare**, very long tickets only. Undo: "revert D4" uses the first text there.

**D5. The status stays available when the record of a ticket cannot be read.** `wozka status` did not read the file with a ticket's text before. It now reads it, only to see whether the ticket waits for a confirmation, and shows nothing of the text. When that file is damaged, the status leaves out this one reason and shows the rest. Rejected: to stop with an error, because one damaged file would then hide all tickets, and to copy the flag into the database, because there would be two sources for one fact. Source: how the status treats other files, and design decision 3. Likelihood: **Rare**, a damaged file. Undo: "revert D5" makes a damaged file stop the status.

**D6. In the stand-in for GitHub, an edit is by default by somebody who cannot start work.** The tests use a server in the place of GitHub, and its function `editIssue` now needs a person for each edit. Tests from before this change name nobody. They get `bob`, who cannot start work, so they still test what they did: a text changed by an outsider. Rejected: the developer as the default, because those tests would then pass without testing anything. Source: the meaning of the existing tests. Likelihood: **Always**, in tests only. Undo: "revert D6" makes the person a required argument in each test.

**D7. Three tests that nothing is written now allow one kind of POST.** The question who edited a text goes to GitHub's GraphQL address, and each call there is a `POST`, also one that only reads. Three existing tests counted each unknown `POST` as a write: one for the poller, one for a pull request whose branch stays after its merge, and the one that the factory never opens the gate of a repo's CI. The stand-in for GitHub now lists what was asked by GraphQL. The first two tests accept exactly one question, the query `TextEdits`, and the third has it on its list of allowed calls by name. Each other call that is not a `GET` still fails them. Rejected: to allow every call to that address, because a change of a Project goes there too. Source: design decision 1. Likelihood: **Always**, for each first record. Undo: "revert D7" makes these three tests fail.

**D8. A text is taken only after a minute without a change (deviation).** The design takes the text as soon as GitHub lists no edit that speaks against it. GitHub can show the new text before it lists the edit, and an outsider's text then counted as read. Now, when something on the ticket changed after the action and nothing speaks against it, the first record is taken only a minute after the last change, by GitHub's clock. A ticket that nobody touched after the trigger starts at once, as before. Rejected: to wait for a comment whenever the last change has no explanation, because a commit pushed to a pull request or a deleted comment would then hold the ticket for nothing. Also rejected: to trust the list at once, because GitHub does not promise it is complete. In 12 edits on the real GitHub the list was complete about a second later, so a minute is much longer than what was seen. Likelihood: **Rare**, an edit about a second before a pass; but an outsider can try it. Undo: "revert D8" removes the constant `SETTLE_MS` and its use in `takeRecord`.

**D9. Trouble with this one question does not stop the other tickets.** `takeRecord` threw each failure on, so one ticket without an answer kept the records of the tickets after it from being taken. The pass over a repo now goes on with the other tickets, and says the failure once. When only the GraphQL calls are used up, which GitHub counts apart, just the question who edited waits. When GitHub asks by status to wait, the whole repo waits as before. Rejected: to stop the repo in each case, because merges, closes and comments would then not be read. Source: how a submodule without an answer is treated. Likelihood: **Rare**, a failure of GitHub or used up calls. Undo: "revert D9" makes a failure stop the pass over the repo.

**D10. An issue with more than 1,000 events waits only when it changed after the action (deviation).** The design lets such a ticket wait always, so no comment could end the wait. The rule is now the same as for refused edits. This is also what the spec says for "fewer than there were". Rejected: to read all events, because their number has no limit. Likelihood: **Rare**, very long issues. Undo: "revert D10" makes such tickets wait after each comment.

**D11. The comment is counted once for the circuit breaker, and on a pull request says that `approved` does not count.** Each try to post the comment counted as a comment, so ten failed tries paused the ticket. It is now counted once for each record that waits, as the replies of a review are. A try whose answer was lost posts no second comment, because the factory looks for the first one. On a pull request a comment of only `approved` is an approval and starts no new record, so the comment on the ticket now says that. Rejected: to let `approved` confirm the text, because it is an answer to another question. Source: the `reply` step, and `docs/poller.md`. Likelihood: **Rare** for the pause, **Common** for `approved` on a pull request. Undo: "revert D11" counts each try and removes the sentence.
