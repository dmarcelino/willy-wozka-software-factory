# Design

## Context

What exists, and what this change builds on:

| Part | State |
|---|---|
| `src/github/api.ts` | The only file that calls GitHub's API. REST only; `call` already takes `outside` for paths not below the repo, such as `/user`. Never repeats a call |
| `src/host-steps/host-steps.ts` | Four steps: commit, push, pull request, comment. Each runs inside `step(...)`, which waits for the ticket's agent, stops the sandbox and checks the `.git` file and `.archon/`. Where a step goes comes from the factory's records |
| `src/cli/host-step.ts` | `wozka host-step <step>`, internal, called by workflows from the ticket's worktree; finds the ticket with `findPlace` |
| `src/outgoing/text.ts` | Adds `Closes #12` (or `owner/name#12`) under every pull request of a GitHub issue. Built in piece 9 |
| `src/config/machine.ts` | `projects[]` with `repo` and `people`; unknown keys refused; `readLimits` and `readRunSettings` read the file again at each use |
| `test/stand-in-github.ts` | REST only, for one repo. No GraphQL, no Projects |
| `github/` suite | Runs against a repo the developer names for tests (`WOZKA_TEST_GITHUB`) |

What GitHub's documentation says, read on 18 December 2026. Each "not documented" or "unverified" point is a task with the real GitHub.

| Fact | Basis |
|---|---|
| Projects (the current kind, `ProjectV2`) are read and changed with GraphQL. `Issue.projectItems` lists the items of an issue across Projects; `ProjectV2Item.fieldValueByName(name)` gives a field's value; `ProjectV2.field(name)` gives a single-select field with its `options` in board order | GraphQL reference |
| `updateProjectV2ItemFieldValue(projectId, itemId, fieldId, value: { singleSelectOptionId })` sets one field of one item. Single-select, text, number, date and iteration fields only | GraphQL reference |
| REST has endpoints for a Project's items, per organization and per user, and their update. None lists the Projects that one issue is on | REST reference |
| A fine-grained token changes an organization's Projects with the organization permission "Projects: Read and write". It is granted for the organization, not per Project | Docs and third-party guides |
| Projects of a personal account with a fine-grained token | Not documented on the pages read; guides use classic tokens with the `project` scope. **(unverified)** |
| What `projectItems` answers when the token lacks the Projects right: an error, or the items left out | Not documented. **(unverified)** |
| A change by the API runs the Project's own automations, such as "Item closed" or "Status changed" workflows | Docs of Projects' built-in workflows |

## Goals / Non-Goals

**Goals:**

- One host step that moves a ticket's status at the two moments, safe to repeat and never backwards.
- No new right needed for anything that works today.
- The rules of order and matching tested on plain data; the calls tested against the stand-in and, once, against the real GitHub.

**Non-Goals:**

- Deciding when a workflow calls it (pieces 14 to 17).
- Jira, labels as statuses, pull requests as tickets.
- Remembering moves in the state store.

## Decisions

### 1. A host step, called by workflows

`wozka host-step status --to started|review`, beside `commit`, `push`, `pull-request` and `comment`. It runs inside the same `step(...)` as the others, so it waits for the ticket's agent and checks the worktree like them, and finds its ticket with `findPlace`. It takes no `--text`.

Alternatives: the engine moves the status when a run of a given workflow starts, and `openPullRequest` moves it to `review`. Rejected: the engine does not know which run "starts executing the spec" (for a story, the run after the spec approval; for a bugfix, the first), and the spec pull request is opened by the same `openPullRequest` as the code pull request. Workflows know both. The cost: a workflow can forget the step. Pieces 14 to 17 each get a test that their workflow calls it.

### 2. GraphQL, two operations, in `src/github/api.ts`

| Operation | For |
|---|---|
| `query TicketProjects($owner, $name, $number)` | The issue's `projectItems(first: 20)`: per item its id, the Project's id, title and URL, the Project's field `Status` as a single-select field with its id and options in order, and the item's current option. Items whose content is not this issue are not possible here, but the answer's `content.number` is still compared (decision 6) |
| `mutation MoveTicket($project, $item, $field, $option)` | `updateProjectV2ItemFieldValue` with `singleSelectOptionId` |

Both are `POST /graphql` through `call` with `outside: true`, the same token, the same refusal handling. GraphQL answers 200 with an `errors` list for many failures; `call` gets a check that turns `errors` into a `GitHubError` with the first message, and `refused` true when the type is `NOT_FOUND` or `FORBIDDEN`. More than 20 Projects on one issue: the step says so and moves the first 20.

Alternative: REST's Project item endpoints. Rejected: they need each Project's owner and number in the configuration, and reading all of a Project's items to find the issue. GitHub's poller decision 7 avoided GraphQL to keep one kind of call; here REST cannot answer "which Projects is this issue on" at all.

### 3. Matching and order, on plain data

`src/host-steps/status.ts` holds a pure function: given the field's options in order, the current option (or none), and the moment's names, it answers `move` with the option, `further` (current at or after the target), `none-fits` (no name matches an option) or `no-field`. Names are compared trimmed and case-insensitively; the first name in the list that matches wins; the order is the field's. This is where every scenario of "Never backwards" is tested.

Alternative: record in the state store the moments already applied, and never apply one twice. Rejected: it does not see what a person did on the board, and lost records would move a ticket back.

### 4. Configuration

`projects[].status` with `started` and `review`, each a string or a list of strings, a missing one meaning the default and an empty list meaning off. Read at each move with a `readStatusNames(path, repo)` beside `readLimits`; without a file, the defaults. The project is found by the ticket's repo, the repo of its worktree, as `findPlace` gives it.

### 5. What it says

The step prints, as JSON, `{ moment, ticket, projects: [{ title, url, result, from?, to?, looked }] }` with `result` one of `moved`, `further`, `none-fits`, `no-field`, and at top level `nothing` with a reason when there is nothing to do (`off`, `no-project`, `not-an-issue`). It never posts a comment. It exits 0 unless a call failed. The text of a Project's title is shown through `visible`, since others write it.

### 6. Only the ticket's issue

The issue number and repo come from the ticket record, never from the worktree. The answer of the query is checked: each item's `content` must be an `Issue` with the ticket's number in the ticket's repo, or the item is skipped and named. No input of the step can name a Project, field or option. Escape tests (task 4.3) plant an item of another issue in the stand-in's answer, a `.wozka/status.yaml` in the worktree, and `--to` values other than the two; each has a control that shows the planted thing would otherwise have been used (the stand-in's planted item is changed when the content check is removed; the planted file is read when the step is pointed at it as configuration).

### 7. Token

`checkToken` before the query, as before every step that writes, so a classic token is refused before it is sent. The Projects right is not checked up front: GitHub has no call that says whether a token has it. What the query returns without it decides what the step says (task 2.1). `docs/github.md` gets the right as optional, with its reach.

### 8. The stand-in

`test/stand-in-github.ts` answers `POST /graphql` by operation name only: `TicketProjects` and `MoveTicket`, with Projects, fields, options and items a test sets up. Any other operation is an error that names it, as for REST calls. `test/github-contract.ts` gets the same two calls, so `github/contract.test.ts` tries them on the real GitHub with a Project the developer made for tests.

## Risks / Trade-offs

- [The Projects right reaches every Project of the organization] → Optional, documented with its reach; nothing else needs it. Accepted when the developer adds it.
- [Fine-grained tokens may not reach Projects of a personal account] → Task 2.1 tries it. If they do not, the docs say so and labels become the question for the maintainer.
- [Without the right, GitHub may leave items out silently, so "on no Project" and "cannot see the Project" look the same] → The result says "no Project the token can see", and the docs name the right. Task 2.1 finds what GitHub answers.
- [A Project's own automation reacts to the move, such as closing or archiving] → It is the board owner's set-up. The docs mention it.
- [The order of options is a board's column order, which a team may not keep from start to end] → The rule moves forward only by that order; a misordered board leaves the ticket where it is, which is the safe side.
- [A workflow forgets to call the step] → Each workflow piece tests that it calls it.
- [GraphQL's rate limit is in points, not calls] → Two small operations per move, a few moves per ticket.

## Migration Plan

No state store step. `config.yaml` without `status` keeps its meaning, with the defaults. Existing tokens keep working; the step moves nothing until the developer adds the Projects right. Rollback: an older version refuses a `config.yaml` that has `status` (unknown key), and says so.

## Open Questions

- What GitHub answers to `projectItems` for a token without the Projects right (task 2.1). It changes the wording of the result, not the behavior.

## Decisions during implementation

- **Operation names.** The two GraphQL operations are named `IssueProjects` and `MoveItem` (design decision 2 said `TicketProjects` and `MoveTicket`), because they act on GitHub's issue and Project item, not on the factory's ticket. The stand-in answers them by these names.
- **Archived items.** The query asks for `projectItems(includeArchived: false)`: an item a team archived is no longer on its board, and moving it would bring nothing back into view. GitHub's default includes archived items.
- **Errors per item.** An error whose path is under `repository.issue.projectItems.nodes.<n>` leaves that item out and counts it as unseen; any other error fails the call. This is how a Project the token may not see is expected to show **(unverified, task 2.1)**. A `RATE_LIMITED` error in a 200 answer is read as a wait, as for REST.
- **A result `already`.** Besides `moved`, `further`, `none-fits` and `no-field` (design decision 5), an item that has the target option already gives `already`, not `further`, so that the repeated step says what happened. Neither sends a change. An item whose answer names another issue gives `other-issue` (design decision 6).
- **Which project's statuses.** The names are those of the project whose `repo` is the ticket's tracker, the repo of the issue (design decision 4 said the repo of its worktree). For a GitHub issue the poller only makes tickets of watched repos, so this is the project the developer configured for it; the worktree's repo is the same unless a later piece opens a worktree in another repo.
- **Status names in the file.** Besides an empty name, one over 100 characters and one with a line break, any control character is refused, since a name ends up in messages.
- **The waiting test.** That the step waits for the ticket's agent like the others is tested in `test/ticket-status.test.ts`, not in `test/host-steps.test.ts`, to keep the step's tests together.
- **Escape tests and their controls.** "An item of another issue" and "no other moment" were each run once with their protection removed, and failed. The control of "a mapping in the repo" is the same mapping in `config.yaml`, which does move the ticket.
- **After the code review of 18 December 2026.** Two findings, both fixed:
  - A pull request handed to the factory is a ticket with the same kind of key as an issue. The step failed on it, because GitHub has no issue of that number. The step now reads the kind of the ticket's thread that the poller recorded, and sends nothing for a `pull-request`. When GitHub still answers `NOT_FOUND` for the issue, it says `not-an-issue` too.
  - A token without the Projects right may get one refusal for the whole list, at `repository.issue.projectItems`, and not one per item. That refusal (`FORBIDDEN` or `INSUFFICIENT_SCOPES`) is now an answer: nothing moves, the step succeeds, and its result carries GitHub's message as `refused`. A refusal elsewhere names the right "Projects: read". Which of the two forms GitHub gives is still for task 2.1; the stand-in can give both (`hidden` per Project, `refuseProjects` for the list).
