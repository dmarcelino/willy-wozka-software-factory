# Poller

`wozka watch` listens to GitHub and records what it finds as events in the [state store](state.md). It is the only source of events: nothing else in the factory reads GitHub for work. It only reads; the writes are the [host steps](github.md). Nothing acts on the events yet.

The code is in `src/poller/`: `rules.ts` decides, `read.ts` reads one repo once, `thread.ts` keeps the vouched thread, `watch.ts` is the loop. The repos, the labels and the people come from the machine configuration: [configuration.md](configuration.md).

## Running it

`wozka watch` runs in the foreground, in a terminal, until Ctrl-C. It does not start itself again and installs no service. `--once` reads each repo once and ends, and `--json` (only with `--once`) prints that pass's events as one JSON document.

At its start it:

1. takes `watch.lock` in the factory's folder, so only one runs per folder (`test/watch.test.ts`, "started twice");
2. reads the machine configuration, and stops on an error in it;
3. checks each repo's token as the host steps do, and asks GitHub whose it is. A repo whose token is missing or refused is not watched, and named with what to do. The factory works for one GitHub account: a repo whose token belongs to another account than the repos before it is not watched either;
4. looks up each login on the projects' lists. A login GitHub does not know stops the start, before anything is read;
5. runs the sweeper of the sandboxes once, and prints what it removed and what it could not.

Then it reads every repo, every 30 seconds unless the configuration names another interval of at least 10. The interval counts from the start of a pass. A list for which GitHub asks for a longer interval (`x-poll-interval`) is read no more often than that, and a repo for which GitHub says to wait (403 or 429 with a time) is skipped until then.

A failed call ends that repo's pass: the error names the repo, what was recorded stays, and the next pass reads from where reading stopped. Only a damaged or newer state store, or another error that is not GitHub's, ends the watcher, with code 1. Ctrl-C stops the call in progress; what was recorded stays, and the code is 0.

Standard output gets one line per recorded event, standard error one per ignored or held-back action and per problem. A line names the repo, the issue or pull request, what happened and the login of who did it, never the text of a comment or ticket.

## What is read

| List | How |
|---|---|
| The repo's issue events, `/issues/events` | Up to 10 pages of 100. GitHub lists them newest first, though it does not promise to: reading then stops at the page that reaches what was read before, and the first page is asked with GitHub's tag, so an unchanged list costs nothing. In another order every page is read in each pass |
| The repo's comments, `/issues/comments` | Since the last comment read, oldest first, up to 10 calls of 100. Where reading stopped is kept after each call |
| The reviews of each open pull request of a ticket | With GitHub's tag, per pull request |
| An issue, its events, its comments, a pull request | Only when something new concerns it: for the trigger rule, the head commit of an approval, and the vouched thread |

Where reading stopped is kept per list, in the same transaction as the events read up to there. A restart, or a page read twice, gives no second event: each event has a key made of GitHub's ids, such as `comment-1234`, and is recorded once.

The first pass over a repo only sets where reading starts. What happened before it is not recorded, so a ticket labelled before the factory watched its repo is triggered only when the label is added again (`test/poller.test.ts`, "a ticket labelled before the first pass").

When more happened between two passes than one pass reads, what was read is recorded, and a line says from when events may be missing (`test/poller.test.ts`, "more than one pass reads").

## Who can start work

The developer, who owns the tokens, and the people on the project's list in the configuration. They are compared by GitHub's numeric user id, never by login or email: a renamed account keeps counting, and a new account with an old login does not. A `config.yaml` in a repo, a clone or the folder `wozka watch` is started in counts for nothing; only the machine configuration does (`test/watch.test.ts`, "a config.yaml in a repo").

## The rules

Each rule is in `src/poller/rules.ts`, tested on plain data in `test/poller-rules.test.ts` and against the stand-in for GitHub in `test/poller.test.ts`. The tests whose name starts with "escape" try it as someone who may not, and have a control that does.

| Rule | Tests in `test/poller.test.ts` |
|---|---|
| **Trigger, label and assignee** (the default): the trigger label added by someone who can start work, and the issue assigned to the developer by someone who can start work, in either order. The issue then becomes a ticket in triage, and is followed as its thread | "label plus assignee triggers", with the escapes of a label and an assignment by someone else |
| **Trigger, label only**: the trigger label added by someone who can start work, whoever is assigned | "label only triggers" |
| **Once per ticket**: a ticket is triggered once. Adding the label again starts nothing, also when the ticket has ended, and this is said | "a ticket is triggered once" |
| **Comments** on a ticket's issue or pull request, by someone who can start work, are events. Those of others are held back. The factory's own comments, comments of bots and edits are not events | "comments", with the escape of a comment by someone else |
| **Approval**: the approval label added to a ticket's pull request, or a comment there that is exactly `approved`, by someone who can start work. It records the commit it approves, the head of the pull request when it was read. A label and a comment are two approvals | "the approval rule", with the escape of a label by someone else |
| **Reviews** of a ticket's pull request count when their author has write or admin rights on the repo, or can start work. When GitHub does not tell the rights, the review does not count. A pending review counts once it is submitted | "reviews", with the escape of a review by someone with read access |
| **Merges and closes** of a ticket's issue or pull request always count, by whoever did them | "merges and closes" |

## The vouched thread

An agent is to read a ticket's thread as someone who can start work vouched for it, and not GitHub as it is now. At each trigger and each comment of someone who can start work, the poller writes the thread as it stands to `tickets/<number>/thread.json` in the factory's folder: outside every worktree and sandbox, the folder readable by the developer only, the file `0600`. It is written beside the old one and then put in its place, so a kill leaves the old one or the new one, whole (`test/vouched-thread.test.ts`, "killed while a new one is written").

It holds the action that vouched for it, the issue's title and text, and the comments of all of the ticket's threads. Each comment is marked `person`, `factory` for the factory's own, or `bot`; the last two are data for an agent, never instructions. The tests are in `test/vouched-thread.test.ts`.

### What is held back

What someone who cannot start work wrote or changed after the last action of someone who can is not in the record, only that it is there: its id, its author's login and when.

- A comment written after the action (`test/vouched-thread.test.ts`, "escape: a comment after the trigger is held back").
- An edit of an older comment after the action: the record keeps the text from before ("an old comment edited after the last action").
- A changed title or text of the issue, when GitHub shows a change to the issue after the action: the record keeps the text from before ("changed after the developer's comment").

The next action of someone who can start work vouches for the thread as it then stands, and the held-back list starts again.

### The gap of the first record

GitHub's REST API does not say who changed an issue's text or when. The first record, at the trigger, takes the title and text as read just after it, and says so in `textNote`: a change between the trigger and that reading cannot be seen ("the first record takes the text as read"). Later records see that the issue changed after the action, though not by whom, and keep the text from before.

## Known limits

- **GitHub does not document the order of the repo's events.** In another order than newest first nothing is missed while fewer than 1,000 events happen between two passes, but each pass reads all of up to 10 pages (`test/poller.test.ts`, "were GitHub to list the events oldest first"). A contract test against the real GitHub checks the order: [testing.md](testing.md).
- **Ctrl-C during a pass** keeps what was recorded, but a line may not have been printed for it. The events are in the state store either way.
- **Two machines of one developer** that watch the same repo each record the same trigger, and would each take the ticket. The factory does not prevent this yet; watch a repo on one machine only.
