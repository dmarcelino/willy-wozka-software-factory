# Poller

`wozka watch` listens to GitHub, and to the Jira projects that the configuration names, and records what it finds as events in the [state store](state.md). It is the only source of events besides your own machine, where you can [start work](#started-from-your-machine) or hand over a spec: nothing else in the factory reads GitHub or Jira for work. It only reads; the writes are the [host steps](github.md). After each pass it starts the runs that the new events call for: [Runs](#runs).

The code is in `src/poller/`: `rules.ts` decides, `read.ts` reads one repo once, `thread.ts` keeps the vouched thread, `watch.ts` is the loop. The same three for a Jira project are in `src/poller/jira/`: [Jira](#jira). The repos, the labels and the people come from the machine configuration: [configuration.md](configuration.md).

## Running it

`wozka watch` runs in the foreground, in a terminal, until Ctrl-C. It does not start itself again and installs no service. `--once` reads each repo and each Jira project once, starts no run, and ends, and `--json` (only with `--once`) prints that pass's events as one JSON document.

At its start it:

1. takes `watch.lock` in the factory's folder, so only one runs per folder (`test/watch.test.ts`, "started twice"). `wozka status` and others that look whether it runs try the same lock for a moment, one at a time (`watch-look.lock`), so it tries for half a second. Then it notes in the log of the configuration when `config.yaml` was changed outside the factory's commands ([configuration.md](configuration.md#changing-it-with-wozka-config));
2. reads the machine configuration, and stops on an error in it;
3. checks each repo's token as the host steps do, and asks GitHub whose it is. A repo whose token is missing or refused is not watched, and named with what to do. The factory works for one GitHub account: a repo whose token belongs to another account than the repos before it is not watched either. A [submodule](#the-repos-of-submodules) that is only for reading is not watched, and named with why;
4. looks up [the GitHub App](github-app.md) of each owner that the configuration names one for: says once which app posts in which repos, or why it cannot and what to do. Those repos are read all the same, and no run starts there until the app can be used (`test/watch.test.ts`, "the apps are checked at the start"). An app that is added later, or that could not be looked up, is looked up before the next pass, so that the rule that [an app decides nothing](#the-rules) knows its account;
5. looks up each login on the projects' lists. A login GitHub does not know stops the start, before anything is read;
6. does the same for each Jira site and project: [The start with Jira](#the-start-with-jira);
7. looks at [what the CI of each repo does with secrets](#ci-that-gives-secrets-away);
8. runs the sweeper of the sandboxes once, and prints what it removed and what it could not.

Then it reads every repo, every 30 seconds unless the configuration names another interval, from 10 seconds to a day. After the repos it reads the Jira projects. The interval counts from the start of a pass. A list for which GitHub asks for a longer interval (`x-poll-interval`) is read no more often than that, and a repo for which GitHub says to wait (403 or 429 with a time) is skipped until then.

A failed call ends that repo's pass: the error names the repo, what was recorded stays, and the next pass reads from where reading stopped. Only a damaged or newer state store, or another error that is neither GitHub's nor Jira's, ends the watcher, with code 1. Ctrl-C stops the call in progress; what was recorded stays, and the code is 0.

Standard output gets one line per recorded event, standard error one per ignored or held-back action and per problem. A line names the repo, the issue or pull request, what happened and the login of who did it, never the text of a comment or ticket. When the event is in another repo than its ticket, as on a submodule's pull request, the line names the ticket's repo too, and the JSON has it as `ticketRepo`: each repo numbers its own issues and pull requests.

A ticket of a watched repo or Jira project that the [circuit breaker](#the-circuit-breaker) paused is named on standard error after the pass that sees it: whether runs or comments went over a limit, and the command that ends the pause. Once per pause while `wozka watch` runs; a pause from before its start is named at its first pass (`test/watch.test.ts`, "a paused ticket is named").

A request that an AI tool made, and that waits for you, is named on standard error too, once while `wozka watch` runs: what it asks for, and `wozka requests confirm` with its id. One from before its start is named before the first pass (`test/watch.test.ts`, "an open request is named").

## Runs

After each pass, `src/dispatch/dispatch.ts` turns the new events into runs, through the [engine](engine.md). It does not wait for them: the passes go on at the interval while they run (`test/watch.test.ts`, "reading goes on during a run").

| The ticket is in | Its new events | What starts |
|---|---|---|
| any but `ended`, and its title and text [wait for a confirmation](#a-text-that-waits-for-a-confirmation) | any but a merge or a close | nothing: one comment asks for the confirmation, and the events stay new. Before every other row, also of the tables below, but those for a merge or a close |
| `triage` | a trigger or comments | a [triage](triage.md) for the newest; it answers the others too |
| `questions` | comments | a triage again, with the answers |
| `triage` or `questions` | a close of its issue | nothing: the ticket ends, and its triage sandbox is removed |
| `spec`, `spec-approval`, `build` or `review` | a merge, or a close of its issue | nothing: the ticket ends ([review.md](review.md#the-end-of-a-ticket)). Before any other row: a run that waits is not continued |
| `build` or `review` | a close of its code pull request without a merge | nothing: the ticket starts over in `questions` ([review.md](review.md#a-pull-request-closed-without-a-merge)), and its later comments are triaged |
| `spec-approval` | a close of its spec pull request without a merge | nothing: the spec was rejected, and the ticket starts over in `questions` the same way |
| `build` or `review` | its draft pull request marked ready | nothing: a ticket in `build` moves to `review`; the event is done |
| `build` or `review` | a merge, close, `ready` or approval of its spec pull request, or of an earlier pull request | nothing; they are done |
| `spec` | none needed | the workflow that triage chose, once, for the event triage was for |
| `spec` or `build`, and its latest run for work failed, reached its time limit, or was refused for files that wait for approval | comments recorded after that run ended | the workflow of that run, again, for the newest comment; it answers the others too. Its other events stay new |
| `spec`, `spec-approval` or `build`, the same, and its notice could not be posted | none needed | the notice, tried again at each pass; that it failed is said once |
| `spec-approval` | a merge of its spec pull request | nothing; it is done, and said: the spec still waits for an approval ([stories.md](stories.md)) |
| `spec-approval` | its spec pull request marked ready | nothing; it is done, and the ticket stays |
| `spec-approval` | none, and a run that waits | that run, continued |
| `spec-approval`, its latest run not a `spec-fix` and failed, reached its time limit, or was refused | comments | the workflow of that run, again, for the newest comment: a `story-build` that failed before it moved the ticket starts again, not a revision |
| `spec-approval` | approvals, reviews and comments | the newest, by GitHub's time, decides: a valid approval starts the workflow named with the spec pull request (`story-build`); an approval for an earlier version of the spec is told on the spec pull request; a review or comment starts `spec-fix`. The others are done with it ([stories.md](stories.md#how-to-approve)) |
| `spec-approval`, its latest run a `spec-fix` that failed, and its notice could not be posted | none needed | the notice on the spec pull request, tried again at each pass |
| `spec-approval` or `review`, a ticket in Jira that started over in another repo | comments, reviews and approvals on its pull requests in the repo before | nothing; they are done, and `wozka watch` says so: what a run reads has only the pull requests of the repo the work is in now |
| `review` | approvals | nothing; they are done |
| `review` | reviews or comments | a run of `review-fix` for the newest; it answers the others too ([review.md](review.md)) |
| `review`, its latest run a `review-fix` that failed, and its notice could not be posted | none needed | the notice on the pull request, tried again at each pass |
| `ended` | any | nothing, also not a run that waited |
| any other | any | nothing yet: the events stay new for the pieces that come later |

A ticket of a [superproject](superprojects.md) can have a pull request in several repos. A merge or a close of one then decides these rows first, and the last one those above:

| The ticket is in | Its new events | What starts |
|---|---|---|
| `build` or `review` | a merge of one of its code pull requests, with another open | nothing: that repo's branch is deleted and its worktree goes back to the base branch. While a run works or waits, the event stays new until it ended |
| `build` or `review` | a close of one without a merge, with another open | nothing: an active run is cancelled and does not start again by itself. That repo's branch is deleted, and its change is dropped |
| `build` or `review` | a merge or close of the last one that was open | nothing: the ticket ends when one of them was merged. Otherwise it starts over in `questions` |

What each does: [superprojects.md](superprojects.md#when-a-pull-request-is-merged-or-closed), which names the tests.

A pull request that the factory did not open is a ticket of its own, with no triage ([pull-requests.md](pull-requests.md)). Its rows come before those above:

| The pull request ticket is in | Its new events | What starts |
|---|---|---|
| any stage up to `review` | a merge or a close of its pull request | nothing: the ticket ends, with no start over. Its branch is left to GitHub ([review.md](review.md#a-pull-request-ticket)) |
| `triage` | a trigger or comments, and the pull request is the factory's own | nothing: said once, and the events stay new |
| `triage` | a trigger or comments, and the pull request is a developer's spec whose check fails | nothing: one comment per event and commit lists what is missing, the events are done, and the ticket stays in `triage`. A comment from someone who can start work checks again, at the head read then |
| `triage` | the same, and the check passes | `story-build`, for the trigger at the commit recorded with it, or for a comment at the head read then. The admission records the spec and moves the ticket to `spec`; from there it has the rows below ([stories.md](stories.md#a-spec-you-wrote-yourself)) |
| `triage` | the same, and GitHub refuses to show its CI for a missing right | nothing: the pull request gets one comment that names the rights, and the events are done |
| `triage` | the same, and its CI waits | nothing: said once per head commit; the factory looks again at each pass |
| `triage` | the same, otherwise | `pr-fix` for red CI of a branch of the repo, `pr-check` for green CI, no CI, a workflow that failed without a failed job, or a fork, for the trigger; it answers the comments too. The ticket moves to `spec` when the run is admitted |
| `spec` or `build` | as for any ticket | as for any ticket: a run that waits is continued, and a comment after a failed run starts its workflow again |
| `build` or `review` | its pull request marked ready | nothing; it is done, and the ticket stays |
| `review` | reviews of people who cannot start work | nothing; they are done |
| `review`, a fork's pull request | reviews or comments | nothing: one comment that the factory cannot push to a fork, and they are done |
| `review` | reviews or comments | a run of `review-fix` for the newest, as for any ticket |

The tests are in `test/pull-request-tickets.test.ts`, the close in `test/ticket-close.test.ts`, and the rows above with the poller and the engine in `test/dispatch-events.test.ts`, "a pull request ticket".

A developer's spec, from a spec pull request once its build started, or from the terminal, has the rows of a story, with these first ([stories.md](stories.md#a-spec-you-wrote-yourself)):

| The developer's spec is in | Its new events | What starts |
|---|---|---|
| any stage, no code pull request yet | a merge or a close of its spec pull request | nothing: an active run is cancelled, and the ticket ends, with no start over ([review.md](review.md#a-developers-spec)) |
| any stage, a code pull request open | events of its spec pull request, the close by `close-spec` among them | nothing; they are done |
| any stage | a merge or a close of its code pull request | nothing: the ticket ends, with no start over |
| `spec`, a spec from the terminal | its first `handed-over` event | `story-build`, for that event |
| `spec` or `build`, its latest build failed | a new `handed-over` event (terminal), or comments (spec pull request) | `story-build` again, in the same worktree |

Its comments go on the spec pull request until the code pull request exists. A spec from the terminal has no thread on GitHub before that: a failed build is said in `wozka watch`, with the command that starts it again. The tests are in `test/developer-spec.test.ts`, in `test/dispatch-work.test.ts`, "a developer's spec" and "a spec from the terminal", and in `test/ticket-close-story.test.ts`, "a developer's spec ends without a start over".

A ticket in Jira has the rows of an issue, with its comments and closes read in Jira, and its reviews, approvals and merges on GitHub. Its line names the site and the key: `acme.atlassian.net PLAT-7: bugfix started (run 2)`. When the project requires tickets ([jira.md](jira.md)), a developer's spec and a pull request that a run may change get an issue in Jira first. While that is not possible, nothing starts for them, `wozka watch` says why once, and the factory tries again at each pass.

**No run starts on an old record.** An event can be known before the text around it is, as when Jira gives the comment and GitHub then gives no answer for the pull request. The ticket then waits, `wozka watch` says so once, its events stay new, and the first pass that reads all of it starts the run (`test/jira-dispatch.test.ts`, "a comment in Jira while GitHub gives no answer").

Every run for work first gets the ticket in `.wozka/in/ticket.json` of its worktree ([workflows.md](workflows.md#what-the-agent-reads)).

**Work that failed is started again by a comment, never by itself.** When a run for work fails or reaches its time limit and the ticket is still in `spec` or `build`, standard error says why, and the issue gets one comment that a comment starts it again ([workflows.md](workflows.md#when-a-run-fails)). A comment from someone who can start work, recorded after that, starts the workflow of that run again, in the same worktree, as a new run for that comment: for `bugfix` and `trivial` the workflow triage chose, for a story `story` or `story-build`. A comment written during the work does not; it stays new for the review loop. Only for such tickets are the events of `spec` and `build` read, so the comments that wait there do not fill the window of 1000 new events (`test/dispatch-work.test.ts`, "the work on a routed ticket").

**In review, and while a spec waits.** The new events of a ticket in `spec-approval` or `review` are read, all of them; of tickets in `spec` and `build` only merges, closes and drafts marked ready. Comments that waited in `spec` start the first revision of the spec once the ticket is in `spec-approval`, and those that waited in `build` the first fix run once it is in `review`. The events of a story's spec are in `test/spec-approval.test.ts`, and its runs and failures in `test/dispatch-stories.test.ts`, "a story". A review or comment during a fix run stays new and starts the next one after it. There is no cap on rounds: the [circuit breaker](#the-circuit-breaker) bounds them (`test/dispatch-review-and-stories.test.ts`, "the review loop and the close").

**A close cancels a run.** When a ticket that this watcher runs something for gets a merge or a close, its run is cancelled once, and said. It ends as `cancelled`, with no failure notice, and the next pass ends the ticket or starts it over ("the issue closed during a fix run", "the pull request closed during a fix run").

A run that the watcher stopped is continued once at its next start, for the same event. So is a run of a process that was killed: a pass that finds runs recorded as running that no process holds ends them as left behind first, so they hold no place, and then continues them (`test/dispatch-events.test.ts`, "a run left behind by a killed process").

**While the budget holds runs, none starts.** The [usage budget](usage.md) holds runs for every ticket from a share of a limit of the Claude plan on, and at its cap on runs in 24 hours. Each pass looks whether it does, with the budget as it is configured then. Meanwhile:

- the events that call for a run stay new, and nothing is posted about it on a ticket. A pull request with the trigger waits unread: its CI is not asked for on GitHub. So its other rows wait too, such as the comment on what a developer's spec is missing;
- what needs no run goes on: ends, start overs, events that are done, and notices. The commits that a person added on a spec branch are still taken, or the spec pull request is told why not, so that an approval that came too early is answered now and not after the reset;
- a run that is at work goes on, up to the limit itself.

At the first pass after the hold the oldest tickets start, as many as `parallel` allows. The tests are in `test/dispatch-usage.test.ts`, "while the budget holds runs".

**A run that met a limit goes on by itself.** It ends as interrupted, and its ticket is told nothing. The first pass after its wait at which nothing holds runs continues it once, for the same event, also when `wozka watch` was not running at the reset. Until then no run starts for that ticket, also not for a new comment. A wait for a limit that is not the whole plan's holds that ticket only. A merge or a close meanwhile ends the ticket as usual, and nothing is continued; where several pull requests are open, a merge of one waits for the run, as in the table above (`test/dispatch-usage.test.ts`, "a run that met a limit goes on by itself").

- **One run per ticket, oldest ticket first.** At most `parallel` runs at a time, counted with those of other processes ([configuration.md](configuration.md)). A ticket that does not fit waits for a later pass; its events stay new.
- **What waits is not said again.** A run that finds the machine full, its ticket paused or runs held starts at a later pass, with no second comment.
- **A refusal is said once.** When the engine refuses a start before the admission, for a token, the configuration or an update, standard error names the ticket and the message once, and the start is tried again at each pass (`test/dispatch-events.test.ts`, "a token that is refused").
- **A pull request is decided by its CI.** A pull request with the trigger is not triaged. Before the rows, the dispatcher reads it and its CI, for that pass only. Once a run of it is admitted, a refusal is said again, as for any ticket.

An approving review of a spec that has a text is named on standard error too: `github.com/acme/webshop #40: the approving review 3001 has a text, which the build does not read. To change the spec, comment there or request changes.`

Lines for runs, without a text of the ticket or of an agent:

| Stream | Line |
|---|---|
| out | `github.com/acme/webshop #12: triage started (run 4)` |
| out | `github.com/acme/webshop #12: triage ended: questions posted` |
| out | `github.com/acme/webshop #12: triage ended: bugfix chosen, by triage` (or `by label`, `by rule`, `by default`) |
| out | `github.com/acme/webshop #12: bugfix ended: succeeded` (or `failed`, `cancelled (stopped)`) |
| out | `github.com/acme/webshop #12: bugfix ended: it waits for the five-hour limit of the Claude plan, and goes on by itself after 2026-01-05 15:00 UTC` (or `the weekly limit of the Claude plan`; `a limit of Claude` for one that holds this ticket only) |
| err | `No run starts until 2026-01-05 15:00 UTC, because of the weekly limit of the Claude plan (budget.weekly). Runs that are at work go on, and the events wait.` (or `the five-hour limit of the Claude plan (budget.five_hour)`, `the cap on runs in 24 hours (budget.runs)`): once for each hold while `wozka watch` runs (`test/watch.test.ts`, "held during a pass") |
| out | `Runs start again.`: at the first pass after a hold that was said |
| err | `github.com/acme/webshop #12: waits. Its title or text was changed after it was handed over, and not only by people who can start work. Nothing starts until someone who can start work has read it and comments there.` (or `It was changed after it was handed over, and GitHub does not show whether that was its title or text, or by whom.`) |
| err | `github.com/acme/webshop #12: the notice that its text was changed could not be posted. <why>` |
| err | `github.com/acme/webshop #12: was changed just after it was handed over. Its text is taken once GitHub shows no change of it for a minute.` |
| err | `github.com/acme/webshop: GitHub asks to wait until <time> before it says who edited a text. The first record of a ticket waits for that.` |
| err | `github.com/acme/webshop #12: triage failed. <the reason>`: the factory's own reason, or the first line of the engine's message |
| err | `github.com/acme/webshop #12: bugfix failed. <the reason>` (or `interrupted. It reached the time limit.`): the first line of the engine's message |
| err | `github.com/acme/webshop #12: bugfix refused: files wait for your approval. See it, and approve it, with: wozka approve github.com/acme/webshop` |
| err | `github.com/acme/webshop #12: bugfix succeeded, but the ticket did not reach review: no pull request that is ready for review was opened.` |
| out | `github.com/acme/webshop #12: its spec pull request is open, and waits for an approval`: after a `story` or `spec-fix` that succeeded |
| out | `github.com/acme/webshop #12: its spec pull request was merged, which starts nothing: the spec still waits for an approval` |
| err | `github.com/acme/webshop #12: an approval for an earlier version of the spec started nothing. The spec pull request was told that the current version needs approving.` |
| err | `github.com/acme/webshop #12: the approval started nothing: the ticket's branch is no longer at the commit pushed to the spec branch, …` |
| err | `Ticket 12 of github.com/acme/webshop: the notice that the work did not finish could not be posted. <why>` (or `the notice that files wait for approval`) |
| err | `github.com/acme/webshop #12: nothing was started. <what the engine refused, and what to do>` |
| out | `github.com/acme/webshop #12: merged, so the ticket ended: its sandbox, worktree and Archon's folders were removed` (or `its issue was closed, so the ticket ended, pull request #34 closed: …`) |
| out | `github.com/acme/webshop #12: its pull request was closed without a merge, so its sandbox, worktree and Archon's folders were removed, and the ticket starts over in questions` |
| out | `github.com/acme/webshop #12: its pull request was marked ready for review, so the ticket is in review` |
| err | `Ticket 12 of github.com/acme/webshop: the branch wozka/12-fix-cart was deleted on GitHub.` (or `was gone from GitHub already.`, `stays on GitHub. <GitHub's reason>`, `was not made by the factory, so it stays on GitHub.`) |
| err | `github.com/acme/webshop #12: closed on GitHub, so its run is cancelled` |
| err | `Ticket 12 of github.com/acme/webshop: the notice that the changes for the review did not finish could not be posted. <why>` (or `the changes to the spec`) |
| err | `Ticket 12 of github.com/acme/webshop: the spec branch wozka/12-export-orders-spec was deleted on GitHub.` (or as for the branch) |
| err | `Ticket 51 of github.com/acme/webshop: the fix branch wozka/pr-51-fix was deleted on GitHub.` (or `was gone from GitHub already`, `holds commits the factory did not push, so it stays on GitHub`, or `stays on GitHub` with why) |
| err | `github.com/acme/webshop #51: its CI has not finished, or ended a moment ago and GitHub may not list all its jobs yet. Nothing starts until that is over, and the factory looks again at each pass.` (or `its CI waits for an approval on GitHub. …`) |
| err | `github.com/acme/webshop #51: its CI cannot be read, so nothing started. <GitHub's refusal> The pull request was told which rights the token needs.` |
| err | `github.com/acme/webshop #41: a pull request of the factory's, for ticket 12 of github.com/acme/webshop. A trigger on it starts nothing, and its events wait.` |
| err | `github.com/acme/webshop #51: the run starts without the fix on wozka/pr-51-fix, because the pull request's branch has commits that it does not hold. The next fix that is pushed there takes its place.` |
| err | `github.com/acme/webshop #52: a pull request of the factory's, with its fix for #51. A trigger on it starts nothing.` No ticket is made for it ([pull-requests.md](pull-requests.md#a-fix-beside-the-branch)) |
| err | `github.com/acme/webshop #57: a developer's spec that cannot be built yet, at 3f2a…, so nothing started. The pull request was told what is missing; a comment checks it again.` |
| out | `github.com/acme/webshop #57: events of its spec pull request started nothing: its code pull request is open` |
| out | `github.com/acme/webshop #57: its pull request was merged, so the ticket ended: its sandbox, worktree and Archon's folders were removed, and the developer's spec branch was left as it is` (or `was closed without a merge, …. The spec stays in the closed pull requests`) |
| err | `Ticket spec-export-orders of github.com/acme/webshop: the build did not finish. Nothing was posted on GitHub, as a spec from the terminal has no thread there. \`wozka spec hand-off export-orders\` starts it again.` |
| err | `github.com/acme/webshop #51: the run starts from the pull request's branch as GitHub has it, so the commit 3f2a… of an earlier run that was never pushed was dropped` |
| out | `github.com/acme/webshop #52: a fork's pull request was asked for a change, which starts nothing: it was told that the factory cannot push to a fork` |
| out | `github.com/acme/webshop #51: a review of someone who cannot start work started nothing: on a pull request the factory did not open, only those who can start work ask it for changes` |
| out | `github.com/acme/webshop #51: its pull request was merged, so the ticket ended: its sandbox, worktree and Archon's folders were removed, and its branch is left to GitHub` (or `was closed without a merge`; `nothing had started for it` while its CI was waited for) |

Ctrl-C, SIGTERM or SIGHUP ends the runs too: the watcher starts no more, the engine stops the runs it holds, and the watcher ends with code 0 once each is recorded as cancelled (`test/watch.test.ts`, "Ctrl-C during a triage"). A line names the tickets it waits for. A second signal ends the watcher at once, with code 128 plus the signal's number (130 for Ctrl-C): its runs stay recorded as running, and the next start ends them as left behind and continues them (`test/watch.test.ts`, "a second Ctrl-C").

### A text that waits for a confirmation

When somebody who cannot start work changed the title or text of an issue or pull request on GitHub after it was handed over, or GitHub does not show that nobody did, its first record [waits for a confirmation](#the-gap-of-the-first-record). Until a new record no longer waits:

- **No run starts for the ticket**, triage included, and none is continued. For a pull request no CI is read. Its events stay new.
- **A close or a merge still ends the ticket**, by its rows in the tables above.
- **The ticket gets one comment** for each record that waits, and not the notice of held-back text beside it. It quotes nothing and names nobody. It counts for the [circuit breaker](#the-circuit-breaker) once, however often it is tried. When it cannot be posted, `wozka watch` says so once, and each pass tries again.
- **`wozka watch` names the ticket** on standard error, once for each record that waits, and again after a restart.
- **`wozka status` shows** that the ticket waits for `a comment of someone who can start work, because its text was changed after it was handed over`, also with `--json` and while `wozka watch` does not run. A pause of the ticket, or a merge or a close that is new on it, is shown instead.

The comment, when GitHub shows that somebody who cannot start work, a bot, or somebody it does not name made a change:

```text
The title or the text of this ticket was changed after it was handed to the factory, and not only by people who can start work here. Nothing starts until someone who can start work has read it as it is now and comments here.
```

The comment, when GitHub does not show who changed what, or there is more of it than the factory reads:

```text
The title or the text of this ticket was changed after it was handed to the factory, or something else on it was, which the factory cannot tell apart. Nothing starts until someone who can start work has read it as it is now and comments here.
```

On a pull request both end with one more sentence, because a comment that is exactly `approved` is an approval there and confirms no text:

```text
On a pull request, a comment that says only "approved" does not count for this.
```

So read the issue, and then comment on it, whatever the comment says. Adding the label again does not do it either: a ticket is triggered once. Once a pass has taken the new record and it does not wait, the events that waited start what they call for: for an issue a triage for the trigger, which reads your comment too.

As a second check, the input of a triage and that of a run for work refuse a record that waits, with an error, so that no agent gets an empty ticket. The tests are in `test/dispatch-unconfirmed.test.ts`, and one from the trigger on Friday to the triage on Monday in `test/watch.test.ts`, "escape: an issue rewritten over the weekend starts nothing and is told once".

## CI that gives secrets away

Each push of the factory runs the repo's CI before anybody has read the code: [github.md](github.md#secrets-in-ci) says why that matters, and shows a gate. So `wozka watch` reads the workflows of GitHub Actions on the default branch of each repo it watches, at its start and again every 10 minutes. No run starts, and none is continued, in a repo with a job that uses secrets, has a token that can write or runs on a runner of the repo's own, and that has no gate. Each of the three has [a key that accepts it](configuration.md#secrets-in-ci). It says so once, and again when something about it changes:

```text
No run starts in github.com/acme/webshop: its CI would give secrets to code that an agent wrote, before anybody read it. In test.yml: the jobs e2e and deploy-preview get secrets. Add a gate to these jobs (docs/github.md, "Secrets in CI"), or accept the risk with: wozka config set ci_secrets accepted --project github.com/acme/webshop
```

- **The repo is read as usual.** Its events are recorded and stay new, and merges and closes still end tickets. Once the gate is on the default branch, the waiting tickets start within 10 minutes and one pass, without a restart. Once you [accept the risk](configuration.md#secrets-in-ci), they start at the next pass.
- **A run that is at work goes on.** Before it pushes, [the workflows are judged once more](github.md#the-check-at-the-push).
- **What cannot be told counts as no gate**: a condition that the factory cannot judge, a workflow that it cannot read, and a repo for which GitHub gives no answer. That last one is asked again in each pass, or once the time is over that GitHub asked to wait, also when there was an answer before.
- **A ticket in several repos** starts only when none of the repos it can push to is refused. A submodule that it only reads does not count. When GitHub does not say whether tickets still only read it, new tickets wait, and a line says why. A pull request that you hand over is worked on [without the submodules](superprojects.md), so only its own repo counts; the build of a [spec you wrote](stories.md) can push to them, so there they count. Which ones it can push to is checked again when a run starts: a submodule that got its token after `wozka watch` started was never looked at, so the run is refused until you start `wozka watch` again. A [Jira ticket](#jira) whose repo is not chosen yet is triaged unless every repo of its project is refused, because triage pushes nothing.
- **Another CI system**, such as CircleCI, refuses nothing: the factory cannot see which secrets it gives to a branch. A line names its files, so that you can look.

`wozka config` and `wozka requests confirm` say the same of a repo that a change adds, before they ask. Of a submodule that tickets only read, they say that nothing waits for it. The code is in `src/ci/`: `judge.ts` decides on texts alone, `read.ts` reads them, and `gates.ts` keeps the answers (`test/ci-gates.test.ts` and `test/ci-gates-watch.test.ts`).

## What is read

| List | How |
|---|---|
| The repo's issue events, `/issues/events` | Up to 10 pages of 100. GitHub lists them newest first, though it does not promise to: reading then stops at the page that reaches what was read before, and the first page is asked with GitHub's tag, so an unchanged list costs nothing. In another order every page is read in each pass |
| The repo's comments, `/issues/comments` | Since the last comment read, oldest first, up to 10 calls of 100. Where reading stopped is kept after each call |
| The reviews of each open pull request of a ticket | With GitHub's tag, per pull request |
| Who edited the text of an issue or a pull request | One question to GitHub's GraphQL API, for up to 100 edits. Only for a record [without an earlier text](#the-gap-of-the-first-record) |
| An issue, its events, its comments, a pull request | Only when something new concerns it: for the trigger rule, the head commit of an approval, and the vouched thread. For the trigger rule a pull request is read in the place of its issue, so that the same call gives its head commit |

Where reading stopped is kept per list, in the same transaction as the events read up to there. A restart, or a page read twice, gives no second event: each event has a key made of GitHub's ids, such as `comment-1234`, and is recorded once.

The first pass over a repo only sets where reading starts. What happened before it is not recorded, so a ticket labelled before the factory watched its repo is triggered only when the label is added again (`test/poller.test.ts`, "a ticket labelled before the first pass").

When more happened between two passes than one pass reads, what was read is recorded, and a line says from when events may be missing (`test/poller.test.ts`, "more than one pass reads").

### The repos of submodules

The repos that a project lists as `submodules` ([superprojects.md](superprojects.md)) are read too, each before its superproject, in the same passes: per submodule two lists and the reviews of each open pull request, with GitHub's tag. The tests are in `test/superproject-poller.test.ts`.

- **Nothing is triggered there.** Only what happens on the pull requests of tickets is recorded. When someone who can start work sets the trigger label on another issue or pull request, `wozka watch` says once that tickets for that repo belong in the superproject, and does not read the issue ("escape: an issue in a submodule's repo is no ticket"). A ticket that the repo had before it was listed as a submodule goes on.
- **Who counts.** Who can start work comes from the people of the project that lists the submodule. Whose review counts comes from the rights in the repo of the pull request: write access to the superproject is not enough ("escape: write access to the superproject only").
- **A submodule that is only for reading is not read**: one without a token, or a public one while the superproject is not public. The factory opens no pull request there. Whether a repo is public is in GitHub's answer to the check of the token at the start, so it costs no call in a pass, and a change counts from the next start of `wozka watch`. One that became public while a ticket has an open pull request there is still read ("a submodule that is only for reading is not read", "a submodule that became public while a ticket has a pull request there").
- **Its first pass** also reads what happened on a ticket's pull request since that was opened, as when the token was added while the watcher ran ("read for the first time after its pull request was opened"). Up to 1,000 events of the repo are looked through for that.

## Who can start work

The developer, who owns the tokens, and the people on the project's list in the configuration. They are compared by GitHub's numeric user id, never by login or email: a renamed account keeps counting, and a new account with an old login does not. A `config.yaml` in a repo, a clone or the folder `wozka watch` is started in counts for nothing; only the machine configuration does (`test/watch.test.ts`, "a config.yaml in a repo").

## The rules

Each rule is in `src/poller/rules.ts`, tested on plain data in `test/poller-rules.test.ts` and against the stand-in for GitHub in `test/poller.test.ts`. The tests whose name starts with "escape" try it as someone who may not, and have a control that does.

| Rule | Tests in `test/poller.test.ts` |
|---|---|
| **Trigger, label and assignee** (the default): the trigger label added by someone who can start work, and the issue assigned to the developer by someone who can start work, in either order. The issue then becomes a ticket in triage, and is followed as its thread. A trigger on a pull request records its head commit, as the poller read it | "label plus assignee triggers", with the escapes of a label and an assignment by someone else; "the head commit with a trigger" |
| **Trigger, label only**: the trigger label added by someone who can start work, whoever is assigned | "label only triggers" |
| **Once per ticket**: a ticket is triggered once. Adding the label again starts nothing, also when the ticket has ended, and this is said | "a ticket is triggered once" |
| **Comments** on a ticket's issue or pull request, by someone who can start work, are events. Those of others are held back. The [factory's own comments](#the-factorys-own-comments), comments of bots and edits are not events | "comments", with the escape of a comment by someone else |
| **A thread counts from when it was recorded**: a comment or review in a pull request from before the factory recorded it starts nothing, nor does its edit later. The time is GitHub's, of the answer to the call that opened or found the pull request | "a thread counts from when it was recorded" |
| **Approval**: the approval label added to a ticket's pull request, or a comment there that is exactly `approved`, by someone who can start work. It records the commit it approves, the head of the pull request when it was read. A label and a comment are two approvals. An approving review of a story's spec pull request, by someone who can start work, is an approval too, of the commit that was reviewed, and no review event | "the approval rule", with the escape of a label by someone else; for the review "an approving review of the spec" in `test/poller-rules.test.ts` and "an approving review, when the app opened the spec pull request" in `test/spec-approval-review.test.ts` |
| **Reviews** of a ticket's pull request count when their author has write or admin rights on the repo, or can start work. When GitHub does not tell the rights, the review does not count. A pending review counts once it is submitted | "reviews", with the escape of a review by someone with read access |
| **The app decides nothing**: a label, an assignment, a comment, a review or a reply by the account of [the factory's GitHub App](github-app.md) is no trigger, no answer, no approval and no review, also when the factory does not know it as its own and the app has write access | "the app's account decides nothing", with an escape for the label, the comment and the review |
| **Merges and closes** of a ticket's issue or pull request always count, by whoever did them | "merges and closes" |
| **Marked ready**: a ticket's draft pull request marked ready for review is an event of kind `ready`, whoever did it. Converting it back to a draft is none | "a pull request marked ready" |

Each event says what caused it: `via` is `label`, `assignment`, `comment`, `review`, `merge`, `close` or `ready`, an event a comment caused names it as `comment-<id>`, and a review event its review as `review-<id>`. Code that acts on an event reads these, never its key ("an event says what caused it", "an event says what caused it: a review").

## Started from your machine

`wozka start <what>` records the trigger that the label would give, for an open issue or pull request of a configured repo, or an open issue of a configured Jira project. The code is in `src/control/start.ts`, the tests in `test/start-work.test.ts` and `test/start-jira.test.ts`.

- **It only reads.** Nothing is labelled, assigned or posted. A repo or Jira project that is not in the configuration gets no call ("escape: a repo that is not configured gets no call").
- **It is the same trigger.** The key, the thread and the person of the event are those the poller records, and a pull request gets its head commit. So a label added afterwards starts nothing, and a start and the poller at the same moment give one ticket ("started once"). The event says that it came by `terminal`, or by `mcp` for a session through the MCP server.
- **It vouches for the ticket as it stood.** The event has GitHub's or Jira's time from the moment of the start. The next pass of `wozka watch` takes [the record](#the-vouched-thread), and only then the triage starts. What people who cannot start work write in between is held back ("escape: a comment in the very second of the start is held back too"). On GitHub that time is one second early, because GitHub's times have no fractions: a comment in the very second of the start is held back too, whether it came just before or just after. GitHub does not say later what a title or text was before a change, so the start keeps both as it read them, in the place of the record. A change of either after the start is then held back, however late the first pass is ("escape: a title and text changed after the start are held back"). When the issue changed in the moment of the start itself, `textNote` says that a change cannot be seen, and later ones are still held back ("changed while the start reads it"). When the start is killed right after it recorded the event, they are not kept, and [the first record](#the-gap-of-the-first-record) looks at who edited, as after a label. In Jira the history shows such a change, and it is held back ("escape: a comment and a changed description after the start are held back").
- **What is refused.** What is closed or done, a ticket that has ended, a pull request that the factory opened, and a Jira issue that is linked to open work. For a ticket that is open already, the command says its stage and changes nothing.

## The factory's own comments

Without [a GitHub App](github-app.md) the factory posts as the developer, so their account alone does not tell whose a comment is. With one, it posts as the app, and what the app's account wrote is never an event. The factory records both the same way. Before posting, a host step records the comment's fingerprint, and after it the id ([github.md](github.md)). The poller takes a comment for the factory's when its id is known, or when its fingerprint matches an announcement in its thread: then it is no event (`test/poller.test.ts`, "the factory's own comment starts nothing").

- **Recognised late.** When GitHub stored a comment with another text than was sent, the poller may have made an event of it before the host step had its id. Recording the id then sets aside, in the same transaction, every event the comment caused, whatever its kind; one that a run took already stays done. A set-aside event starts nothing and vouches for nothing ([state.md](state.md); `test/own-comments.test.ts`, "recognised after the poller saw it" and "a comment that caused another kind of event").
- **When unsure.** A comment from the developer's account that is not known as the factory's, written from 1 minute before to 5 minutes after an announcement in its thread that was neither confirmed nor withdrawn, may be the factory's: the factory was killed while posting, or got no answer. It is ignored, neither an event nor held back, and named on standard error by its id. Someone else's comment in that time is not, because the factory posts only as the developer or as the app (`test/poller.test.ts`, "when unsure whose a comment is, it is ignored"). An announcement for the app leaves no doubt about a comment of yours, so only those for your account count here. One for your account from before the app was configured still does (`test/own-comments.test.ts`, "with an app, only an announcement for the developer's account makes a comment of the developer's unsure"). This compares the computer's clock with GitHub's: set it automatically.
- **Replies and their reviews.** The step `reply` posts in the thread of a review comment ([github.md](github.md)). GitHub records each reply in a new review by the account that replied, yours or the app's. The step records both ids as the factory's, so neither the reply nor its review is an event; recording them sets aside a review event the poller made of the review meanwhile (`test/own-comments.test.ts`, "escape: the review GitHub made of the factory's reply is no event", "escape: recognised after the poller saw the review"). A review from the developer's account that is not known as the factory's, submitted within the same window around an open announcement in its pull request, is ignored and named, as a comment is ("escape: killed while replying"; `test/poller-rules.test.ts`, "one known as the factory's own is nothing; one that may be is ignored and said").
- **The check before a run.** Whatever starts a run for an event asks the state store first (`admitRun`), which checks again whose the comment that caused it is ([state.md](state.md); `test/run-admission.test.ts`).

## The vouched thread

An agent is to read a ticket's thread as someone who can start work vouched for it, and not GitHub as it is now. At each trigger and each comment of someone who can start work, and at each review that counts, the poller writes the thread as it stands to `tickets/<number>/thread.json` in the factory's folder: outside every worktree and sandbox, the folder readable by the developer only, the file `0600`. It is written beside the old one and then put in its place, so a kill leaves the old one or the new one, whole (`test/vouched-thread.test.ts`, "killed while a new one is written").

It holds the action that vouched for it, the issue's title and text, the comments of all of the ticket's threads, whether the ticket is a pull request, and the labels on the issue, each with whether its latest addition was by someone who can start work. A label whose adder GitHub does not name, or whose addition is not among the issue's events read (up to 10 pages), counts as added by someone who cannot. A label added after the record counts from the next one, at the next comment of someone who can start work ("the record holds the issue's labels and who added them"). Triage reads the labels from here ([triage.md](triage.md)). **Every item names its repo.** Comments, reviews, review comments and what is held back each have `repo` beside the number of their thread, because two repos can have a pull request with the same number ("the same number in two repos"). The record of a ticket with [submodules](superprojects.md) holds the threads of all its repos, and is taken anew at an event in any of them. When GitHub gives no answer for one of them, the ticket waits and that repo is named; the records of other tickets are taken ("it waits, the records of other tickets do not"). Of a repo that is not watched now, the record keeps what it had. This is `version` 3 of the file. Versions 1 and 2 are still read, and their items count for the ticket's one repo ("a record from before").

Each comment is marked `person`, `factory` for the factory's own, `bot`, also for what the account of the factory's app wrote and the factory does not know, or `unsure` for one that [may be the factory's](#the-factorys-own-comments); the last three are data for an agent, never instructions. The tests are in `test/vouched-thread.test.ts`.

It also holds the submitted reviews of each of the ticket's pull requests, with their state, commit, time and text, and their review comments, each with its id, the review it belongs to, the first comment of the thread it replies in, its file and line, its author, its times and its text (`reviews`, `reviewComments`). That is two more calls per pull request, only when a record is taken. A review is marked as comments are, and a review comment takes the mark of its review: the factory's replies, and the reviews GitHub makes of them, are `factory` ("a reply of the factory and the review GitHub made of it"). A pending review is left out. A record of an older version has neither, and counts as one without reviews ("a record of the form before the review loop").

**What a review vouches for.** A review is vouched when the poller recorded an event for it, which it does for one that counts, or its author can start work; its comments are vouched with it ("a review of a colleague with write access takes a new record"). Any other review, and its comments, is held back. A colleague's review vouches for its own text only: the record keeps `vouchedAt`, the time of the latest action of someone who can start work, apart from the action it was taken for, and a colleague's review does not move it. Comments of others after `vouchedAt` stay held back until the next action of someone who can start work ("a colleague's review vouches for itself only"). A record without `vouchedAt` has it at its action's time.

The record is taken for the last trigger, comment or review event of the ticket that is not set aside. When the one it was taken for is set aside, the next pass takes it again for the action before, and what came after that is held back again ("a set-aside event vouches for nothing").

### What is held back

What someone who cannot start work wrote or changed after the last action of someone who can is not in the record, only that it is there: its id, its author's login and when.

- A comment written after the action (`test/vouched-thread.test.ts`, "escape: a comment after the trigger is held back").
- A review that does not count, such as one by someone with read access, and each of its comments, whenever it was written (`test/vouched-thread.test.ts`, "escape: a review with a comment by someone with read access is held back"). The poller adds such a review to the record when it reads it; its comments are added at the next record (`test/review-loop.test.ts`, "escape: a review comment of someone with read access is not in it").
- An edit of an older comment after the action: the record keeps the text from before ("an old comment edited after the last action").
- A changed title or text of the issue, when GitHub shows a change to the issue after the action: the record keeps the text from before ("changed after the developer's comment"). Without a text from before, as at the first record, the title and text stay empty and [the record waits](#the-gap-of-the-first-record).

The next action of someone who can start work vouches for the thread as it then stands, and the held-back list starts again. For a record that waits, the title and text are looked at once more, as below.

### The gap of the first record

This is about a trigger on GitHub. Work [started from your machine](#started-from-your-machine) has its text from the start itself, so its record keeps that text and does not wait, unless the start was killed before it kept it.

A trigger can be days old when `wozka watch` first reads it. So before the first record takes the title and text, the factory looks at who changed them. It reads the issue or pull request first, then its events, which name who changed the title, and then asks GitHub who edited the text. An edit made between these calls is then known, although the text read is the older one. People are compared by their numeric user id.

| What GitHub shows since the trigger | The first record |
|---|---|
| No edit of the text and no change of the title | Takes them |
| Such changes, all by people who can start work | Takes them |
| One by somebody else, by a bot or app, or by somebody GitHub does not name, also when a later one is by the developer | Waits |
| More edits of the text than the factory reads, which is 100 entries of GitHub's list, and the oldest one read is not from before the trigger | Waits |
| More than 1,000 events, so that a change of the title can be among those not read | Takes them only when GitHub shows no change of any kind after the trigger. Otherwise it waits |
| Not who edited: GitHub refuses that, or its answer does not have it | Takes them only when GitHub shows no change of any kind after the trigger. Otherwise it waits |
| None of this speaks against it, but something on it changed after the trigger, less than a minute ago | Is not taken yet. A later pass looks again |
| No answer, an error at GitHub, or a request to wait | Is not taken. No run starts, and a later pass asks again |

**Why a minute:** GitHub can show the new text before it lists who changed it, and says nowhere how long that takes. In 12 edits by a second account on 26 December 2026 the first look, about a second later, had both. By GitHub's own clock there has to be a minute without any change, so a ticket that is changed again and again waits that long after the last change. `wozka watch` says so once.

**When GitHub does not answer** for one ticket, the others of the repo are read on. GitHub counts these questions apart from all other calls. When they are used up, only first records wait until the time GitHub names, and `wozka watch` says until when.

A change in the same second as the trigger counts as after it, because GitHub's times do not say which came first. Where GitHub does not show the edits, only a change in a later second counts, because the trigger is a change itself. The tests are in `test/vouched-thread.test.ts`, "the first record looks at who edited".

**A record that waits** has an empty title and text, says so in `unconfirmed`, and lists the change under what is held back, with its time and, when GitHub shows it, who made it. The text that was changed is not kept. Nothing starts for the ticket: [A text that waits for a confirmation](#a-text-that-waits-for-a-confirmation).

**What ends it** is the next comment or review by someone who can start work that the poller records as such. It takes a new record by the same table, with that action in the place of the trigger. So when somebody else edits again after your comment and before the next pass, the record waits again. A comment of somebody else confirms nothing. Neither does a review by a colleague who cannot start work.

**What is left of the gap** is a change from before the trigger that you did not see, such as one made while you had the page open. It counts as vouched for, because GitHub does not say what somebody saw. With the trigger by label and assignee, the later of the two is the trigger. The same holds for the comment that confirms: read the issue as it is then, and comment after that.

Later records, once there is a text, do not ask who edited. They see that the issue changed after the action, though not by whom, and keep the text from before.

## Jira

A project with a `tracker` has its tickets in Jira ([jira.md](jira.md)), and its repos are still read on GitHub: a ticket's pull requests are there, and an issue on GitHub can be a ticket too. What is above holds for a Jira ticket, with the differences here. The rules are in `src/poller/jira/rules.ts`, tested on plain data in `test/jira-poller-rules.test.ts`, and a pass in `test/jira-poller.test.ts`. All tests are against a stand-in for Jira; nothing was tried against a real site.

### The start with Jira

For each site, `wozka watch` checks the token and asks whose it is. For each project it looks for the project, finds the account of each listed person, and says what Jira does not tell ([configuration.md](configuration.md#people-in-jira)). The tests are in `test/jira-watch.test.ts`.

- A site whose token is missing or refused, or that does not answer, is named. Its projects are not read until the next start; their repos are.
- So is a project that Jira does not show to your account, and one none of whose repos can be read.
- A listed person whom Jira does not know stops the start. An address counts only when Jira shows it on exactly one active account ("escape: a display name that looks like the address stops the start").

A failed call ends the pass over that project, and names the site and the project. When Jira says to wait, all projects of that site wait. GitHub is read as before.

### What is read in Jira

| What | How |
|---|---|
| New triggers | A search for the issues of the project with the trigger label that changed since reading stopped, plus 10 minutes, because Jira's search can be behind. The time is given in minutes back from now, so that no time zone matters. Up to 10 pages; when there are more, the next pass reads on |
| The factory's open tickets | A search by the ids of their issues, 50 at a time, for which Jira is asked to be current |
| An issue, its history and its comments | Each from its own list, to its end, by the id of the issue. Only for an issue that the search shows as changed |

Where reading stopped is kept by Jira's clock, not by this machine's. It moves on only after everything that was found is handled: whoever stops the watcher in between loses nothing, and each event has a key of Jira's ids, so none is recorded twice ("nothing in Jira is missed"). The first pass over a project only sets where reading starts.

A ticket keeps its name when its issue moves to another project, and goes on. An issue that Jira does not show any more is named once and ends nothing; it is looked for again about every 10 minutes ("a ticket follows its issue").

When one issue cannot be read, the others are, and the error comes at the end of the pass. After three in a row for which Jira gives no answer, the pass ends. A refusal by Jira or a problem on GitHub does not count for that ("issues that cannot be read"). When GitHub asks to wait while the record of a ticket is taken, that repo waits, and Jira is read on (`test/jira-watch.test.ts`, "GitHub asks to wait only once the record").

### The rules in Jira

| Rule | Tests in `test/jira-poller.test.ts` |
|---|---|
| **Trigger**: as on GitHub, by who added the label and who assigned the issue last, as the issue's history says. For what the issue was created with, its creator counts. When the history does not fit the issue, nothing starts, and this is said. An app never starts work, so neither does a rule of Jira's automation that runs as an app | "a Jira issue is triggered as a GitHub issue is" |
| **A linked issue**: the trigger on an issue that is [linked to other work](jira.md#required-tickets) starts nothing while that work is open, nor afterwards when it was set before the end. This is said once | "an issue that is linked to other work" |
| **Comments** of people who can start work are events, those of apps are ignored, edits are none, others are held back | "comments on a Jira ticket" |
| **Answers**: while the ticket is in `questions`, a comment of someone who can edit the issue, or who is in a role that `inform` names, is an event too. A customer of a service desk never counts. When Jira does not tell who can edit, the comment is held back; when it gives no answer, the comment is read again in the next pass | "answers of people who can inform" |
| **No approval**: `approved` in Jira is a comment. A spec is approved on its pull request | "escape: nothing is approved in Jira" |
| **Restricted comments**, for a role, a group or the agents of a service desk, are left out: not read, not recorded, only named by their id | "restricted comments are not read" |
| **A close**: the issue is moved to a status of Jira's category "Done", whatever its name, by anyone. Moved there and back between two passes is a close too, as on GitHub | "a done issue is a closed ticket" |

The history names a status by its id. For the status the issue is in now, the issue gives the category; for another one Jira is asked. So the category is the one the status has when the factory reads it. A status that was deleted meanwhile counts as no close, and is named.

The factory's own comments are recognised as on GitHub, but only from the developer's account. While it is not known whether a comment is the factory's, the issue counts as not read to its end: once the announcement is confirmed or withdrawn, a comment that was not the factory's becomes an event ("the factory's own comments").

### The record of a Jira ticket

The same `thread.json`, taken by the pass over Jira, which reads the ticket's pull requests on GitHub too: those in the repo the ticket is for, and in its submodules. People and comments of Jira are in it by Jira's ids, as text, and people by their display name. It also has the issue's `type` and `components`. The tests are in `test/jira-thread.test.ts`.

Jira tells who changed what and when, so the record is more exact than on GitHub:

- **Summary, description, type and components** are as they were at the last action of someone who can start work. A change by such a person counts at once; one by someone else waits for the next action. For a description changed before the first record, the older text is that of Jira's history, in its plain form, and `textNote` says so.
- **A comment that was changed** after the last action is judged by who changed it last, also when it is the developer's comment.
- **An answer of someone who can inform** vouches for that person's own comments until then, and for the summary and description when every change since was by them or by someone who can start work. Everybody else's text stays held back, and labels, type and components stay as they were.

When GitHub or Jira gives no answer while the record is taken, the events stay recorded and the next pass takes it.

### Limits in Jira

- **The time in between.** A change of the description and the developer's next comment can cross: what they saw when they wrote is not known. Their comment vouches for what was there before it.
- **The search can be behind by more than 10 minutes.** A trigger that shows up later than that is missed when the watcher ran on meanwhile. Adding the label again triggers the issue.
- **A category that Jira adds later** counts as "Done".

## The circuit breaker

The factory counts, per ticket, the runs it starts and the comments it posts. With more than 5 runs in an hour or 20 in a day, or more than 10 comments in an hour or 40 in a day, the ticket is paused; the limits are settings ([configuration.md](configuration.md#the-limits)). A comment counts from the moment it is recorded before posting, also when GitHub then refuses it or the factory is killed. The notice of a pause does not count.

A paused ticket gets no run and no comment. Its events wait, and are handled after the pause ends. The factory posts one notice on the ticket, for the other people on it, and `wozka watch` names the ticket on standard error. Only the developer ends a pause, with `wozka resume <ticket>` on their machine: the ticket's key, or `github.com/acme/webshop/12` when two repos have that one. It says how many of the ticket's events wait, also changes nothing and says so for a ticket that is not paused, and does not call GitHub. What was counted before no longer counts. A comment such as `resume` on the ticket does not end a pause (`test/cli.test.ts`, "wozka resume") (`test/circuit-breaker.test.ts`; `test/run-admission.test.ts`, "a paused ticket admits nothing").

## Known limits

- **GitHub does not document the order of the repo's events.** In another order than newest first nothing is missed while fewer than 1,000 events happen between two passes, but each pass reads all of up to 10 pages (`test/poller.test.ts`, "were GitHub to list the events oldest first"). A contract test against the real GitHub checks the order: [testing.md](testing.md).
- **A bot that edits issues**, such as one that keeps a list of tasks in their text, makes a ticket [wait for a confirmation](#a-text-that-waits-for-a-confirmation) when it edits after the trigger and before the first record. That is a false alarm, and one comment ends it, unless the bot edits again before the next pass.
- **A repo whose edits GitHub does not show** can give a false alarm too. Any change of the issue after the trigger, or after the comment that confirms, then makes the ticket wait: a new label too. A comment ends it when GitHub shows no change after it until the next pass.
- **An issue with more than 1,000 events** gives false alarms as well. The factory reads the first 1,000, and a change of the title can be among the others. So any change after the trigger, or after the comment that confirms, makes the ticket wait.
- **An edit in the very second of the trigger can be missed** when GitHub does not list it yet at that moment and nothing changes afterwards. To wait a minute there would delay every ticket.
- **An announcement that stays open** (the factory got no answer, and the comment never arrived) recognises, by its fingerprint, the next comment with that text in its thread as the factory's, whenever it comes. One for the app recognises only a comment of the app's. A comment of yours with exactly that text starts nothing then.
- **Ctrl-C during a pass** keeps what was recorded, but a line may not have been printed for it. The events are in the state store either way.
- **Two machines of one developer** that watch the same repo each record the same trigger, and would each take the ticket. The factory does not prevent this yet; watch a repo on one machine only.
