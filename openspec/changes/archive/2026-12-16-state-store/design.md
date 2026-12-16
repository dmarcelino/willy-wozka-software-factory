# Design

## Context

See `proposal.md` for the motivation and the scope. What exists today:

| Part | State |
|---|---|
| `src/layout.ts` | Names every place in the factory's folder. The folder has mode 700 |
| `src/lock.ts` | Uses `bun:sqlite` for the lock of installing and updating |
| `src/journal.ts` | `update.json` is there from the first step of an installation or update until its end, also after a crash |
| `src/transition.ts` | The **old** program runs the update. It copies Archon's data, lets the new program test itself, switches, and goes back when the new Archon cannot open the data |
| `src/smoke-test.ts` | The new program's own checks, on scratch folders |

Facts that shape the approach. "Run" was tried on 16 December 2026 with Bun 1.4.5 on one Mac with macOS 27.2, from source and as a compiled program.

| Fact | Basis |
|---|---|
| `bun:sqlite` reports SQLite 3.54.0, the same version as macOS's own `sqlite3`. Bun's documentation says it uses the system's SQLite on macOS, so the version differs between machines | Run, and Bun's docs from memory. Bun's program names `libsqlite3.dylib` |
| Defaults: rollback journal, `synchronous` FULL, `fullfsync` off, foreign keys off, and **no waiting** when the database is in use | Run |
| `PRAGMA user_version` is part of a transaction: rolled back with it | Run |
| `STRICT` tables refuse text in a number column. `COLLATE NOCASE` finds `Acme/Web` as `acme/web` | Run |
| `VACUUM INTO` copies the committed state with its `user_version`, also while another connection has an open write transaction | Run |
| A file with other content gives `SQLITE_NOTADB`. An **empty** file opens as a new database | Run |
| A new database file gets mode 644 | Run |

## Goals / Non-Goals

**Goals:**

- A later piece adds what it has to remember with one step in a list and one file, without touching the rest.
- What has to happen together, such as checking a stage and changing it, is one call that a caller cannot split.

**Non-Goals:**

- Protection against the developer or a program that runs as the developer. It can change the file. Red team finding 11 proposes signed approvals, which piece 8 has to weigh.
- Protection of the file against a sandbox. That is the sandbox's job: the file is never in a folder that is shared with one.
- A general layer for queries. Each subject has the few functions it needs.

## Decisions

### 1. SQLite, one file, no extra mode

`state.db` in the factory's folder, opened with `bun:sqlite`. For each connection:

| Setting | Why |
|---|---|
| Wait up to 5 seconds when the file is in use | SQLite would otherwise fail at once |
| `foreign_keys` on | A comment or a figure always belongs to a ticket |
| `fullfsync` on | The fingerprint has to be on disk before the comment is posted. On macOS the normal flush can stay in the drive's own memory |
| Rollback journal, as by default | One file at rest, as decided. There are few writes |

Every write is a `BEGIN IMMEDIATE` transaction, so that two processes that read and then write wait for each other. The file is created with mode 600.

- **Alternative: WAL.** Readers would not wait for writers, but it keeps two more files next to the database and needs care when copying. With a few writes per minute there is nothing to gain.
- **Alternative: JSON files,** as for `update.json`. They would need their own locking between processes.

### 2. One place for the form, one file per subject

```
src/state/store.ts       open, bring up to date, transaction, copy
src/state/tickets.ts     tickets and stages
src/state/comments.ts    the factory's own comments
src/state/approvals.ts   approvals given to repos
src/state/usage.ts       tokens per ticket
```

The form is a list of SQL steps in `store.ts`. The number of steps done is `user_version`. Opening a store of an older version does the missing steps and sets the number, all in one transaction. A step that was released is never changed. A later piece adds one at the end.

`user_version` is read again in every transaction. When it is no longer the program's own number, the call fails. This is for a process of the old version, such as the poller, that is still running after an update.

- **Alternative: additions only, readable by every version.** An older process could go on. But every later piece would have to keep to that rule for ever, and nothing would notice when it does not.

### 3. The form changes only when no update is open

A new version may change the store only when it is certain that the factory does not go back. The old program decides that, and removes `update.json` at the end. So `store.ts` creates or changes the form only when `update.json` is not there. Otherwise it stops and names `wozka update`, which finishes or undoes what is left. That the factory needs this after an interrupted update is not new: the hold on new runs stays until then too.

A store that already has the program's own form is used normally during an update.

A process that is refused has to end and not try again later. A process of the new version that waited until a failed update had gone back would change the store after all. The message says what to do, and `docs/state.md` names the rule.

- **Alternative: copy the store before the update and put it back.** That would be the backup that was decided against, and it would undo what the factory recorded in between, such as the id of a posted comment.
- **Alternative: the update brings the store up to date at its end.** The old program would have to call the new one for it, which is one more thing two versions have to agree on.

### 4. Tickets

| Column | |
|---|---|
| `tracker`, `key` | `github.com/acme/webshop` and `12`, or `acme.atlassian.net` and `PLAT-7`. Unique together, upper and lower case equal |
| `stage` | See below |
| `created_at`, `changed_at` | ISO 8601 in UTC |

An existing pull request or a spec PR that is handed over is a ticket too: GitHub numbers issues and pull requests together.

The stages follow section 3 of the requirements. Their names were decided by the maintainer on 16 December 2026:

| Stage | The ticket |
|---|---|
| `triage` | is recorded and being triaged, or waits for that |
| `questions` | waits for answers |
| `spec` | has its spec written |
| `spec-approval` | waits for the approval of its spec. Not to be confused with approving the files of a repo (decision 6) |
| `build` | is being worked on |
| `review` | has an open pull request |
| `ended` | was merged or closed |

`moveTicket(ticket, from, to)` changes the stage only when it is still `from`, and returns whether it did. Which moves make sense is for the pieces that make them. The list is in the code and not in the database, so a later piece adds a stage without changing the form. An unknown stage in the file is an error.

A renamed repo gives new tickets. The factory then knows nothing about the old threads, for which "act only on what comes later" was decided.

### 5. Comments: announced, then known

Two tables:

| Table | Holds |
|---|---|
| `announced_comment` | Ticket, thread (`tracker`, `key`), fingerprint, time. From before posting until the id is known |
| `own_comment` | `tracker`, id of the comment, ticket. Unique by tracker and id |

| Call | What it does, in one transaction |
|---|---|
| `announceComment` | Adds the fingerprint |
| `confirmComment` | Nothing when the id is known already. Otherwise adds the id and removes one announcement with this fingerprint in this thread |
| `withdrawComment` | Removes one such announcement |
| `isOwnComment` | True when the id is known. Otherwise, when there is such an announcement, adds the id, removes the announcement and returns true |

So every comment uses up exactly one announcement, when its id becomes known. Announcements with the same text in the same thread are interchangeable and have no number of their own. The first version of this design gave them one. A test that tries every order showed the mistake: of two equal comments, the one that was posted first was no longer recognised when the other was seen and confirmed before it.

The thread is not always the ticket: a comment can be on the spec PR or the code PR, and a Jira ticket has its pull requests on GitHub.

The store does not interpret an id. Piece 11 has to pass one that is unique within its tracker. Comments, reviews and review comments on GitHub should not be assumed to share one numbering.

- **Alternative: one table with an optional id.** Shorter, but recording an id then has to deal with a row that another process already filled with the id of a twin.

### 6. Approvals

`repo`, `content` and `approved_at`, unique by repo and content. `content` is a SHA-256 that piece 8 calculates over whatever an approval has to cover. Approving a new content leaves earlier ones valid: the base branch and the worktree of a running ticket can hold different versions, and both were approved.

There is no call to take an approval back yet. Piece 8 adds it together with the command.

### 7. Usage

One row per measurement: the ticket, a name for the measurement, the model, four numbers of tokens, and the time. The name comes from whoever measures and makes a second report replace the first. `usageOf(ticket)` returns the sums per model.

There is no price, because a subscription has none. Piece 7 finds out which figures there are, and may have to change this table.

### 8. Testing the store in an update

The old program copies the store with `VACUUM INTO` to a file next to the scratch folder of the smoke test, because that folder is handed over empty. It passes the copy as `--state <file>`. The new check `state store` opens that copy, or creates a store in the scratch folder when there is none, then records one of each kind and reads it back. The copy is removed together with the scratch folder.

The copy is made from the file as it is, without looking at its version. A damaged store stops the update there. An update that could repair it does not exist, and going on would mean testing nothing.

Within the smoke test there is no `update.json`, so decision 3 does not stand in the way.

### 9. Errors

| Situation | Message says |
|---|---|
| In use for 5 seconds | That another process of the factory is using it, and that nothing was changed |
| Not a database, or damaged | The file, and that moving it away makes the factory start with an empty state |
| Newer form | That a newer version of the factory made it |
| Older form during an update | That an update has not ended, and to run `wozka update` |

Callers pass fingerprints as 64 hexadecimal digits. Anything else is refused, which also keeps text out that was passed by mistake.

## Risks / Trade-offs

- **[A program that runs as the developer can give an approval by writing to the file]** → Known from red team finding 11. Not solved here. `docs/state.md` says so.
- **[Without a backup, damage loses all approvals and comment ids]** → Decided. Approvals are asked for again, which is the safe side. The circuit breaker of piece 11 is the hard stop for comments.
- **[An announcement that was never posted stays]** → One later comment with the same text in that thread would be ignored. Piece 11 withdraws it when posting fails. After a crash it stays.
- **[The copy passes the check, and the real store then fails to change its form]** → The step is undone and the store is as it was, but the new version cannot use it and there is no command to go back. Accepted: the check ran on the same data shortly before.
- **[A process of the new version starts during a failing update and looks for `update.json` only after the factory has gone back]** → It would change the store, and the previous version would refuse it. The time for this is very short, and nothing closes it.
- **[An empty file counts as a new store]** → The same as a lost store, for which the behaviour was decided.
- **[The SQLite of macOS differs per machine]** → The check `state store` runs on each of them.
- **[Data on disk after a power cut is not tested]** → It rests on SQLite and `fullfsync`. The tests kill processes, which is less.
- **[Nothing uses the store yet]** → The calls are a best guess at what later pieces need. They can change freely until the first release.

## For later pieces

- **Every piece that remembers something** adds a step and a file, as `docs/state.md` describes.
- **7 and 22:** never share the factory's folder itself with a sandbox, only a folder in it.
- **9:** a link in a worktree can point to `state.db`. The rule against links that leave the worktree has to cover it (red team finding 2).
- **8:** decide on signed approvals, and what is kept to show the developer what changed.
- **10:** two machines have two stores that know nothing of each other (requirements section 13, point 10).
