# Design

## Context

See `proposal.md` for why. What exists, and what this change builds on:

| Part | State |
|---|---|
| `src/state/comments.ts` | `announceComment` records a fingerprint before posting, `confirmComment` the id after, `withdrawComment` takes a record back. `isOwnComment` knows a comment by its id, or takes an open announcement with its fingerprint in the same thread. A confirmed, withdrawn or seen announcement is deleted, so a row in `announced_comment` is one that nobody resolved yet. Each row has `announced_at`, this machine's time |
| `src/host-steps/host-steps.ts` | `postComment` cleans the text, announces, posts, confirms, removes the agent's file. A refusal from 400 to 499, except 408, withdraws; anything else leaves the announcement. Repeated after a kill between posting and confirming, it posts again |
| `src/github/api.ts` | `commentFingerprint`: SHA-256 of the text with `\n` line breaks and no white space at the end. `comment` returns `comment-<id>`. A call ends after 60 seconds |
| `src/poller/rules.ts` | `commentDecision` takes `own`, `known` and `since` and decides on plain data. `since` is the ticket's trigger for every thread of the ticket. The approval comment is `body.trim() === 'approved'` |
| `src/poller/read.ts` | `decideComment` asks `isOwnComment` per comment. `vouchFor` takes the record for the last `triggered` or `comment` event |
| `src/state/events.ts` | An event is `new` or `done`. The state is a text column with no check in the store. What caused an event is only in its key, such as `approval-label-987` or `approval-comment-1234` |
| `src/config/machine.ts` | Reads and checks `config.yaml`. Only `wozka watch` reads it, once at its start. Unknown keys are refused |
| `src/state/threads.ts` | `thread` has no time. The ticket's own issue is recorded with its trigger; a pull request by `openPullRequest`, after it was found or made |
| `test/stand-in-github.ts` | Keeps comments per issue, lists them, and has `intercept` to change what a call does |

Times: GitHub's `created_at` is GitHub's clock; `announced_at` and the store's other times are this machine's. Nothing so far compares the two.

## Goals / Non-Goals

**Goals:**

- Each of the four safeguards of requirements section 5 is one place in the code with its own tests.
- A comment of the factory is never an event of the developer, whatever moment the factory is killed at, as long as the state store is there.
- The circuit breaker cannot be passed by a kill or by two processes.

**Non-Goals:**

- Starting runs. `admitRun` is written and tested here; piece 12 calls it.
- Telling whose a comment is when the state store was lost. Requirements section 5 accepts that ("no backup"); the poller then starts from that moment (piece 10).
- A command that changes the machine configuration. The developer edits `config.yaml`; a command is piece 21.
- Limits per project.

## Decisions

### 1. Where the parts are

| File | Holds |
|---|---|
| `src/state/breaker.ts` | New. Counting against the limits it is given, `pause`, `resume`, `pauseOf`, `pausedTickets`, the claim on the notice |
| `src/state/admission.ts` | New. `admitRun(store, eventId, limits)`: the check before a run |
| `src/state/comments.ts` | `announceComment` counts and checks the breaker in its transaction; `confirmComment` sets aside an event of the comment; `openAnnouncements(thread)` gives the times of unresolved ones; `pendingAnnouncement(thread, fingerprint)` |
| `src/state/events.ts` | A third state, `set-aside`, and `setAsideIn`; `via` and `comment` on every event (decision 13) |
| `src/config/machine.ts` | `limits` with its defaults and checks, and `readLimits(path)` for the host step and the caller of `admitRun` (decision 14) |
| `src/state/threads.ts` | `recordedAt` per thread |
| `src/poller/rules.ts` | `isApprovalText(body)`, shared with the host step; `commentDecision` takes `unsure` and the thread's own `since` |
| `src/poller/read.ts` | Computes `unsure` and the thread's `since`; `vouchFor` skips set-aside events |
| `src/poller/thread.ts` | `from: 'unsure'` |
| `src/poller/watch.ts` | The line for a paused ticket |
| `src/host-steps/host-steps.ts` | The repeat, the refusal of `approved`, the pause and its notice |
| `src/cli/resume.ts` | `wozka resume <ticket>` |

`admitRun` and the breaker live in the state store because the check, the count and the mark must be one transaction (spec `run-admission`), and the store is the only place where two processes meet.

### 2. One step for the store

Appended to `STEPS`:

```sql
ALTER TABLE thread ADD COLUMN recorded_at TEXT;          -- NULL: from the ticket's trigger, as before
ALTER TABLE event ADD COLUMN via TEXT;                   -- NULL only for triggers from before this step
ALTER TABLE event ADD COLUMN comment_id TEXT;            -- such as 'comment-1234'; NULL when no comment caused it
UPDATE event SET via = CASE
    WHEN key LIKE 'comment-%' OR key LIKE 'approval-comment-%' THEN 'comment'
    WHEN key LIKE 'approval-label-%' THEN 'label'
    WHEN key LIKE 'review-%' THEN 'review'
    WHEN key LIKE 'merged-%' THEN 'merge'
    WHEN key LIKE 'closed-%' OR key LIKE 'ticket-closed-%' THEN 'close' END,
  comment_id = CASE
    WHEN key LIKE 'comment-%' THEN key
    WHEN key LIKE 'approval-comment-%' THEN substr(key, length('approval-') + 1) END;
CREATE INDEX event_by_comment ON event (tracker, comment_id) WHERE comment_id IS NOT NULL;
CREATE TABLE activity (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES ticket (id),
  kind TEXT NOT NULL,                                     -- 'run' or 'comment'
  at TEXT NOT NULL
) STRICT;
CREATE INDEX activity_by_ticket ON activity (ticket_id, kind, at);
CREATE TABLE pause (
  ticket_id INTEGER PRIMARY KEY REFERENCES ticket (id),
  reason TEXT,                                            -- 'runs' or 'comments'; NULL when not paused
  paused_at TEXT,
  noticed_at TEXT,                                        -- the claim on the notice of this pause
  resumed_at TEXT                                         -- the end of the last pause
) STRICT;
```

Reading keys happens once, here, for what was recorded before; from then on the poller writes `via` and `comment_id` itself (decision 13). A trigger from before cannot be told apart, label or assignment, and keeps NULL. The event's new state, `set-aside`, needs no step: the column is text and `select` checks the value. An older version that meets it refuses with its existing message about a store changed by a newer version, because the step count is higher.

Alternatives: a stage `paused` in `ticket.stage` would lose the stage to go back to, and `moveTicket` would race with it. Times in `own_comment` would count only confirmed comments; the spec counts announced ones.

### 3. The circuit breaker

The limits are `{ runs: { hour, day }, comments: { hour, day } }`, given by the caller (decision 14). The store does not read files.

A count is the rows of `activity` for the ticket and kind with `at` later than both the window's start and `resumed_at`. `announceComment` and `admitRun` each, inside their own immediate transaction: refuse when `pause.reason` is set; else count; when one more would go over, set `reason` and `paused_at`, clear `noticed_at`, and refuse; else insert the `activity` row with the rest of their work. The refusal is a `Paused` error with the reason and whether this call paused it. Because the store's transactions are immediate, two processes cannot both see room for the last one (spec `state-store`, "Paused while another process posts").

`resume` sets `reason` and `paused_at` to NULL and `resumed_at` to now, in one transaction, and returns how many `new` events the ticket has.

Alternative: count only confirmed comments. A kill between posting and confirming would then not count, and a loop that is killed each time would never trip.

### 4. The notice

`postComment` catches `Paused`. In one transaction it claims the notice (`noticed_at` set only when it is NULL). With the claim, it posts the fixed text on the ticket's issue (on GitHub, a handed-over pull request is its own issue), through the same announce, post and confirm, with an announcement that is not counted. Then it throws the `Paused` error, with a sentence added when the notice failed. A kill after the claim and before posting loses the notice; the spec asks for at most one, and the line in `wozka watch` still comes.

The text, the same for runs with "runs" in place of "comments":

> The Willy Wozka software factory paused its work on this ticket: it posted more comments here than it allows in an hour or a day. Nothing more happens until the developer runs `wozka resume github.com/acme/webshop/12` on their machine.

It names the ticket as `ticketNamed` takes it, and nothing of an agent or of GitHub. It goes through `Outgoing.comment` like every comment. `noticePause(options, ticket)` is exported for piece 12, whose `admitRun` can pause a ticket for runs.

### 5. Late recognition

`confirmComment` already runs in one transaction. It also runs `UPDATE event SET state = 'set-aside' WHERE tracker = ? AND comment_id = ? AND state = 'new'`, with the id the comment is confirmed by. Every event a comment caused is found, whatever its kind and its key. `admitRun` looks up `own_comment` by the event's `comment_id` in the same way. An event that is already `done` stays done: a run was admitted, and the breaker is what is left. That can happen only when a run is admitted in the milliseconds between GitHub's answer and the confirm, or after a kill there, which the unsure rule covers.

`vouchFor` takes the record for the last `triggered` or `comment` event that is not set aside. When that is a different action than the one in the current record, the record is taken again (spec `vouched-thread`).

### 6. Unsure

In `read.ts`, per comment of a recorded thread, `unsure` is true when the author's id is the developer's, the comment is not own, and some open announcement of that thread has `announced_at - 60 s <= created_at <= announced_at + 300 s`. `commentDecision` returns `ignored` with "a comment that may be the factory's own" before it looks at `known` and `since`. It is not held back. `takeRecord` uses the same test and marks the comment `unsure`.

Why these bounds: a post ends within 60 seconds of the announcement, and GitHub stamps the comment while it takes it. The margins are for the two clocks. Only the developer's account is unsure, because the factory posts with the developer's token only.

The window is measured from the comment's own time, so it does not matter when the poller reads it. An announcement that is never resolved (killed with no answer, comment not arrived) keeps a window of six minutes around itself, and nothing beyond.

Alternative: ignore every comment of the developer while any announcement in the thread is open. After a kill that would last forever.

### 7. Threads count from when they were recorded

`recordThreadIn` takes `recordedAt`. The poller passes the trigger's `happenedAt` for a ticket's own issue. `openPullRequest` passes GitHub's `Date` header of the answer that found or made the pull request, so the comparison is with GitHub's clock; `GitHub.openPullRequest` and `createPullRequest` return it. When GitHub sends no date, this machine's time is used.

`since` for a comment or review is the later of the ticket's trigger and the thread's `recordedAt`. A thread from before this version has NULL and keeps the trigger.

### 8. Repeating the comment step

Before announcing, `postComment` asks `pendingAnnouncement(thread, fingerprint)`. When there is one, it asks GitHub whose token it is, reads `/issues/<n>/comments` of that one thread (up to 10 pages), and looks for a comment with the token owner's id, the same fingerprint, a `created_at` from 60 seconds before the announcement on, and an id the store does not know as own. When it finds one, it confirms it with that announcement, removes the agent's file and returns its id. When not, it goes on as for a new comment: a new announcement, counted. The old one stays, with its six-minute window; `takeAnnouncement` takes the oldest first, and equal ones are interchangeable.

This costs two calls, only on a repeat. When GitHub changed the text, nothing is found and the comment is posted again; the first is then unsure or set aside, the second known by its id.

### 9. `approved`

`isApprovalText(body) = body.trim() === 'approved'`, moved from `commentDecision` to an export of `rules.ts`. `postComment` refuses when `isApprovalText(text.text)`, before anything is counted or announced. One predicate for both sides, so they cannot drift apart. It is tested with the zero-width space too: `trim` does not remove U+200B, so `approved` with one in it is no approval on either side.

### 10. `wozka watch`

At each pass, after the repos are read, `pausedTickets(store)` gives each paused ticket with its tracker, reason and `paused_at`. For each of a watched repo, `sayOnce` with the key `paused <ticket id> <paused_at>`, so a new pause of the same ticket is said again. The memory is per process: a new `wozka watch` says it again at its first pass (spec `event-watch`).

### 11. `wozka resume`

`resume <ticket>`, with the ticket named as for `wozka shell` (`ticketNamed`: the key, or `github.com/acme/webshop/12` when two repos have it). It opens the store, ends the pause, and prints one line on standard output: that the ticket goes on and how many events wait. No `--json`: nothing reads it yet. It does not call GitHub; the notice stays on the ticket. Exit code 0 also when the ticket was not paused.

### 12. Tests

| What | Where |
|---|---|
| Store: the new step from the previous form, `set-aside`, counts, pause and resume, two processes at the limit | `test/state-store.test.ts` |
| Breaker limits, windows, resume, the notice once | `test/circuit-breaker.test.ts`, with the stand-in for GitHub |
| `admitRun`: once, own, paused, over the limit, two processes | `test/run-admission.test.ts` |
| Late recognition, the repeated step, `approved` | `test/own-comments.test.ts`, with the stand-in: `intercept` changes the text of a posted comment, and a step is killed by a call that throws after GitHub took the comment |
| Unsure and late threads in the poller | `test/poller.test.ts`, `test/poller-rules.test.ts` |
| The record marks unsure and skips set-aside events | `test/vouched-thread.test.ts` |
| The line in `wozka watch` | `test/watch.test.ts` |
| The command | `test/cli.test.ts` |
| `limits` in the file, and `readLimits` without a file and with a mistake | `test/machine-config.test.ts` |
| `via` and `comment` from each rule and in the store, and from the keys of a store of the previous form | `test/poller-rules.test.ts`, `test/state-store.test.ts` |
| A comment with `\r\n`, white space at the end and U+200B comes back with its fingerprint | `github/contract.test.ts`, only with a test repo named |

The escape tests are named "escape: …" and each has a control, as in piece 10.

### 13. What caused an event

`NewEvent` gets `via: 'label' | 'assignment' | 'comment' | 'review' | 'merge' | 'close'` and `comment?: string`, both set by the rule that makes the event: `triggerOf` says `label` or `assignment` for whichever of the two came last, `threadEventOf` `label`, `merge` or `close`, `commentDecision` `comment` with `comment-<id>`, `reviewDecision` `review`. `recordEventIn` refuses a `via` it does not know and a `comment` that is not of the form `comment-<id>`, the form of `own_comment`. `RecordedEvent` gives both back.

So the abstraction for code that acts on events is the event: `kind` says what it means, `via` where it came from, `comment` which comment, if any. A new signal is one rule that returns an event with its `via`; the safeguards of this change look only at `comment`, so a signal that a comment causes is covered as soon as its rule sets it. When the review comments of piece 16 arrive, their form (`review-comment-<id>`) is added to the check in `recordEventIn` and to `own_comment` together.

Alternative: keep reading keys, with one function that parses them. It would work, but each new kind of key would have to be added there, and a missed one fails open.

### 14. Limits in the machine configuration

`checkConfig` learns an optional `limits` with `runs` and `comments`, each with optional `hour` and `day`, whole numbers from 1. Missing ones take the defaults `{ runs: { hour: 5, day: 20 }, comments: { hour: 10, day: 40 } }`, then an hourly limit above its daily one is refused, so a single `hour: 50` is refused against the default day. Unknown keys under `limits` are refused like every other.

`readLimits(path)` returns the defaults when there is no file, and otherwise the limits of `readMachineConfig`, with all of its checks, so a file that `wozka watch` would refuse refuses here too. `postComment` calls it before announcing, and passes the result to `announceComment`; piece 12 does the same for `admitRun`. Reading a small file per comment or run costs nothing worth saving, and lets a raised limit count at once. `wozka watch` keeps reading the file once, at its start, for its own settings.

Alternatives: read the limits once when `wozka watch` starts and keep them in the store, which would make the file and the store disagree until a restart; or put them in the state store behind a command, which piece 21 may still do for the whole configuration.

## Risks / Trade-offs

- [The clock of this machine is more than a minute off GitHub's] → The unsure window and a late thread's start move with it. The thread's start uses GitHub's `Date`; the window does not, because the announcement is made before any answer. `docs/github.md` says to keep the clock set automatically.
- [A comment of the developer within the window is ignored] → It is named on standard error with its id. The developer comments again. It happens only while the factory posts in that thread.
- [The limits stop a long but honest review loop] → The developer resumes, or raises the limits in `config.yaml`.
- [A developer sets limits so high that the breaker never trips] → It is their machine and their subscription (requirements, section 10: what the developer sets is not overridden). There is no setting that switches it off, and `docs/configuration.md` says what the limits are for.
- [A mistake in `config.yaml` stops every comment of running workflows] → On the safe side, and the error is the one `wozka watch` gives. Reading the file at each use is what lets a raised limit count at once.
- [A run is admitted for a comment of the factory before it is recognised] → Only in the milliseconds between GitHub's answer and the confirm. The breaker stops what follows.
- [Events of a paused ticket wait, and `newEvents` hands out 100 at a time, oldest first] → For piece 12: a paused ticket with 100 waiting events would hide the others. Noted in its handover, not changed here.
- [The notice is lost when the factory is killed after claiming it] → At most one notice is the rule; the line in `wozka watch` remains.
- [Counting announced comments counts refusals too] → On the safe side.

## Migration Plan

One store step, like the earlier ones: the first process of the new version applies it, and only once no installation or update is open (`docs/state.md`, "During an update"). From then on the previous version refuses the store, so going back after that point means starting with an empty store. Threads keep their old start. Events from before get `via` and `comment_id` from their key. A `config.yaml` without `limits` means what it meant, with the default limits.

## Decisions during implementation

- **`countIn` returns the refusal instead of throwing.** A throw inside `store.transaction` rolls the transaction back, and with it the pause the count had just written. `countIn` returns a `Paused` that the caller throws after its transaction has ended; `count`, `announceComment` and `admitRun` do so. Found by the store tests.
- **The end of a pause counts as the start, that moment included.** Counting "after" the resume missed a run or comment in the same millisecond. Counting from that moment on is the safe side. Found by a store test.
- **`announceComment` takes the limits, or `'notice'`.** Without them it counts against the defaults, so callers from before (the smoke test, older tests) keep working and still count. `postComment` passes what `readLimits` gives at each call.
- **`recordThread` needs the time from which the thread counts.** The host steps pass GitHub's `Date` of the answer (`PullRequest.answeredAt`), and this machine's time to the second when GitHub sends none. `answeredAt` is kept out of the step's result, so `wozka host-step` prints the same JSON as before. GitHub's time was built during task 3.1 rather than 5.1, because the type check needed it.
- **Small additions to the store's API**: `setAsideCausedBy` (used by `confirmComment`), `eventIn`, `isOwnIn`, and `RecordedEvent.via` may be null, for a trigger from before. `ownCommentId` in `rules.ts` gives the form in which the factory knows its own comments.
- **The repeated step looks before it counts.** `firstPosted` runs before the pause check: taking the first comment as the factory's posts nothing, and its count was made at the first try.
- **What the repeated step takes, after the code review of 18 December 2026.** Two cases that decision 8 missed:
  - When `wozka watch` recognised the first comment by its fingerprint before the step was repeated, the poller had used up the announcement, and the step posted again. Now `own_comment` keeps the thread and fingerprint of a comment recognised that way (two columns in this change's store step) until a step confirms it, and the repeated step takes it from there, without calling GitHub.
  - With a stale announcement of the same text, a hand-written comment of the developer, written long after, would have been taken as the factory's and its event set aside. The search on GitHub now takes only a comment created from a minute before to five minutes after an open announcement of that text, the poller's unsure window, not anything after the oldest one. This is narrower than the spec's "created after that record"; a comment GitHub creates during the call falls in the window.
  - Left as it is: a comment the poller recognised and no step ever confirmed (the step was killed and not repeated) is taken by a later step with the same text in the same thread, which then posts nothing. Rare, and the comment is the factory's.
- **The vouched record follows the poller's decision.** A comment the poller made an event of is never marked `unsure` in the record, also when an announcement came after it; and the open announcements are read again for each comment, as recognising one uses it up. In the rules, a comment known as an event is decided before the unsure check, so an edit of it later prints no line.
- **The notice of a ticket that is no issue on GitHub** (a ticket in Jira) goes on the pull request the comment was for, as no issue exists. `noticePause` without such a place posts nothing and says so; piece 12 passes the pull request when it has one. The spec asks for "the ticket's issue", which only a GitHub ticket has.
- **`Paused` carries why the notice was not posted**, so the step's error says both. Its message names the ticket as `wozka resume` takes it.
- **`wozka watch` keeps the pauses it named in a set per process**, by ticket and the moment of the pause. `watch.ts` has no `sayOnce`; the effect is the one decision 10 describes.
- **The stand-in for GitHub sends its clock as `Date` on every answer of the API**, as GitHub does. Before, only lists had it, and a pull request found through the host step would have been recorded with this machine's time, far from the stand-in's.
- **Tests that need the clocks to agree set the announcements to the stand-in's time.** The stand-in's clock starts on 5 January 2026, far from this machine's: the unsure window and the repeated step compare the two. The tests of late recognition keep them apart on purpose, as when a computer's clock is wrong.
- **The contract test sends its zero-width space in a mention.** `Outgoing` makes an agent's U+200B visible and cleans line breaks before sending, so the only U+200B the factory sends is the one it puts after `@`. The test checks that cleaning too.
- **Test names follow the proposal's table** where they differed: "a late own comment is set aside", "a pull request recorded late", "two processes, one run", "a paused ticket is named once per pause", "the notice", "a comment comes back with its fingerprint".
