# State store

What the factory remembers between runs and restarts is in one SQLite file, `state.db` in its folder (`~/.wozka` by default). The code is in `src/state/`. The [worktrees](worktrees.md), the [sandboxes](sandboxes.md) and the [poller](poller.md) use it. Of the commands, `wozka shell`, `wozka approve`, `wozka approvals`, `wozka revoke`, `wozka watch`, `wozka resume` and the test of a new version do.

| File | Holds |
|---|---|
| `tickets.ts` | Each ticket with its stage |
| `comments.ts` | The comments the factory posted: a fingerprint from before posting, then the id. Those whose posting is still open, with when they were announced, and the account they are posted with: GitHub's id of the account of [your app](github-app.md), or empty for yours. A reply in a review comment's thread is known by two ids: its own and that of the review GitHub made of it |
| `approvals.ts` | Which content of a repo the developer approved, as a SHA-256, and of which kind: `archon` for its `.archon/` folder, `sandbox` for its `.wozka/sandbox.yaml` |
| `usage.ts` | Tokens per ticket, run and model. `run_id` is empty for a step that belonged to no run, and for tokens from before the budget |
| `plan.ts` | What is known of the Claude plan: for the five-hour and the weekly limit a percentage, when it resets and when it was read. And what holds runs: `holdOf` ([usage.md](usage.md)) |
| `worktrees.ts` | The worktrees of each ticket: the repo, branch, base branch and folder of each, what is being done with it, and whether the factory created its branch (`own_branch`, 1 for every worktree recorded before the review loop). A ticket has one, or with a [superproject](superprojects.md) one more per submodule. `path` is the folder within the ticket's, empty for the first, and `read_only` is 1 for a repo in which nothing is committed. `findWorktree` gives the first, `worktreesOf` all |
| `sandboxes.ts` | The sandbox of each ticket for its work, and the one for its triage: its name, what it was made with, the names of its secrets, and whether it was made with Codex (`codex`, 0 for every sandbox recorded before the factory knew Codex). Never the value of a secret, and nothing of an OpenAI account |
| `threads.ts` | The issues and pull requests of each ticket, whether each is still open, how a pull request ended (`outcome`: `merged` or `closed`), and from when the factory knows it. How one ended before this was kept is unknown, and nothing takes it for merged. The [poller](poller.md) follows them |
| `events.ts` | What the poller found, each once, by a key of GitHub's ids, with how it came and the comment that caused it, until it is done or set aside. And where it stopped reading each list of GitHub, with GitHub's tag for a conditional call |
| `breaker.ts` | The circuit breaker: when each run and each comment of a ticket was counted, whether the ticket is paused and why, the claim on the notice of a pause, and when the last pause ended |
| `admission.ts` | The check before a run: `admitRun` |
| `runs.ts` | The runs of the [engine](engine.md): ticket, event, workflow, Archon's id, when each began and ended, how, and whether a cancel was asked. Until when a run waits that met a limit (`waits_until`). The run each one continues, and for a triage the workflow it chose and how ([triage.md](triage.md)) |
| `notices.ts` | What the factory told a ticket once: that text is held back, that its title or text waits for a confirmation (`text-changed`, the SHA-256 of the key of the action that the record was taken for) and that this comment was counted (`text-changed-counted`, the same), that the repo's files wait for an approval, that a run for work did not finish or was refused for files that wait for approval (the SHA-256 of the run's id), that a pull request was closed without a merge (`pull-request-closed`), that the closing comment was posted on a pull request (`closing-pull-request`), that Jira offers no transition for a moment (`no-transition`, the SHA-256 of the moment), that a `reply` step was counted (`replies`, the SHA-256 of its file), and that a pull request handed to the factory was told of the pull request with its fix (`fix-pull-request`, the SHA-256 of its repo and number) and of a commit in it (`fix-commit`, the SHA-256 of the commit). A kind and a SHA-256, never text. And routing a ticket |
| `jira.ts` | Each Jira ticket: its site, Jira's id of the issue and the repo chosen for it (`jira_ticket`), and the issue in Jira of work that started elsewhere (`linked_issue`), where a row without an id is the claim from before it is created. See [Tickets in Jira](#tickets-in-jira) |
| `repo.ts` | `repoOf`: the repo that holds a ticket's code |
| `store.ts` | Opening the file, its form, and transactions |

One more file is outside `src/state/`, beside the code that uses it: `src/spec/records.ts` holds the table `spec`, a story's spec pull request ([stories.md](stories.md)). One row per ticket:

| Column | Holds |
|---|---|
| `repo`, `branch` | Where the spec branch is: the ticket's branch with `-spec` |
| `own_branch` | 1 when GitHub had no branch of that name before the factory's first push to it. Only then may the close stage delete it |
| `pushed_commit` | The last commit the factory pushed to the spec branch, or found there. A valid approval names it |
| `change` | The folder name of the ticket's OpenSpec change, computed by the host from its own git at each push |
| `thread` | The number of the spec pull request in `repo` |
| `then_workflow` | The workflow a valid approval starts, as the workflow named it with `--then` |
| `closed` | 1 once the factory closed the spec pull request, or the ticket started over |

Two tables are beside the code for [pull requests handed to the factory](pull-requests.md). `src/pull/records.ts` holds `pull_request_ticket`: the number, the repo and name of its branch, whether that repo is a fork, and the base branch, as GitHub said them last. `src/pull/fix.ts` holds `pull_request_fix`, the branch where a fix goes that may not go to the pull request's own ([A fix beside the branch](pull-requests.md#a-fix-beside-the-branch)). One row per ticket:

| Column | Holds |
|---|---|
| `branch` | `wozka/pr-<n>-fix` |
| `made` | 1 when GitHub had no branch of that name before the factory's first push to it. Written once, right before that push, and never raised. Only with a 1 does the factory push to it, start a run from it or delete it |
| `pushed_commit` | The last commit the factory pushed to it. Only at this commit, or at that of `sending_commit`, is the branch ever deleted. A commit that somebody else put on the branch is never recorded here, also when a run started from it |
| `sending_commit` | The commit the factory began to send, until it knows that GitHub has it. So a push that was cut off is known as the factory's |
| `number` | The number of the pull request opened from it last |

It does not hold text of tickets or comments, content of repos, or credentials. Keep it that way: record an id or a SHA-256. `assertSha256` refuses anything else.

## Tickets in Jira

A Jira ticket is `{ tracker: 'acme.atlassian.net', key: 'PLAT-7' }`, and its own thread has the same two. The rest differs from a ticket on GitHub in this:

| What | On GitHub | In Jira |
|---|---|---|
| The repo of the code | The tracker | `jira_ticket.repo`, empty until triage or a rule chose one of several |
| Who caused an event | `event.actor`, a number | `event.actor_account`, an account id. `actor` is then null |
| Keys of events | `labeled-1234`, `comment-1234` | `trigger-<issue id>`, `comment-<id>`, `ticket-closed-<change id>` |
| Lists that were read up to a point | The lists of the repo | `jira-<project key>` and `jira-issue-<issue id>`, by Jira's clock |

- **Ask `repoOf(store, ticket)` for the repo, never the tracker.** It throws for a Jira ticket without one, so that no Jira site is ever cloned or pushed to. A test scans `src/` for code that takes the tracker instead (`test/jira-state.test.ts`, "no part of the factory takes the tracker of a ticket for its repo").
- **The issue's id stays, its key can change.** An issue that moves to another project gets a new key there. The factory finds it by its id, and keeps the ticket under the key it had.
- **An issue is claimed before it is created.** `claimIssue` gives the claim to one caller, and `linkIssue` writes what Jira answered in its place. `releaseIssueClaim` takes a claim back only when the issue was certainly not created ([jira.md](jira.md#required-tickets)).

The tables came with one step, so an older release refuses a store that has had it (`test/jira-state.test.ts`).

## What to rely on

- **Everything goes through `store.transaction`.** It does all of its work or nothing, with no other process in between. Put what belongs together in one transaction, such as looking at a stage and changing it.
- **A ticket moves only from the stage you name.** `moveTicket` returns `false` when another process was first. Stop then.
- **Announce a comment before posting it** (`announceComment`), and then confirm it with its id, or withdraw it when it was certainly not posted. `isOwnComment` recognises it at every moment in between. An announcement for an app recognises only a comment by the app's account, and only one for the developer's account can make the poller unsure whose a comment of the developer's is. An announcement from before there were apps is the developer's (`test/state-store.test.ts`, "with the account of an app").
- **An event is recorded once.** `recordEventIn` returns `false` for a key it knows, and changes nothing. A key is made of GitHub's ids, such as `comment-1234`, so a page read twice or a restart gives no second event.
- **An event is handed out until it is done.** `newEvents` gives those that are new, oldest first. Mark one done with `finishEventIn` in the same transaction as what you did for it: killed before, it is handed out again; done twice, the second gets `false`. An event that is set aside (`setAsideIn`) starts nothing: it is not handed out and cannot be done, and `eventsOf` still lists it.
- **Read what caused an event from the event, never from its key.** `kind` says what it means, `via` how it came (`label`, `assignment`, `comment`, `review`, `merge`, `close`, `ready`, `terminal`, `mcp`), and `comment` which comment or review caused it, in the form in which the factory knows its own: `comment-1234` for a comment of an issue or pull request, `review-comment-1234` for a review comment, `review-1234` for a review. GitHub numbers the three apart. `own_comment` and `event.comment_id` accept these forms only (`test/state-store.test.ts`, "what caused an event" and "own comments"). A trigger recorded before this was kept has `via` null. A new kind of signal is one rule of the poller that sets these; the checks below cover it as soon as it sets `comment`.
- **Started from this machine.** `terminal` is a command of the developer, and `mcp` a session through the MCP server ([mcp.md](mcp.md)). Only `triggered` and `handed-over` can come so; `recordEventIn` refuses any other kind (`test/state-store.test.ts`, "a handoff and a trigger come from the terminal or the MCP server"). A trigger from here has the key, thread and person of one that the poller reads, so the poller finds the ticket known and records no second one. `countViaIn` counts what came one way since a time, for the limit of the MCP server; use it in the transaction that records the next.
- **Start a run only through `admitRun`, which the engine calls.** In one transaction it checks that the event is new, that the comment that caused it is not the factory's own (then it sets the event aside), that neither the budget nor a limit holds the run, that fewer runs than `parallel` are running on the machine, and that the ticket is neither paused nor over its limits for runs; it counts the run, marks the event done and records the run as running with its workflow. Refused for a pause, for the budget (`held`, with what holds it and until when) or because the machine is full, the event stays new; a full machine counts nothing. Pass the limits, `parallel` and the budget of the machine configuration, read just before with `readRunSettings`.
- **A run is continued at most once.** `admitRun` with `continues` admits a done event again for the run that continues its latest run: the workflow a triage routed the ticket to, or the same workflow after a run that ended `cancelled` with `stopped`, `interrupted` with `left-behind` or `usage-limit`, or `refused` with `update`. A run that waits for a limit is not continued before `waits_until`. Anything else is `handled`. The run records what it continues, and the store refuses a second run that continues the same one (`test/run-admission.test.ts`, "a run is continued at most once").
- **One admission can cover earlier comments.** `admitRun` with `covers` marks those comment events of the same ticket done with it, or sets aside one whose comment is the factory's own. Events of another ticket or kind, or that are not new, are left as they are; a refused admission covers nothing ("one admission covers earlier waiting comments").
- **A route is recorded with the end of its triage.** Pass `routeTicketIn` as `within` to `endRun`: the workflow, how it was chosen (`label`, `rule`, `triage`, `default`) and the ticket's move to `spec` are written with the end of the run, or none of them (`test/state-store.test.ts`, "triage and routing").
- **A notice is claimed before it is posted.** `claimTicketNotice` returns `false` when the ticket was told already; `forgetTicketNotice` takes the claim back when posting failed.
- **A run ends once.** Only the engine records runs ([engine.md](engine.md)). A run is `running` until `endRun` moves it to `succeeded`, `failed`, `cancelled`, `refused` or `interrupted`; a second `endRun` gets `false` and changes nothing, also not what it was given to do `within` the same transaction. A reason comes from a fixed list: `not-approved`, `busy`, `update`, `stopped`, `left-behind`, `time-limit`, `unknown-status`, `usage-limit`. The last needs an interrupted run that says until when it waits (`setWait`). `askCancel` marks the running run of a ticket for the process that holds it, which reads it with `runOf`.
- **Announce a comment with the limits.** `announceComment` counts it for the circuit breaker and throws `Paused` when the ticket is paused or the comment would go over a limit; then nothing is recorded, and a pause it caused is kept. Announced `UNCOUNTED`, it is not counted and goes through while the ticket is paused: the notice of a pause, the comments of the close stage, and the replies of a `reply` step, which `countRepliesStep` counted once with the notice `replies` (`test/circuit-breaker.test.ts`, "an uncounted announcement"). Confirming a comment sets aside every new event it caused, in the same transaction; `confirmComment` with a review id records a reply and the review GitHub made of it together, and sets aside what either caused (`test/own-comments.test.ts`, "a reply and the review GitHub made of it are confirmed together").
- **Only `resume` ends a pause.** What was counted until then no longer counts. `claimNotice` gives the notice of a pause to one caller.
- **Where reading stopped moves with its events.** `keepFeedIn` belongs in the transaction that records the events read up to there, so a kill leaves both or neither.
- **A thread belongs to one ticket.** `recordThreadIn` refuses an issue or pull request of another ticket. The host step that opens a pull request records it.
- **An approval stays until it is taken back.** `approve` adds one, and `revoke` takes back all of a repo. The content itself is not here but in the factory's clone of the repo: [sandboxes.md](sandboxes.md).
- **A kind of event that a release does not know is an error that names it.** The review loop added `ready`; an older release refuses to read such an event (`test/state-store.test.ts`, "an event of a kind this version does not know is named"). It cannot meet one in practice: the same release added the step `own_branch`, so an older release refuses the whole store first (`test/worktree.test.ts`, "a store from before the factory knew whose branch it is").
- **A spec record belongs to one attempt.** `beginSpecIn` records the spec branch before the factory's first push, with whether GitHub had it; an open record stays as it is, and a closed one of an earlier attempt is replaced. A commit, a change name that is not one plain folder name (no `/`, no `..`, no leading dot), a number or a workflow that is not a plain name is refused and not repeated. The step `spec` came after `own_branch`, so an older release refuses the store (`test/state-store.test.ts`, "the spec of a story").
- **There is no backup.** A store that is gone becomes an empty one. A damaged one is an error that names the file, and nothing replaces it.

Only the user's own account can read the file. A program that runs as the developer can change it, approvals included. They are not signed: the factory's program has no signature by which macOS could tell it from another, so such a program could probably read the key for that as well. This was not tried.

## During an update

The store gets a new form only when no installation or update is open, because until then the factory may go back to a version that cannot read it. `openStore` then throws an error that names `wozka update`. **End the process on that error, and do not try again in it.** A program of the new version that tries again after the factory went back would change the store after all.

A process that still runs the previous version when the form changes gets an error at its next call. It has to end too.

## Add something to remember

1. Add a step at the end of `STEPS` in `src/state/store.ts`. Never change a step that was released: stores that have had it do not get it again.
2. Add a file in `src/state/` with the functions for it, and tests in `test/state-store.test.ts`.

For example, a priority for each ticket:

```ts
import type { Store } from '../src/state/store.ts';
import { type Ref, ticketId } from '../src/state/tickets.ts';

/** The step for STEPS. */
export const step = `CREATE TABLE priority (
  ticket_id INTEGER PRIMARY KEY REFERENCES ticket (id),
  priority INTEGER NOT NULL
) STRICT;`;

export function setPriority(store: Store, ticket: Ref, priority: number): void {
  store.transaction(db => db.run('INSERT OR REPLACE INTO priority VALUES (?, ?)', [ticketId(db, ticket), priority]));
}

export function priorityOf(store: Store, ticket: Ref): number | undefined {
  return store.transaction(
    db => db.query<{ priority: number }, [number]>('SELECT priority FROM priority WHERE ticket_id = ?').get(ticketId(db, ticket))?.priority
  );
}
```

Use `STRICT`, so that SQLite refuses a value of the wrong type. Use `COLLATE NOCASE` for names of repos and trackers, because GitHub does not tell upper and lower case apart in them.

The smoke test tries every new version on a copy of the store before it becomes active: [smoke-test.md](smoke-test.md).
