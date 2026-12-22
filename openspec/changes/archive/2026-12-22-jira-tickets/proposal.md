# Proposal

## Why

Section 1 of `requirements.md` says that a whole change can be done by interacting only with Jira or GitHub issues and GitHub pull requests. Today the factory listens to GitHub only. The state store, the branch names and the footers of pull requests already accept a key such as `PLAT-7`, but nothing reads such a ticket, answers on it or moves it.

This is piece 20 of `docs/factory/build-plan.md`: "**Jira.** A second source for the poller: tickets, comments, transitions, creating a ticket where a project requires one, and the Jira rule for who is authorized." It also takes what earlier pieces left to it:

- piece 10: the Jira rule for who can start work and who can inform (red team finding 5)
- piece 13: Jira's transitions, and the comment when none fits
- piece 14: rules on Jira issue types and components, and triage picking among several repos
- piece 16: closes in Jira
- piece 19: a project that requires tickets, and a Jira ticket for a developer's spec

## What Changes

- **A project can have a Jira tracker.** An entry of `projects` can name a Jira site and project key beside its `repo`, or beside a list `repos`. Its repos are still read on GitHub, for the pull requests and for issues labelled there. Code, pull requests, reviews and approvals stay on GitHub.
- **A Jira token per site.** The factory uses an API token with scopes, kept in the macOS keychain and sent only to Atlassian's API address. It never enters a sandbox. A site whose token is missing or refused is not read, and `wozka watch` says what to do.
- **The poller reads Jira.** It finds newly triggered tickets with a search, and reads the factory's open tickets directly. It records triggers, comments and closes as events, by the same rules as on GitHub:
  - Who set the label and the assignee comes from the issue's change history. For values set when the issue was created, it is the issue's creator.
  - People are compared by Jira account id only.
  - Moving an issue to a status of the category "Done" is its close.
  - The word `approved` in Jira approves nothing.
- **People have two names.** An entry of `people` can be a GitHub login, or a GitHub login with an email address or a Jira account id. `wozka watch` resolves both at its start. An email address counts only when Jira shows exactly that address on the account it found.
- **People who can edit the issue can answer triage's questions.** In the stage `questions`, a comment by someone who can edit the issue starts triage again. It vouches only for what that person wrote. Service desk customers and apps never count. The developer can name project roles instead, or switch this off.
- **The vouched record of a Jira ticket.** It holds the summary, the description, the comments, the labels, the issue type and the components, each as someone who can start work last vouched for it. Jira's history closes the gap GitHub has: when someone else changed the description between the trigger and the read, the record takes the text from before. Comments restricted to a role or group, and internal service desk comments, never reach an agent.
- **The factory comments in Jira.** Its questions, its choice and its notices go on the Jira issue, cleaned by the rules for outgoing text and written in Jira's own document format, with no mentions, no images and no previews. Each pull request the factory opens is added to the issue as a link.
- **Statuses move by transitions.** `started` and `review` take the first transition to a status of a configured name. The factory never moves a ticket backwards and never to a status of the category "Done". When no transition fits, it leaves the status and says so on the issue, once per moment.
- **Rules on issue types and components, and on the repo.** `triage.rules[].when` takes `label`, `jira_type` or `component`. A rule names a `workflow`, a `repo` or both.
- **Triage picks among several repos.** When no rule names the repo, the triage agent reads a copy of each repo of the list and answers with one of them. The factory takes only a repo of the list, records it with the route, and names it in its comment.
- **A project can require tickets.** With `tickets: { required: true, type: Task }`, work that has no Jira ticket gets one at its start: a developer's spec, and a pull request that `pr-fix` works on. The factory creates the issue once, links it, and moves its status. `wozka spec start … --ticket PLAT-7` links an existing one instead.
- **Smart Commits are broken.** With Atlassian's GitHub app, a commit message such as `PLAT-9 #done` changes a Jira issue. In every text the factory sends to GitHub, such a command loses its effect.

Decided before this proposal:

| What | Where |
|---|---|
| A ticket in Jira triggers the factory; label plus assignee by default | Requirements, sections 2 and 4 |
| Can start work: the developer and the listed people, one list for both systems, compared by id; who set the label and the assignee comes from Jira's change history | Requirements, section 10; red team finding 5 |
| Can inform: people with a chosen project role, by default the roles that can edit issues, without service desk customers and automation accounts | Requirements, section 10; red team finding 5 |
| Nothing is approved in Jira | Requirements, section 5 |
| The transition to a status of that name; none: leave the status and say so in a comment; never backwards, never "Done" | Requirements, section 3 |
| A project can require tickets; the factory creates one at the start of the work; an existing one can always be linked | Requirements, section 2 |
| A Jira project maps to a repo or a list of repos, and triage picks; components may be a hint | Requirements, section 3; configuration, section 3 |
| Rules on issue type, label and component | Configuration, section 7 |
| Credentials in the OS keychain | Configuration, section 3 |

The proposal was asked for with `-y`, so no questions were put to the maintainer. These are decisions of the proposal, and the apply run takes them as written:

| Decision | Why |
|---|---|
| Jira Cloud only, at `<name>.atlassian.net` | The documents name no other. Fixing the address keeps a mistake in the file from sending the token elsewhere |
| An API token with the scopes `read:jira-work`, `read:jira-user` and `write:jira-work`, sent to `api.atlassian.com` | Atlassian recommends tokens with scopes, and these three cover every call needed. No Jira token can be limited to one project; `docs/jira.md` says so |
| Whether someone can edit the issue is asked of Jira itself. This needs the "Administer Projects" right for the developer. Without it, only people who can start work can answer | Atlassian documents no way for an ordinary user to read another person's rights or a project's roles. Failing closed keeps red team finding 5 solved. `wozka watch` says it at its start |
| Named roles count only for people who are in the role directly, not through a group | Reading a group's members needs the scope `manage:jira-configuration`, far more than the factory should hold |
| An answer by someone who can inform counts only in the stage `questions`, and vouches only for what that person wrote | "Can inform" is to write the ticket and answer triage questions, not to start work. It follows the rule that a colleague's review vouches for itself only |
| Resolved ids are kept in memory and looked up at each start; a listed person who is not found stops the start | The same as piece 10 decided for GitHub. It answers item 6 of section 10 of `configuration.md` for Jira |
| A label or assignee without an entry in the history counts as set by the issue's creator, only when the whole history agrees with the current value | Creating an issue with label and assignee is the common way. In a public Jira, many labelled issues had no such entry. When the history does not add up, nobody counts as the adder |
| Issue type and components count as they stood at the last action of someone who can start work | That action vouches for the thread as it stands. A type someone else sets later would otherwise choose the workflow, for example one without a spec |
| "Closed" is a status of the category "Done", whoever moved it | Status names differ per project, and Jira's `resolution` is not always set. It matches GitHub, where anyone's close counts |
| Within a category, a ticket moves only from a status that `started` names to one that `review` names | Jira documents an order of categories, not of statuses within one. Any other move could go backwards |
| Statuses are reached with one transition, never through others in between | A path through other statuses can trigger other people's automation |
| A ticket stays the same when its issue moves to another Jira project. It is followed by the issue's id | The key changes on a move. The worktree and branch keep the old name |
| A repo belongs to one entry of `projects` | It keeps one list of people and one set of rules per repo, as today. Two Jira projects for one repo are not possible yet |
| With several repos, only the factory's and the developer's own workflows can be chosen, unless a rule named the repo first | A repo's own workflows are known only once the repo is |
| `tickets` needs a Jira tracker | The build plan puts creating tickets in this piece for Jira. Creating GitHub issues is not built |
| A pull request's text never chooses which issue is linked; without `--ticket` the factory creates one | The same as the escape test of piece 18: `Closes #13` in a pull request moves nothing on issue 13 |
| `pr-check` creates no ticket | It posts a verdict and changes nothing |

Not decided here, and not built:

| What | Where it is open |
|---|---|
| Answers from colleagues when the developer does not administer the Jira project | A list of such people in the machine configuration would solve it. It would be a new way to be authorized, so the maintainer decides |
| One developer with two machines | Requirements, section 13, item 10. The same holds for Jira |
| Stopping the factory from a ticket | Requirements, section 13, item 1. Moving the issue to "Done" ends the ticket, as a close does |
| A limit to one Jira project for the token | Jira offers none |
| Linking an existing issue on the pull request route | Section 2 says an existing ticket can always be linked. Built for the terminal route only |

Out of scope:

| What | Piece |
|---|---|
| Changing the configuration with a command, and finding people while typing it; the MCP server | 21 |
| A superproject as the target of a Jira project; one ticket across several repos | 22 |
| `WOZKA.md` | 23 |

### Requirements and findings covered

| Source | What this change implements | Tests | Not covered |
|---|---|---|---|
| Build plan, piece 20 | All of the above | All of the below | A real model |
| Requirements, sections 2 and 4 | Triggers in Jira; required tickets; linking one | `test/jira-poller.test.ts`, `test/required-tickets.test.ts`, `e2e/jira.test.ts` | GitHub issues created by the factory |
| Section 3, routing and status | Triage among several repos, rules, transitions | `test/triage-repos.test.ts`, `test/workflow-choice.test.ts`, `test/jira-status.test.ts` | Superprojects |
| Section 10, can start work (red team findings 4 and 5) | The change history, account ids, the two names of a person | Escapes in `test/jira-poller.test.ts` and `test/jira-people.test.ts`: a label by someone else, an assignment by someone else, an issue created with the label by someone else, a display name that looks like a listed email address; each with its control | A rule in Jira that an administrator runs under the developer's name |
| Section 10, can inform (red team finding 5) | Who can edit the issue, or named roles; no customers, no apps | Escapes in `test/jira-people.test.ts`: a service desk customer, an app, someone who can only comment, a role that cannot be read, someone else's text beside an answer; each with its control | People in a role through a group |
| Section 10, an action vouches for the thread (red team finding 3) | The record of a Jira ticket | Escapes in `test/jira-thread.test.ts`: a comment, an edit, a description, an issue type changed after the trigger, a restricted comment; each with its control | An edited comment's earlier text, when no record holds it |
| Section 5, nothing is approved in Jira | A comment `approved` in Jira is a comment | Escape in `test/jira-poller.test.ts`; control on the spec pull request | |
| Section 10, no tracker tokens in a sandbox | The token on the host only, sent to one address | Escapes in `test/jira-token.test.ts`: a site with another address, a redirect, a token repeated in an error; each with its control | |
| Section 10, outgoing text | Jira's document format from a fixed set of parts; Smart Commits | Escapes in `test/outgoing-jira.test.ts`: a mention, an image, a preview card, a Smart Commit; each with its control | What a rule in Jira does with a comment's text |
| Section 13, item 2 | One comment per failed run, on the Jira issue | `test/jira-host-steps.test.ts` | |

## Capabilities

### New Capabilities

- `jira-token`: the Jira token of a site: where it is kept, what it may do, where it is sent, and what happens without it.
- `jira-events`: what the poller reads from Jira and which events it records: triggers, comments, closes, who counts, and the factory's own comments.
- `required-tickets`: work without a ticket in a project that requires one: which work gets one, how it is created once, and linking an existing one.

### Modified Capabilities

- `github-events`: the poller reads Jira too.
- `machine-configuration`: a Jira tracker, several repos, people with two names, who can inform, required tickets, and rules on issue types, components and repos.
- `vouched-thread`: the record of a Jira ticket, and what an answer by someone who can inform vouches for.
- `ticket-triage`: triage of a Jira issue, among several repos, and after an answer by someone who can inform.
- `workflow-choice`: rules on issue types and components, and the choice of the repo.
- `ticket-status`: Jira's transitions, and the comment when none fits.
- `ticket-close`: a Jira issue that is done, and the repo of a ticket that starts over.
- `outgoing-text`: text for Jira, and Smart Commits.
- `host-steps`: comments on a Jira issue, the link to the pull request, and the key in commit messages.
- `event-watch`: the checks of a Jira site at the start, and what is printed for it.
- `state-store`: the issue and the repo of a Jira ticket, and where reading Jira stopped.
- `test-harness`: the stand-in for Jira, and the tests with the real one.

## Impact

- **Code.** New: `src/jira/` (client, token, document format, people) and `src/poller/jira/` (reading, rules, record). Changed: `src/config/machine.ts`, `src/poller/`, `src/state/`, `src/triage/`, `src/engine/`, `src/sandbox/ticket-sandbox.ts`, `src/dispatch/dispatch.ts`, `src/host-steps/`, `src/outgoing/`, `src/close/close.ts`, `src/work/`, `src/cli/spec.ts`, `src/cli/watch.ts`. Every place that takes a ticket's tracker for its code repo asks for the repo instead.
- **State store.** One store step: a Jira ticket's issue id and repo, a Jira actor on events, and the linked issue of a ticket that is no Jira issue.
- **Machine configuration.** New keys: `jira`, and per project `repos`, `tracker`, `inform` and `tickets`. Files of today stay valid and mean the same.
- **Jira.** Reads: search, issues, change histories, comments, transitions, users, rights, fields for creating. Writes: comments, transitions, links, issues.
- **GitHub.** No new kind of call.
- **Archon.** None. A triage among several repos runs in a folder that holds one copy per repo.
- **Sandboxes.** The triage sandbox can hold several copies. No new network access, and no Jira token.
- **Docs.** New: `docs/jira.md`. Changed: `docs/configuration.md`, `docs/poller.md`, `docs/triage.md`, `docs/state.md`, `docs/github.md`, `docs/review.md`, `docs/stories.md`, `docs/testing.md` and the README. The build plan and `requirements.md` get what was built.
