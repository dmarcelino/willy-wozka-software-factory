# Jira

The factory can take its tickets from Jira Cloud. The code, the pull requests, the reviews and the approval of a spec stay on GitHub. One project of the [machine configuration](configuration.md#keys-for-jira) names a Jira project as its `tracker`, and one or more repos for its tickets.

Everything the factory writes in Jira appears under your account, because the token is yours. Agents cannot reach Jira or the token.

**Experimental:** not tried yet with a real Jira site and a token.

**What was tried.** The client was written from Atlassian's documentation and from what a public Jira site shows without a sign-in. Nothing was tried yet with a token and a real project. `bun run test:jira` does that ([testing.md](testing.md#the-jira-suite)). Until it has run, take what this page says about Jira's own behaviour for what is documented, not for what was seen.

## The token

One token per site, for all its projects.

1. Open the security settings of your Atlassian account, "API tokens", and choose "Create API token with scopes". A token without scopes does not work: the factory calls the address for tokens with scopes only.
2. Choose Jira, and give it these scopes, and nothing more:
   - `read:jira-work`: read issues, comments, histories and projects
   - `read:jira-user`: find the accounts of the people in your configuration
   - `write:jira-work`: comment, change a status, link a pull request, and create an issue
3. Choose a date on which it expires, at most a year ahead. The factory does not see that date. Once it has passed, Jira refuses each call, and the error says how to replace the token.
4. Store it. The command asks for the token, so it does not end up in the history of your shell:

```bash
wozka credential set jira-token acme.atlassian.net
```

The same command puts another token in the place of one. The token is then in the keychain on macOS, and in the keyring or a private file on Linux: [credentials.md](credentials.md). To remove it here, and then in your Atlassian account too:

```bash
wozka credential remove jira-token acme.atlassian.net
```

**Its reach.** The token reaches every project that your account reaches on that site. Jira offers no smaller one.

**Where it goes.** The token is read from [where it is stored](credentials.md) for each call. It goes to `https://api.atlassian.com` only, not even to the site itself, and never along a redirect (`test/jira-token.test.ts`). It is in no message or record of the factory, in no file but a private one on Linux, not in Archon's environment and not in a sandbox. A program that runs as you, outside a sandbox, can read it there. The factory cannot prevent that.

## An example

```yaml
jira:
  acme.atlassian.net:
    email: ana@acme.example
projects:
  - repos:
      - github.com/acme/api
      - github.com/acme/app
    tracker:
      jira: acme.atlassian.net
      project: SHOP
    people:
      - github: rui-acme
        email: rui@acme.example
    inform:
      - Analysts
    tickets:
      required: true
      type: Task
      components: [Platform]
    triage:
      rules:
        - when: { component: Checkout }
          repo: github.com/acme/api
        - when: { jira_type: Bug }
          workflow: bugfix
```

Every key: [configuration.md](configuration.md#keys-for-jira). A project with a `tracker` still has its repos' own issues and pull requests read on GitHub.

## Who can do what

People are compared by their account id, never by a name (`test/jira-poller-rules.test.ts`).

| Who | Can |
|---|---|
| You, the owner of the token | Trigger, comment so that the factory acts, answer triage's questions |
| A person under `people` with an `email` or a `jira` account id | The same |
| Whoever can edit the issue, or with `inform` the direct members of those roles | Answer triage's questions, and nothing else |
| Everyone else, each app, and each customer of a service desk | Nothing. What they write is held back until someone who can start work acts after it |

- **`email`** counts only when Jira shows that same address for exactly one active account. An account that hides its address is not found: name its `jira` account id then. It is the last part of the address of the person's profile in Jira.
- **Who can edit an issue** is something Jira tells only to an account with the right "Administer Projects". Without that right, only people who can start work can answer triage, and `wozka watch` says so when it starts.
- **`inform: []`** lets nobody answer but those who can start work. Think of it for an open team-managed project, where everyone on the site can edit issues. An answer shapes what is built, though it approves nothing.
- **Groups in a role do not count**, only people who are in it directly. `wozka watch` says when a role holds one.
- **A spec is never approved in Jira.** The label `approved`, and a comment with only that word, are nothing there. The approval stays on the spec pull request on GitHub.

What `wozka watch` reads, how it decides, and its limits: [poller.md](poller.md). How a ticket gets its workflow and its repo: [triage.md](triage.md).

## What the factory writes on an issue

| What | When |
|---|---|
| A comment | Where a ticket on GitHub gets one on its issue: triage's choice or questions, a run that failed, text that is held back, a pause, a pull request closed without a merge |
| A link to the pull request | When the code or the spec pull request opens |
| A status | At `started` and at `review` |

**Comments** are built from a fixed set of parts, so nothing an agent writes mentions somebody, shows a picture or draws a preview of a page. A link shows its address. The rules for every text hold here too: secrets are refused, and a comment with only `approved` is not posted (`test/outgoing-jira.test.ts`). The factory knows its own comments by their id, and until it has that by their text (`test/jira-host-steps.test.ts`).

**The link.** One link for each pull request, also when the step is repeated. When Jira gives no link, for example because links are switched off on the site, the step still succeeds: the pull request is open. Its answer then has `notLinked` with the reason.

**Commits and pull requests name the ticket.** The factory puts `Ticket: PLAT-7` on the last line of each commit message and below each description. An agent cannot change that. What an agent writes cannot give Jira a command either (a Smart Commit): [github.md](github.md#what-happens-to-a-text).

### Statuses

The step `status` looks for a transition to one of the [configured names](configuration.md#ticket-statuses), in their order: by default "In Progress" at `started`, and "In Review", "Review" or "Code Review" at `review`. The name is that of the status, not of the transition. The tests are in `test/jira-status.test.ts`.

- **Never backwards.** Only the categories of Jira have an order: "To do", "In progress", "Done". An issue moves to a later category; within one only at `review`, from the status that `started` gave it. An issue that someone moved further stays where it is.
- **Never to done.** A status that counts as done is not taken, also when you named it ("escape: a name that means done is not taken"). A merge moves nothing either: moving the issue to done is yours, or that of a rule in Jira.
- **No transition fits**, or the only one asks for a field without a default: the issue gets one comment per moment that says what the factory looked for, and the work goes on.
- **When a call fails**, the step fails, and can be repeated.

## The end of a ticket

- **Merged on GitHub:** the ticket ends, and its worktree, sandbox and branches go. The Jira issue keeps its status.
- **Moved to a status that counts as done:** the same as closing an issue on GitHub. Open pull requests of the ticket are closed with a comment, and the ticket ends.
- **The pull request closed without a merge:** the issue gets one comment, and your next comment there is triaged again. With several repos, the repo is chosen again too.

More: [review.md](review.md). The tests are in `test/jira-close.test.ts`.

## Required tickets

With `tickets.required: true`, work that did not start from a ticket gets an issue in Jira before its first run that can change code:

| Work | Gets an issue |
|---|---|
| A developer's spec, from a pull request or from the terminal | Yes |
| A pull request handed to the factory, for `pr-fix` or `review-fix` | Yes |
| `pr-check`, which gives a verdict only | No |
| An issue on GitHub or in Jira | No, it is a ticket already |

- **What it holds:** the type, components and fields of the configuration, the title of the pull request or the name of the spec, and a description that says the factory made it, with a link to the pull request. It has no trigger label.
- **It is made once.** The factory records that it is about to create it. After a kill or a lost answer it first looks for that issue in Jira, and creates another only after 15 minutes without finding it.
- **Without it the work does not start.** `wozka watch` says why once, and names the field that Jira asks for and the key where it goes. The event waits, and starts the work once you corrected it. `wozka watch` checks the fields when it starts, too.
- **What it is for:** its commits and pull request name it, it gets the link, and its status moves. A comment on it starts nothing, and closing it ends nothing: that work is followed on GitHub.
- **A key in a title or a text links nothing** ("escape: a developer's spec whose title names PLAT-9").

To use an issue that is there already, name it when you start a spec in the terminal: `wozka spec start github.com/acme/webshop export-orders --ticket PLAT-7` ([stories.md](stories.md#from-the-terminal)). That works also without `tickets.required`. For a spec pull request there is no such way.

**One piece of work per issue.** An issue that the factory works on already, as a ticket or linked to another spec, is refused with the name of that work until it has ended. The other way round, the trigger label on a linked issue starts nothing while that work is open, and `wozka watch` says so once. It does not start by itself when the work ends: add the label again then (`test/jira-poller.test.ts`, "an issue that is linked to other work").

The tests are in `test/required-tickets.test.ts` and `test/spec-cli.test.ts`.

## Known limits

- **A Jira administrator can act under your name.** A rule of Jira's automation can run as you, and the history then shows you. It needs an administrator's rights, and it cannot approve a spec.
- **Labels set when an issue is created leave no entry in its history.** The factory then takes the creator for the one who set them, only when the whole history agrees with that.
- **An issue of a service desk:** the factory's comments there are visible to the customer. Jira's interface gives no way to write an internal one. Internal comments and restricted ones are not read at all.
- **A rule in Jira can act on the text of a comment**, also of one that the factory posts. The factory does not prevent that.
- **Jira's search is behind** by seconds to minutes, so a trigger can take that much longer than on GitHub.
- **Pictures and files** on an issue are not read. The agent sees their names.
- Only Jira Cloud, only sites of the form `<name>.atlassian.net`. No Jira Data Center.
