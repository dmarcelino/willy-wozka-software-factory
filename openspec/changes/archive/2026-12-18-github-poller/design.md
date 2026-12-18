# Design

## Context

What exists, and what this change builds on:

| Part | State |
|---|---|
| `src/github/api.ts` | The only file that calls GitHub's API. Writes only: a pull request, a comment, the token check. No reading of lists, no pages, no conditional calls. Never repeats a call |
| `src/github/token.ts` | One fine-grained token per repo from the keychain, read again for each call |
| `src/state/tickets.ts` | `recordTicket` records a ticket in `triage` and leaves one that is there as it is, also an ended one |
| `src/state/comments.ts` | `isOwnComment` recognises the factory's own comments by id or by a fingerprint recorded before posting. Nothing calls it yet |
| `src/host-steps/host-steps.ts` | `openPullRequest` finds or opens the pull request of a ticket's branch. It records nothing about it |
| `src/sandbox/ticket-sandbox.ts` | `sweep` removes leftovers. Nothing runs it on a schedule |
| `src/lock.ts` | A lock file per purpose. `takeLock` is used for installation and update |
| `test/stand-in-github.ts` | Serves git, LFS, the token check, pull requests and posting comments. One person: the holder of `TOKEN` |
| Machine configuration | None. Configuration, section 3, has a proposed shape |

What GitHub's documentation says about the calls the poller needs, read on 17 December 2026. "Not documented" means the pages read do not say it; each of those is tried in the contract tests.

| Fact | Basis |
|---|---|
| `GET /repos/{o}/{r}/issues/events` lists the events of the repo, of issues and of pull requests (`issue.pull_request` is set for those). Each has `id`, `event`, `actor`, `created_at`, `issue`, and for its kind `label.name` or `assignee` and `assigner`. At most 100 a page | Docs |
| The order of that list, and how far back it reaches | Not documented |
| `labeled`, `assigned`, `closed`, `reopened` exist for issues and pull requests, `merged` for pull requests only. There is no event for an edit | Docs |
| `GET /repos/{o}/{r}/issues/comments` lists the comments of issues and pull requests, by ascending id by default. `since` gives those "last updated after the given time". Each has `user.id`, `user.type`, `created_at`, `updated_at`, `author_association` | Docs |
| `GET /repos/{o}/{r}/pulls/{n}/reviews` lists reviews "in chronological order", with `user`, `state`, `commit_id`, `submitted_at`. A pending review has no `submitted_at` | Docs |
| `GET /repos/{o}/{r}/collaborators/{user}/permission` gives `permission`: `admin`, `write`, `read` or `none`; maintain counts as write and triage as read | Docs |
| Which rights a fine-grained token needs for it | Not documented |
| `GET /user` answers for the owner of the token. `GET /users/{login}` gives `id`, `login`, `type` | Docs. That `type` is `Bot` for bots is not documented |
| A conditional call answered with 304 does not count against the limit of 5,000 calls an hour. Most lists give an `etag`. "Use the same parameters every time you poll", and wait at least `x-poll-interval` seconds where it is given | Docs |
| Pages follow `Link` with `rel="next"`. Items can move between pages while one reads | Docs |
| Calls one after another, not at the same time | Docs, best practices |
| An issue has `updated_at`, but nothing says when or by whom its text was last edited, and no REST call gives its edits | Docs, on the pages read |

## Goals / Non-Goals

**Goals:**

- Every decision about who counts is made on the host from GitHub's ids, in one place, with a test per rule.
- A restart at any moment neither loses nor repeats an event.
- A pass with no news costs nothing against GitHub's limit.

**Non-Goals:**

- Acting on events. The events wait in the store for pieces 12 to 17.
- Reading Jira. The poller is written so that a second source can be added (piece 20), but no interface for it is made now.
- GraphQL. It would give edits of a ticket's text, at the price of a second kind of call to imitate and to try; see decision 7.

## Decisions

### 1. Where the parts are

| File | Holds |
|---|---|
| `src/config/machine.ts` | Reading and checking `config.yaml` |
| `src/github/api.ts` | Also the reading calls: pages, conditional calls, `x-poll-interval`. Still the only file that calls the API |
| `src/poller/read.ts` | One pass over one repo: the lists, where reading stopped |
| `src/poller/rules.ts` | Who counts: trigger, comment, approval, review, merge and close. Takes what was read and the people, returns events and ignored actions. No calls |
| `src/poller/thread.ts` | The vouched record of a ticket |
| `src/poller/watch.ts` | The loop: checks at the start, sweep, passes, stopping |
| `src/state/events.ts`, `src/state/threads.ts` | Events, where reading stopped, and the threads of a ticket |
| `src/cli/watch.ts` | The command |

`rules.ts` is kept free of calls so that each rule is tested on plain data, and the same data comes from the stand-in and from the real GitHub.

### 2. What is read in a pass, and where it stops

Repos are read one after another, and in each repo:

1. **Events of the repo**, page 1 conditionally. The order within the list is not documented. When a list is newest first, the poller reads pages until one holds an id at or below the highest id it has seen, or there is no next page; in another order it reads every page up to the limit, and does not keep GitHub's tag. Either way it keeps the events with a higher id. (Changed during implementation, and confirmed by the maintainer on 18 December 2026: see the decisions at the end.) After 10 pages it stops and says since when events may be missing. GitHub's ids only grow; the contract tests try that and the order.
2. **Comments of the repo**, with `since` set to the latest `updated_at` seen. `since` changes only when something new was read, so that the call stays the same and can be answered with 304. Comments at that exact time come again and are recognised by their key.
3. **Reviews** of each open pull request recorded for a ticket, each conditionally.
4. Only when something new concerns a ticket: the issue or pull request itself, its own events for the trigger rule, its head commit for an approval, its comments for the vouched record, and the rights of a reviewer.

On the first pass over a repo, steps 1 and 2 only set where reading stops: the highest event id and the current time. Nothing from before is recorded.

Where reading stopped is written in the same transaction as the events up to there. A kill between two pages leaves a stop that is consistent with the events.

Alternatives: the list of issues with the trigger label (`?labels=`) gives no actor, so a second call per issue would be needed anyway, and it misses merges and closes. The timeline of each issue costs one call per open issue per pass.

### 3. The trigger rule

A `labeled` event for the trigger label, or an `assigned` event with the developer as assignee, makes the poller look at that issue or pull request. With `label+assignee` it is triggered when it now carries the label and the developer among its assignees, and its own events show that the last `labeled` for that label and the last `assigned` of the developer were both done by people who can start work. With `label` the assignee is not looked at.

The actor of an assignment is `assigner` where GitHub gives it, else `actor`. The contract tests check whether the two ever differ.

The key of the event is `trigger-<id of the issue or pull request>`, with GitHub's numeric id of the issue, not its number. A recorded ticket is never triggered again, also not an ended one: `recordTicket` keeps it as it is. Starting an ended ticket again is not part of this change.

### 4. Comments, approvals, reviews, merges and closes

For a comment on a thread of a recorded ticket, in this order: the factory's own (by `isOwnComment`, with the fingerprint of the text as GitHub gives it) is skipped; one of a bot (`user.type` is `Bot`) is not an event; one of a person who cannot start work is held back; one that is exactly `approved` after trimming white space becomes an approval with the key `approval-comment-<id>`; any other becomes a comment event with the key `comment-<id>`.

An approval by label has the key `approval-label-<event id>`. Both kinds hold the head commit of the pull request as read then, so that the workflow can see whether the spec changed since (piece 17). The approval rule applies to every pull request of a ticket; which one is the spec PR is known by the workflow.

A review has the key `review-<id>`. Its author's rights are asked once per pass and person. A refusal of that call means the review does not count.

`merged` and `closed` of a ticket's pull request, and `closed` of its issue, have the key `<kind>-<event id>`. A pull request that is merged also gets a `closed` event from GitHub; the poller records only the merge then.

### 5. The developer and the people

At the start, `GET /user` with each repo's token gives the developer's id. Tokens of another account are refused for that repo. Each login of a project's `people` is resolved with `GET /users/{login}` once per start, and only ids are kept, in memory. A login that is not found stops the start, as the spec says, so that no person is silently left out.

### 6. The state store

One new step with three tables:

- `event`: `id`, `tracker`, `key` (unique together), `ticket_id`, `thread`, `kind`, `actor` (a GitHub user id), `happened_at`, `commit`, `state` (`new` or `done`), `recorded_at`.
- `feed`: `tracker`, `list`, `position`, `etag`, `read_at`. `list` is `events`, `comments` or `reviews-<number>`.
- `thread`: `tracker`, `key` (unique together), `ticket_id`, `kind` (`issue` or `pull-request`).

No text: keys, ids, numbers, times, commits and tags. The kinds of events are checked when read, as stages are. An `etag` is GitHub's tag, not text of a ticket.

The trigger, the ticket and its first thread are recorded in one transaction. Events are recorded with `INSERT ... ON CONFLICT DO NOTHING`, and the caller learns whether it was new from the number of changed rows.

### 7. The vouched record

A JSON file `tickets/<ticket id>/thread.json` in the factory's folder, mode 0600, written to a file beside it and renamed. It holds the action (whose, when, the event key), the title and text, the comments with their ids, authors, times and whether they are the factory's or a bot's, and a list of what is held back.

When it is taken: in the pass that records the trigger or comment event, after it. The time of the action is the time of GitHub's event or comment.

- A comment whose `created_at` or `updated_at` is later than the action, and whose author cannot start work, is held back. Where the previous record had an earlier text of it, that text stays vouched.
- The ticket's text is compared with the previous record. When it differs, it is taken only when the issue's `updated_at` is not later than the action. Otherwise the previous text stays and the new one is held back. On the first record the text is taken as read, and the record says so.

`updated_at` also moves for a comment or a label, so a changed text is sometimes held back that nobody else touched. It is taken at the next action of someone who can start work. That errs on the safe side.

Alternative: GraphQL's `lastEditedAt` and `editor` would show who changed the text. Not chosen now: GitHub's REST pages do not mention it, the stand-in would need a second kind of call, and the gap is one interval long. To consider when triage reads the record (piece 14).

### 8. The loop

`wozka watch` takes the lock `watch.lock` in the factory's folder, which is not the one for updates: an update can run beside it, and `openStore` then ends the watcher as the state spec says. Then: configuration, tokens and people, sweep, passes. Ctrl-C aborts the signal of the call in progress; what was recorded stays.

The interval is counted from the start of a pass. A list for which GitHub gave `x-poll-interval` is skipped until that time has passed. When GitHub says to wait (403 or 429 with a time), that repo is skipped until then, and this is said once.

### 9. The GitHub client

`GitHub` gets `list(path, { etag })`, which follows `Link` pages up to a limit and returns the items, the new tag and GitHub's interval, or "not modified". A reading call never writes and is never repeated by itself; the next pass is the repeat. Calls that read a ticket's text return it to `thread.ts` only; it does not go into events, the store or the log.

### 10. The configuration

`Bun.YAML.parse`, then a check by hand against the keys of the spec, so that every mistake names its key and project. The file's mode is checked before it is read. An example with made-up values is in `docs/configuration.md` and in the error for a missing file.

### 11. Tests

| What | Where |
|---|---|
| Every rule of `rules.ts`, including each "someone else" case, a deleted account, a renamed login, a bot, the factory's own comment, `approved` in a sentence and with white space | `test/poller-rules.test.ts`, on plain data |
| A pass against the stand-in: first pass records nothing, a trigger across two passes, restart between pages, 304 without news, a gap, waiting when GitHub says so | `test/poller.test.ts` |
| Events once, handed out until done, where reading stopped, threads | `test/state-store.test.ts` |
| The vouched record: held back, an edit, a changed text, a kill while writing, mode 0600 | `test/vouched-thread.test.ts` |
| The configuration: each refusal of the spec, the file's mode | `test/machine-config.test.ts` |
| `wozka watch`: the lock, `--once`, `--json`, the checks at the start, the sweep, Ctrl-C | `test/watch.test.ts` |
| The new calls and the facts marked "not documented" above | `test/github-contract.ts`, against the stand-in and on request against GitHub, the cases with other people only with a second account |

Escape tests for section 10 of the requirements ("safe by default", "who is authorized", "vouches for the thread"): a label, an assignment, a comment, an approval label and a review by someone else, each with its control by the developer that does record an event.

## Risks / Trade-offs

- [Two machines of one developer pick up the same ticket (requirements, section 13, item 10)] → Not solved. Documented in `docs/poller.md`.
- [The order and reach of the repo's event list are not documented] → The poller does not rely on the order, stops after 10 pages and says so. The contract tests show what GitHub does.
- [An edit of a ticket's text between the first trigger and the read is taken as vouched] → The gap is at most one interval. The record says so. GraphQL is the alternative named in decision 7.
- [The call for a reviewer's rights may need a right the token lacks] → A review then does not count, which is safe. The contract test shows it before the first real use.
- [A comment GitHub gives with other line breaks than were posted is not recognised as the factory's own] → `commentFingerprint` already evens out line breaks and white space at the end. A comment that is still not recognised is a comment of the developer, which is the risk piece 11 deals with.
- [The events wait with nobody to take them until piece 12] → `wozka watch` prints them. Nothing acts on GitHub.
- [A machine asleep for days] → On waking, the lists are read from where they stopped; beyond 10 pages the poller says since when events may be missing.

## Migration Plan

One new step of the state store, added at the end of `STEPS`. After an update the previous version no longer opens the store, as with every new form. No configuration file exists before this change, so nobody has one to convert.

## Open Questions

- Whether GitHub's event list is newest first, and how far back it reaches. The design does not depend on it; the answer goes into `docs/github.md`.
- Whether `assigner` and `actor` of an assignment ever differ.

## Decisions during implementation

- **Decision 2 relied on the order after all.** Stopping at the first page that holds a known id is only right when the list is newest first: oldest first, the first page always holds known ids, and its tag never changes. The reader now stops early, and keeps GitHub's tag, only for a list whose ids go down; in another order it reads every page up to the limit. Nothing is missed either way, and the stand-in can list oldest first to test it. Why: the requirement is that nothing is missed between two runs, and the order is not documented.
- **The comments of a repo are read per call, by time.** Each call asks `since` one second before the last `updated_at` read, sorted by update, and its events and the new position are recorded together; up to 10 calls a pass. That is what makes "killed between two pages" hold: a kill after the first call leaves its events and its position, and the next start reads on from there (`test/poller.test.ts`). The repo's events, newest first, are all read and then recorded in one transaction: a kill between two pages records none of them, and the next pass reads them again. Why: GitHub's pages of a list that changes while it is read can shift, and a time is a stable place to go on from.
- **The vouched record is taken at the end of a pass, for each open ticket whose last trigger or comment event is not the action its record names.** It also catches up after a kill between recording an event and writing the record. After a restart the login of the action may be unknown, and the record then holds only the id. Why: an event recorded once must not leave its record missing.
- **What is held back between two actions is added to the record at once,** without changing the rest, so that the record shows it before the next action. Why: an agent that reads the record must see that something is there.
- **A login that cannot be looked up, because GitHub does not answer, also stops the start,** with code 1, as one that is not found does. Why: decision 5, no person is left out silently.
- **"Nothing from before" for comments and reviews is counted from the ticket's trigger,** the time of its event, or when it was recorded if it has none.
- **Reviews:** where reading stopped is the highest submitted review, and stays before a pending one, which keeps its id when it is submitted. GitHub's tag is not kept while one is pending. A refusal of the call for a person's rights is an answer, and the review does not count; no answer fails the pass, and it is asked again.
- **The method that asks GitHub whose the token is is `tokenOwner()`,** as `owner` is a field of the client.
- **Lines on standard error name the comment or review by its id,** such as `(comment 1234)`, as the spec asks, and never its text. What the sweeper did and the checks at the start also go to standard error, so that standard output holds only events, or the one JSON document of `--json`.
- **Ctrl-C during a pass** keeps what was recorded, but the events of the repo being read are not printed. They are in the state store. `docs/poller.md` says so.
- **The people's ids are kept in memory,** looked up at each start, and not in the state store.
- **The stand-in for GitHub** lists the repo's events newest first by default, can list them oldest first, logs the status of each answer, and has an action that opens a pull request without the checks of `POST /pulls`. Issues and pull requests share one counter of numbers, as on GitHub.
- **`wozka watch` has a section in the README with its help,** and a test compares the two.
- **The run against the real GitHub found that an event in the list of one issue does not name its issue** (18 December 2026), unlike the same event in the repo's list, and the stand-in did. The trigger rule therefore failed on GitHub at every pass. The stand-in now leaves it out, the parser takes the issue from the call, and the contract compares the two lists. The maintainer confirmed the change to decision 2 on 18 December 2026.
