# Design

## Context

See `proposal.md` for why and for the decisions, and the specs for what. What this design builds on:

| Part | What it does today |
|---|---|
| `src/config/machine.ts` | Strict keys. `projects[].repo` is the key of an entry; `readStatusNames` and `readTriage` look an entry up by repo. `people` are logins. A rule has one `when.label` and a `workflow` |
| `src/poller/` | `readRepo` reads one repo's lists; `rules.ts` decides on plain data with numeric ids; `thread.ts` takes the vouched record, a file per ticket (version 1, numeric ids); `watch.ts` checks tokens and people at the start, and its loop catches only `GitHubError` |
| `src/state/` | `Ref {tracker, key}` is documented for `acme.atlassian.net` and `PLAT-7`. But `event.actor` is an integer, and the forms of thread keys, own comment ids and lists are GitHub's. A thread needs a tracker with a `/` |
| `src/dispatch/dispatch.ts`, `src/triage/triage.ts`, `src/host-steps/host-steps.ts`, `src/pull/` | Take `ticket.tracker` for the code repo |
| `src/engine/`, `src/sandbox/ticket-sandbox.ts` | A triage has one repo, whose base branch is copied to `code/`, beside `input/` and `answer/`. The run's workflows come from that repo's approved `.archon/`, the developer's folder and the factory |
| `src/host-steps/host-steps.ts` | `postOnIssue`, `noticePause` and `status` refuse or skip a ticket that is not on GitHub |
| `src/outgoing/text.ts` | Takes a text apart into `Part`s and writes GitHub's Markdown anew. `Outgoing.comment` needs a repo |
| `src/worktree/names.ts`, `Outgoing.pullRequest` | Already right for `PLAT-7` |

What Jira offers was looked up in Atlassian's documentation, and with anonymous reads of one public Jira site, in December 2026. Nothing was tried with a token, and nothing was written. What the design relies on:

| Fact | How sure |
|---|---|
| A token with scopes works at `https://api.atlassian.com/ex/jira/<cloudId>/rest/api/3/…` with basic auth `email:token`, not at the site. It expires within a year | Documented |
| `GET https://<site>/_edge/tenant_info` gives the cloud id without a sign-in | Documented and seen |
| The old search is gone. `search/jql` returns only ids unless fields are named, pages with a token, and lags by seconds to minutes. `reconcileIssues` makes up to 50 named issues current | Documented; the removal seen |
| Comments and history embedded in a search result are cut without an error | Seen: 20 comments, 40 changes |
| `GET issue/<id>/changelog` is oldest first, in pages. A `labels` item holds the whole set before and after, separated by spaces, as strings | Order documented; the labels seen |
| Labels set at creation leave no entry | Seen on many issues; not documented |
| A `description` item holds the old and the new text, not in Jira's document format | Seen |
| An edit of a comment shows only in `updated` and `updateAuthor`, and moves the issue's `updated` | Documented; the last part seen |
| An account that does not administer the project cannot read roles, the permission scheme or another person's rights | Documented |
| User search matches the start of the display name or the address, hides addresses, and gives an empty list without the right to browse users | Documented |
| Transitions list only what this account can do now, and an empty list when it may do none | Documented |
| Only categories have an order | No other order found |
| Issues moved to another project answer under their old key and their id | Key documented and seen; that the id stays is not stated |

## Goals / Non-Goals

**Goals:**

- One set of rows in the dispatcher. A Jira ticket gives the same events as a GitHub issue, and from there runs, limits, reviews and ends are shared.
- Every place that means "the repo of the code" says so. A Jira site is never taken for a repo.
- Fail closed: whatever Jira does not tell counts as "cannot start work", "cannot inform" or "held back".

**Non-Goals:**

- A general interface for trackers. There are two, and they differ in who tells what. They share the events and the record, not the reading.
- Jira Data Center, webhooks, OAuth apps.
- The exact wording of comments and messages beyond what the specs require.

## Decisions

### 1. Where the parts are

| File | What |
|---|---|
| `src/jira/api.ts` (new) | The client: one method per call, a 60 second limit, no redirects, no retry, `JiraError {status, sent, waitUntil, refused}`. Address and token injected for tests, as in `src/github/api.ts` |
| `src/jira/token.ts` (new) | Keychain service `wozka-jira`, account = the site; the command and the texts for a missing or refused token |
| `src/jira/adf.ts` (new) | Jira's document format: reading it as Markdown, writing it from `Part`s, and its canonical text (decisions 6 and 7) |
| `src/jira/people.ts` (new) | The accounts of listed people, and who can inform (decision 4) |
| `src/jira/issues.ts` (new) | Creating a required issue once, linking, transitions (decisions 8 and 10) |
| `src/poller/jira/read.ts`, `rules.ts`, `thread.ts` (new) | One pass over a Jira project, the rules on plain data, and the record |
| `src/poller/watch.ts` | The start checks of a site; the loop over both sources; `JiraError` handled as `GitHubError` is |
| `src/config/machine.ts` | The new keys; an entry found by repo or by site and project |
| `src/state/jira.ts` (new), `store.ts`, `events.ts`, `threads.ts`, `comments.ts` | The store step and the forms of Jira's ids (decision 2) |
| `src/state/repo.ts` (new) | `repoOf(store, ticket)` |
| `src/triage/`, `src/engine/archon-engine.ts`, `src/sandbox/ticket-sandbox.ts` | Several repos (decision 9) |
| `src/host-steps/host-steps.ts`, `status.ts` | Comments, links and transitions for a Jira issue |
| `src/outgoing/text.ts` | `Outgoing.jiraComment`, the key in commit messages, Smart Commits |

### 2. The state

One store step, append-only as before:

- `jira_ticket (ticket_id PRIMARY KEY, site, issue_id, repo NULL, UNIQUE (site, issue_id))`
- `linked_issue (ticket_id PRIMARY KEY, site, issue_id NULL, key NULL, claimed_at)`, where a row without an id is a claim
- `event.actor_account TEXT`, set for events from Jira, with `actor` then null

A Jira ticket is `{tracker: 'acme.atlassian.net', key: 'PLAT-7'}`. Its own thread has the same tracker and key, of the kind `issue`. Event keys are `trigger-<issue id>`, `comment-<id>` and `ticket-closed-<change id>`. Own comments stay `comment-<id>`, by tracker.

Where reading stopped uses `feed` with two new list names: `jira-<project key>` and `jira-issue-<issue id>`. The first holds two times by Jira's clock: from when the project is read, and up to when.

`repoOf(store, ticket)` gives the tracker for a ticket on GitHub and `jira_ticket.repo` for a Jira ticket. It throws when that is empty. Task 2.2 replaces each use of `ticket.tracker` as a repo by it, and a test scans `src/` for the ones that are left.

*Rejected:* the repo as the tracker of a Jira ticket, with `PLAT-7` as the key. It would need fewer changes, but the repo is not known at the trigger, and two sites could collide.

### 3. One pass over a Jira project

1. **New triggers.** Search `project = "PLAT" AND labels = "wozka" AND updated >= "-<n>m"`, with only `labels`, `assignee`, `creator`, `created`, `updated` and `issuetype` as fields. `n` is the minutes from where reading stopped to now, by the `Date` header of Jira's answers, plus 10 minutes of overlap. A relative time needs no time zone.
2. For each issue found that is no ticket yet and passes the trigger rule on its current values, read the whole history page by page and decide who set the label and the assignee (decision 5).
3. **Open tickets.** Search `id in (…)` with `reconcileIssues` for the project's open tickets, up to 50 at a time, for `updated`, `status` and the key. Only issues whose `updated` changed are read further: history and comments, each from its own endpoint, never from the search result.
4. Record events, the record and the position in one transaction per issue, as `readRepo` does per page.

The overlap covers a search that is behind. Keys make a second read harmless. A trigger counts only when the later of label and assignment is after the time from which the project is read.

Tickets whose issue moved are found by id, so they stay in step 3. `wozka watch` reads an entry's repos on GitHub in the same pass.

*Rejected:* epoch milliseconds in the search. They worked on the public site, but no documentation names them. *Rejected:* one search for all changes of the project: it reads issues that have nothing to do with the factory.

### 4. People

`Who` gets a Jira twin: `{ developer: string, people: Set<string> }`, account ids. The developer's comes from `myself`. The people's come from the entry:

- `jira: <account id>`: looked up once to see that it exists and is a person.
- `email`: user search. It counts only when exactly one active account of the type `atlassian` comes back with `emailAddress` equal to the one asked for, without regard to case. The search also matches display names, which anyone can choose, so an answer with a hidden address is not enough.

An unknown person stops the start, as an unknown login does.

`canInform(account, issue)` is asked only for a comment in the stage `questions` by someone who cannot start work and whose account type is `atlassian`:

- **By default:** `user/permission/search?permissions=EDIT_ISSUES&accountId=…&issueKey=…`. It answers for this issue, and so also covers a reporter's rights.
- **With `inform`:** the direct members of the roles, read once per start.
- **403, 401 or 404:** no. Any other failure ends the pass for this ticket, and it is read again, so that no answer is lost.

At the start the same call for the project tells whether the developer's account may ask at all, for the line in `wozka watch`.

### 5. Who set a value

`setterOf(value, current, creator, history)` for labels and the assignee, on plain data:

1. Walk the history from the newest change to the oldest, and undo each change of the field from the current value.
2. The first change that added the value gives its author and time.
3. When no change added it, and the value undone to the start still holds it, the creator set it, at the issue's creation.
4. When a change does not fit the value it should have led to, nobody set it.

The same walk gives the value of the issue type, the components, the summary and the description at a given time. For the description it gives Jira's plain form of the older text, marked as such in the record.

Changes with a field the factory does not know are skipped. Fields are matched by `fieldId` where there is one, since the names vary in case.

### 6. The record

Version 2 of the record file adds what a Jira ticket needs: ids as text, `type`, `components`, and who vouched as an account id. The reader accepts version 1. Agents get the same input as for GitHub, with `ticket.key` beside `ticket.number`, which is null for Jira.

`vouchFor` takes the kind of action:

- **Someone who can start work:** the thread as it stood then, as today. Issue type and components as they stood then, too.
- **An answer by someone who can inform:** the last record, plus this person's own comments since, plus the summary and description when every change since was made by this person or by someone who can start work. Everything else stays held back, and labels, type and components stay as they were.

Reading Jira's format gives Markdown for the parts that have one. A mention becomes `@` and the name, a card its address, a picture or file a note with its name. For an unknown part only the text inside it is taken. Depth is limited to 50.

Comments with `visibility`, or with `jsdPublic` false, are dropped when they are read, before anything is written.

### 7. Comments of the factory

`Outgoing.jiraComment` shares `partsOf`, the cleaning of characters and `withLinks` with the GitHub writer, and has its own writer that builds nodes from a fixed list. Text always becomes a text node, so nothing an agent writes can become a mention or a card. Links are the `link` mark on text that shows the address. The result is cut so that its JSON stays under 32,000 characters, the smaller of the two limits Atlassian names.

The fingerprint of an announced comment is the hash of its **canonical text**: the text of all nodes with a mark for each block, not the JSON, since Jira may add attributes. The reader computes the same from what Jira returns.

If the trial of task 1.3 shows that Jira changes even that, the comment carries the fingerprint in a comment property, which Jira lets the same call set. A property alone is no proof of who wrote a comment, so it counts only on a comment from the developer's account. The window for unsure comments stays as the last line, as on GitHub.

`postOnIssue`, `noticePause` and `closed without a merge` choose the client by the ticket's tracker. The rest of the flow, counting, announcing, confirming and looking for a first one, is shared.

### 8. Statuses

`moveIssue(issue, moment, names)`:

1. Read the current status with its category. Its name is already one of the moment's: nothing to do.
2. **May it move at all?** From an earlier category to a later one; or, at `review`, from a name of `started` within the same category. Otherwise the result says `further`.
3. Read the transitions with their fields. Take the names in order, and for each the first transition whose target has that name, is not in the category "Done", and needs no field without a default.
4. None: claim the notice `no-transition` with the moment as its fingerprint, and comment once.

Categories are compared by `statusCategory.key`: `new`, `indeterminate`, `done`. An unknown key counts as `done`, so nothing moves. The stage moves in the same way as when no GitHub Project fits.

A linked issue (decision 10) goes through the same function. Its comment for a missing transition is posted there.

### 9. Triage among several repos

Before the triage starts, rules that name a repo are applied to the vouched record. With a repo known, by a rule or because there is only one, everything is as today with that repo.

Otherwise:

- `openTriage` takes a list. It copies each base branch to `code/<owner>--<name>/` and runs the guard's check for each. The sandbox is reused only for the same list at the same commits.
- The run's folder holds the factory's and the developer's workflows, and no repo's.
- The input gets `repos`: name and folder of each.
- `readAnswer` takes the list. With one, the keys have to be `repo`, `why` and `workflow`, and `repo` has to be on the list.
- `routeTicketIn` writes `jira_ticket.repo` with the route.

The fixed text of the triage command gets one paragraph on several repos. A developer's own `triage.yaml` that does not know about repos fails with a message that names the missing key. `docs/triage.md` says how to add it.

A start over clears the repo in the transaction that moves the ticket to `questions`, only for an entry with several repos.

*Rejected:* a separate run that only picks the repo. It would cost a second run per ticket, and the choice needs the same reading of the code. *Rejected:* choosing from the names of the repos without their code.

### 10. Required tickets

`ensureIssue(ticket)` runs before the admission, beside the engine's other checks, so a failure leaves the event new. `wozka spec start` calls it before it makes anything.

1. A linked issue exists: done.
2. A claim without an id exists: search for issues that the developer's account created in the project since the claim, and compare the last line of the description, which names the ticket: `Work item: github.com/acme/webshop/57`. Found: link it. Not found and the claim is younger than 15 minutes: say so and wait. Older: claim again.
3. Otherwise write the claim, create the issue, and record its id and key.

The start checks read the fields for the configured type, and name those that are required, have no default and are not configured.

The description is the factory's own text with the pull request's address. The summary is the change's name or the pull request's title, cleaned, at most 200 characters.

### 11. Commit messages and Smart Commits

`Outgoing.message` gets the ticket's Jira key and adds the last line `Ticket: PLAT-7` itself. The list of what other programs act on gets one more pattern: an issue key, then up to 200 characters on the same line, then `#` before a letter. The same invisible character goes behind the `#` as for the others. It holds for descriptions and titles too, since a squash merge makes a commit message of them.

### 12. Tests

- `test/stand-in-jira.ts`: one site on `127.0.0.1` with projects, issues, history, comments, transitions, roles and rights. It acts as given people, an app and a customer, has its own clock, answers 401 without the token, refuses unknown calls, and can let its search lag.
- `test/jira-contract.ts`: the shared suite, run by `test/jira-api.test.ts` against the stand-in, and by `jira/contract.test.ts` against a real project named in `WOZKA_TEST_JIRA`, such as `acme.atlassian.net/TEST`. The script is `test:jira`.
- `test/ticket-at-jira.ts`: `ticketAtGitHub` plus a Jira ticket.
- New test files, not longer ones, since several existing ones are near the limit of four minutes.

## Risks / Trade-offs

- **[Most facts about Jira are read, not tried]** → Section 1 of the tasks tries them first on a real project. When there is none, the stand-in follows the documentation, and the change's summary says that nothing was tried with the real Jira.
- **[A Jira administrator can run a rule under the developer's name, and the history then shows the developer]** → Accepted and documented. It needs an administrator's rights in Jira, and the spec's approval stays on GitHub.
- **[Without the right to administer the project, colleagues cannot answer triage]** → `wozka watch` says so at each start. The developer answers, or adds a person to `people`.
- **[In an open team-managed project everyone on the site can edit issues, and so can inform]** → It follows the decision in section 10, which accepts that people who can inform shape the change. `docs/jira.md` names it, with `inform: []` as the way out.
- **[The token reaches every project of its account]** → Jira offers no smaller one. It stays on the host, goes to one address, and the reach is documented.
- **[A comment on a service desk issue is visible to the customer]** → Jira's API cannot create an internal one. `docs/jira.md` says so.
- **[A rule in Jira could act on the text of a factory comment]** → Not prevented. Documented.
- **[A place that still takes the tracker for a repo is missed]** → `repoOf` throws, `checkedRepo` refuses a site as a repo, and a test scans the source.
- **[Labels set at creation are credited to the creator because of an absence]** → Only when the whole history agrees, and tried in task 1.2. If the trial shows another cause, creation no longer counts, and the developer adds the label afterwards; that needs a change of the spec, so the run asks.
- **[Jira changes the text of a comment it stores]** → Task 1.3, the property as the way out, and the window for unsure comments.
- **[Several copies make a triage slower and larger]** → Only for projects with several repos and no rule for the repo.

## Migration Plan

One store step. An older release refuses the new store, as with every earlier step, so going back is not supported. Records of version 1 stay readable and are written anew at the next action. A machine configuration of today is valid and unchanged in meaning, and without a tracker nothing of this change runs but the new pattern for Smart Commits.

## Decisions during implementation

The table of decisions in `proposal.md` was taken as written when the unattended run started on 2026-12-22.

**D1. Nothing was tried with the real Jira.** Section 1 of the tasks needs a Jira project for tests and a token, and there was none: `WOZKA_TEST_JIRA` was not set and no note names a project. The tasks have a way out for this, and it was used: the stand-in follows the table of facts above, and `jira/` holds the same tests for a real project. Not tried are: each call with a token; what the history shows for labels at creation, for two labels at once and for a changed type, component or description; what Jira keeps of a comment and the longest one it takes; how long the search is behind, so the overlap of 10 minutes is not confirmed; an account without "Administer Projects"; a hidden address; the id after a move; and everything with a second account. The fingerprint is that of the canonical text (decision 7). The project's own Atlassian connector was not used to write to Jira, because nobody allowed a project for that. Source: the tasks, section 1. Likelihood that Jira differs somewhere: Common, as each fact is only read. Undo: none; run `bun run test:jira`.

**D2. A failed link on the Jira issue does not fail the step that opens the pull request.** The specs say this for a link that Jira refuses, and leave open what happens when Jira gives no answer. The step succeeds in both cases, and its answer has `notLinked` with the reason. Failing the step was rejected: at that moment the pull request is open and the ticket is in `review`, so the run would end as failed for work that is done. A repeated step sets the link. Source: the spec of `host-steps`. Likelihood: Rare (Jira does not answer at that moment). Undo: "revert D2" lets the step fail when Jira gives no answer.

**D3. The comment about a missing transition is posted first and recorded after.** Decision 8 says to claim the notice first. A kill between the claim and the comment would then lose the comment for good. The step now looks whether the notice was recorded, posts, and then records it, as `closeSpec` does with its comment; a repeated step finds the comment that Jira already has, so there is still only one. Source: the existing code of `closeSpec`. Likelihood: Rare (a kill in that second). Undo: "revert D3" claims first.

**D4. A `review-fix` run on a pull request ticket needs a ticket too.** The spec says "before the first run that can change code", and names `pr-fix`. A pull request that first got a `pr-check` and then a review starts with `review-fix`, which also changes code. It now gets its issue at that moment. Only checking `pr-fix` was rejected, because such work would then never have a ticket. Source: the spec of `required-tickets`. Likelihood: Common in a project that requires tickets. Undo: "revert D4" limits it to `pr-fix` and `story-build`.

**D5. `wozka spec start` frees the name when Jira refuses the issue, and keeps it when Jira gives no answer.** The name of a spec can be used once. When Jira certainly created nothing, the factory removes the ticket it had just recorded, so the same command works after a correction. When it is not known, the ticket stays with its claim, and the same command run again looks for the issue first and goes on. Always keeping the ticket was rejected, because a wrong configuration would use up the name; always removing it was rejected, because a second issue could be created. Source: the spec, "An issue is created once". Likelihood: Common for a refusal, Rare for no answer. Undo: "revert D5" uses up the name in both cases.

**D6. The status names of a linked issue come from the project that the work is in.** A linked issue is always in the tracker of that project, so there is one list. Source: decision 8. Likelihood: Always for a linked issue. Undo: none needed, there is no other list.

**D7. Smart Commits are broken without a limit of 200 characters, and in link addresses too.** Decision 11 breaks a `#word` up to 200 characters after a key. A text of 201 characters between them would have got past it. Now each `#word` behind a key on the same line is broken, however far. In a link address the `#` part is written in another way that a browser reads as the same (`#%64one`); a few sites may then open the page without jumping to the place. Keeping the limit was rejected, as an agent can write 201 characters. Source: the spec of `outgoing-text`, which names no limit. Likelihood: Rare. Undo: "revert D7" puts the limit back and leaves addresses alone.

**D8. Some files have other names or places than decision 1 says.** `src/jira/issues.ts` became `move.ts` (statuses), `required.ts` (required tickets) and `connect.ts` (the client for a site of the configuration), because the three have nothing in common. The writer of Jira's document format is in `src/outgoing/text.ts` and not in `adf.ts`: it uses the private cleaning code there, and the two files would otherwise import each other. Nothing outside notices. Likelihood: Always. Undo: "revert D8" moves the code.

**D9. An answer 401 about rights or roles is checked once more.** Decision 4 says that 401 means "no". Jira gives the same answer for a token that has just expired, and an answer of a colleague would then be passed over for good. On a 401 the factory asks Jira whose token it is; when that fails too, the pass ends for this ticket and is tried again. When it works, the answer is "no" as designed. Source: the spec, "no answer is lost". Likelihood: Rare (a token that expires during a pass). Undo: "revert D9" takes each 401 as "no".

**D10. The configuration refuses a few more mistakes than the spec names.** Refused are also: a project key in lower case, a name under `tickets.fields` that does not look like a field id of Jira (such as `Story Points`), `components` under both `tickets.components` and `tickets.fields`, and one login twice with different accounts in Jira. A bad `email` under `jira` is refused without showing it, because it could be a token that was pasted there. Accepting these was rejected: each would fail later, at Jira, with a less clear message. Source: the convention of strict keys in `machine.ts`. Likelihood: Common while somebody writes the file. Undo: "revert D10" removes the checks.

**D11. The factory's merge commits name the ticket as well.** When the factory merges the base branch by itself, git's own message was used. The spec says that each commit of a Jira ticket names it, so that message now ends with `Ticket: PLAT-7` too. For tickets without an issue in Jira the message is as before. Source: the spec, "The commits of a Jira ticket name it". Likelihood: Common. Undo: "revert D11" leaves these messages alone.

**D12. A wait that Jira asks for holds for the whole process, and not for others.** When Jira answers "too many requests", each client for that site in `wozka watch` waits until the time that Jira named. A host step is another process and does not know of it: it is refused by Jira itself, fails with that reason, and can be repeated. Writing the time to the store was rejected as more than the spec asks. Source: the spec of `jira-token`, "Jira's limits are respected". Likelihood: Rare. Undo: "revert D12" lets each client wait on its own.

**D13. Some tests are in other files than the tasks name.** The tasks ask for new files, because several old ones take nearly four minutes, which is the limit. The tests of the state for Jira are in `test/jira-state.test.ts` and not in `test/state-store.test.ts`. Those of triage among several repos, with the one that a sandbox is used again only for the same repos and commits, are in `test/jira-repos.test.ts` and not in `test/triage-repos.test.ts` and `test/ticket-sandbox.test.ts`. Nothing was left out. Source: design decision 12, "New test files, not longer ones". Likelihood: Always. Undo: "revert D13" moves the tests.

**D14. A triage that ends with questions records no repo.** A rule can name the repo of a ticket before triage asks something. The spec records the repo together with the route, so after a question it is still open, and the next triage chooses again by the same rules. Recording it early was rejected: a corrected component or rule would then have no effect. A project with one repo has it from the trigger. Source: the spec of `state-store`, "The repo is chosen". Likelihood: Common in a project with several repos. Undo: "revert D14" records the repo of a rule at once.

**D15. The sandbox of a triage is known by its repos and their commits.** Until now only the commit was compared. Two repos can have the same commit, as a fork has, and a sandbox with the wrong copy could then be used again. After the update each triage sandbox that is still there is made again once. Source: decision 9. Likelihood: Rare for the mistake, Always for making it again once. Undo: "revert D15" compares commits only.

**D16. No run starts while the record of its ticket is behind its events.** The poller records an event first, and then takes the record of the ticket, which is the text that an agent reads. When Jira gives the comment and GitHub then gives no answer for the pull request, the dispatcher started a run that did not have that comment, and the comment counted as answered. This was possible before with GitHub alone, and is more likely with two services. The dispatcher now lets such a ticket wait, says so once in `wozka watch`, and starts the run after the first pass that reads all of it. This holds for tickets on GitHub too. Leaving it was rejected, because the spec of `jira-events` says that nothing in Jira is missed. A run that was stopped and is continued does not wait. Source: a finding during the work on `wozka watch`. Likelihood: Rare (one service gives no answer in the pass that reads an event). Undo: "revert D16" starts runs on the record that is there.

**D17. A search that is more than 10 minutes behind can miss a trigger.** This follows from decision 3 and is no change of it. Each pass looks back 10 minutes further than where the last one stopped. When Jira's search shows a new label later than that, the factory does not see it, unless the issue changes again. Looking back further was rejected without a measurement: each pass would read more, and Atlassian names no limit. Known tickets are asked for by their id and do not have this gap. `docs/poller.md` names it under "Limits in Jira". Likelihood: Rare, as far as is known; the real delay was not measured (D1). Undo: none; the constant `OVERLAP_MINUTES` (how far each pass looks back) in `src/poller/jira/read.ts` sets it.

**D18. How the end of an issue is read from its history.** The history of an issue names each status it had, and not the category of that status. The factory asks Jira for the category once per status, so what counts is the category when it is read, not when the issue was moved. A status that was deleted since is taken for no close, and `wozka watch` says so once. A category that the factory does not know counts as "Done", so the ticket ends and nothing more is started. An issue that is done and opened again between two passes ends its ticket, as on GitHub. Source: the spec, "A done issue is a closed ticket". Likelihood: Rare (a workflow of Jira is changed while a ticket is open). Undo: "revert D18" looks at the present status only.

**D19. What is written on a pull request in a repo that the ticket left starts nothing.** A Jira ticket of a project with several repos can start over, and triage can then choose another repo. A comment on the old pull request started a run in the new repo that did not have the comment, and the comment counted as answered. The factory now marks such comments, reviews and approvals as done, and `wozka watch` says which pull request it was and where the work is now. Reading the pull requests of both repos was rejected: the record names a pull request by its number only, and the agent has no copy of the other repo. For a ticket that waits for a spec approval, the factory already does the same with comments on another pull request. Source: a finding of the code review. Likelihood: Rare (several repos, a start over in another one, and a comment on the old pull request). Undo: "revert D19" starts a run for it again, without its text.

**D20. Which failures end a pass over Jira.** The pass ended after three tickets in a row that could not be read, for any reason. Tickets are read from the oldest on, so three that GitHub or Jira always refuses kept all newer ones from being read. Now only a Jira that gives no answer counts. When GitHub gives no answer, its repo is not asked again in that pass, because each try can take a minute. When GitHub asks to wait, only that repo waits, and not the Jira site. Source: a finding of the code review, and the spec of `jira-events`, "Nothing in Jira is missed". Likelihood: Rare (a refusal that stays, or a limit of GitHub). Undo: "revert D20" counts every failure again.

**D21. One issue has one open piece of work.** `wozka spec start --ticket` accepted an issue that the factory worked on already, and the trigger label started a linked issue as a second ticket. Two runs then worked on one issue. The user was asked on 2026-12-22 and chose to refuse both while the other work is open (option A), so the specs of `required-tickets` and `jira-events` have a rule and a scenario for it. An error or a line of `wozka watch` names the work that is open. A label that was set before that work ended also starts nothing afterwards: otherwise any later change, such as the move of the issue to "Done", would start it. Adding the label again does start it. Only describing the effect in `docs/jira.md` was the other option. Source: a finding of the code review, and the user's answer. Likelihood: Rare (somebody names or labels an issue that is in use). Undo: "revert D21" allows both again and takes the text out of the two specs.

## Test results

On 22 December 2026, on the maintainer's Mac:

| Command | Result |
|---|---|
| `bun run typecheck` | no errors |
| `bun run test` | 3031 pass, 1 skipped, 0 fail, in 84 files |
| `bun run test:timings`, before the changes after the code review (D19 to D21) and their 9 tests | 3022 pass, 1 skipped, 0 fail; the slowest file took 3 min 48 s |
| The files of `test:e2e`, with the real Archon | all 86 tests pass, in 12 files, run in parts. In the last run, beside the unit tests, one test of `e2e/engine.test.ts` failed ("SIGKILL before another start"), and the file then passed three times without them. It is older than this change: with ten copies at once it fails 7 of 10 times with the change and 8 of 10 without it. Archon then records the run left behind as cancelled and not as failed. The cause was not found; `e2e/jira.test.ts` is 1 test with 23 checks |
| `test:sandbox`, with a release built from the change before those, and the real sbx | 50 pass, 3 skipped, 0 fail. Two of the 3 use a real model and run only when asked for; the third runs only with a certain setting of sbx |
| `test:jira` | not run against Jira: all 36 are reported as skipped, as no project was named (D1) |
