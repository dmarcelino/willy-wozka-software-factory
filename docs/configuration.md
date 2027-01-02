# Machine configuration

Your own settings for the factory on this machine are in `config.yaml` in the factory's folder (`~/.wozka` by default). You write it, in an editor or with [`wozka config`](#changing-it-with-wozka-config). `wozka watch` and the runs only read it, and nothing in a repo can change it or add to it. The code that reads it is in `src/config/machine.ts`.

For now it holds what `wozka watch` needs: which repos to watch, the labels, and who besides you can start work; the limits of the circuit breaker; the budget; whether workflows can use Codex; what runs get; and how triage chooses a workflow. Later versions add keys. A key the factory does not know is refused, so a misspelt key never goes unnoticed.

## Example

The smallest file that works:

```yaml
projects:
  - repo: github.com/acme/webshop
    people: [rui-acme]   # optional: who else can start work there, by GitHub login
```

With every key for projects on GitHub:

```yaml
projects:
  - repo: github.com/acme/webshop
    people: [rui-acme, ana-acme]
    status:               # the Status of the ticket's issue on its GitHub Projects
      started: In Progress
      review: [In Review, Review, Code Review]
    triage:               # how a ticket's workflow is chosen: docs/triage.md
      rules:
        - when: { label: bug }
          workflow: bugfix
      default: story
  - repo: github.com/acme/api
trigger:
  label: wozka            # the label that hands a ticket or pull request to the factory
  mode: label+assignee    # or: label
labels:
  approved: approved      # the label that approves a spec
interval: 30              # seconds between two passes, from 10 to 86400
limits:                   # per ticket, before the factory pauses it
  runs: { hour: 5, day: 20 }
  comments: { hour: 10, day: 40 }
parallel: 5               # runs at a time on this machine, for all tickets together
budget:                   # what the factory leaves of your Claude plan
  five_hour: 80           # percent of the five-hour limit from which no new run starts
  weekly: 80              # the same for the weekly limit
  runs: 100               # runs in 24 hours on this machine, for all tickets together
# codex: chatgpt          # or: api-key. Without the #, steps for Codex can run, and code goes to OpenAI
author:                   # whose name the factory's commits get; without it, nothing is committed
  name: Ana Lima
  email: ana@acme.example
```

The keys for tickets in Jira are [below](#keys-for-jira), and [jira.md](jira.md) has an example with them.

## Keys

| Key | Default | Means |
|---|---|---|
| `projects` | | A list of at least one project. Each has a `repo` and optionally `people`, `status` and `triage`, and [the keys for Jira](#keys-for-jira) |
| `projects[].repo` | | The repo on GitHub, such as `github.com/acme/webshop`. Each repo needs [a token](github.md#the-token). A project with a Jira `tracker` can have a list `repos` instead |
| `projects[].submodules` | none | Repos that this `repo` has as submodules and that its tickets work on too: see [superprojects](superprojects.md). Only beside `repo`, not `repos`. A repo in this list cannot be in another project |
| `projects[].people` | none | GitHub logins of the people who can start work on this project besides you: trigger a ticket, comment so that the factory acts, approve. Only on this project. With a Jira `tracker`, [a map](#people-in-jira) can say who the person is in Jira |
| `projects[].status.started` | `In Progress` | The status a ticket gets when the factory starts executing its spec. A name, or a list of names of which the first that the Project has wins. An empty list switches this moment off. See [ticket statuses](#ticket-statuses) |
| `projects[].status.review` | `In Review`, `Review`, `Code Review` | The same for when the factory has opened the code pull request |
| `projects[].triage.rules` | none | A list of rules, each `when: { label: <label> }` and `workflow: <name>`. The first whose label the ticket carries, added by someone who can start work, chooses the workflow. With a Jira `tracker` there are [more kinds of rules](#rules-for-jira-tickets). See [triage](#triage) |
| `projects[].triage.default` | `story` | The workflow a ticket gets when no label, rule or triage chose one |
| `projects[].ci_secrets` | none: no run starts | `accepted`: runs start, and pushes are sent, in the repos of this project also when their CI gives secrets to code that nobody read. No other value is allowed. See [secrets in CI](#secrets-in-ci) |
| `projects[].ci_rights` | none: no run starts | `accepted`: the same for a job whose token can write, or whose rights nobody stated |
| `projects[].ci_runners` | none: no run starts | `accepted`: the same for a job on a runner that is not GitHub's, or that may not be |
| `jira` | none | The account at each Jira site. See [keys for Jira](#keys-for-jira) |
| `trigger.label` | `wozka` | The trigger label. Without a space when a project has a Jira `tracker`, since a label in Jira cannot hold one |
| `trigger.mode` | `label+assignee` | `label+assignee`: the ticket carries the label and is assigned to you, and both were set by someone who can start work. `label`: the label alone, set by such a person |
| `labels.approved` | `approved` | The approval label. It has to differ from the trigger label |
| `interval` | `30` | Seconds between two passes, from 10 to 86400 (a day). GitHub can ask for more |
| `limits.runs.hour`, `limits.runs.day` | `5`, `20` | How many runs the factory starts on one ticket within any hour, and within any 24 hours, before it pauses the ticket |
| `limits.comments.hour`, `limits.comments.day` | `10`, `40` | The same for the comments it posts on one ticket. The notice of a pause does not count |
| `parallel` | `5` | How many runs may be active at a time on this machine, for all tickets together. A ticket that waits, for example for a review, does not count |
| `budget.five_hour`, `budget.weekly` | `80`, `80` | From how much use of your Claude plan's five-hour and weekly limit no new run starts, as a percentage from 1 to 100. Your own use counts too. See [the budget](#the-budget) |
| `budget.runs` | `100` | How many runs the factory starts on this machine within any 24 hours, for all tickets together |
| `codex` | none: off | Whether workflows can have steps for Codex, and which sign-in to OpenAI they use: `chatgpt` or `api-key`. See [Codex](#codex) |
| `author.name`, `author.email` | none | Whose name the commits of the factory's runs get, as author and as committer. Without it, runs start, and every step that commits fails and names this key |
| `apps.<owner>.id` | none | The App ID of [your GitHub App](github-app.md) that posts the factory's comments in the repos of this owner, a user or an organization. Its private key is [with your credentials](credentials.md), never in this file: `wozka app-key`. Without an entry the comments appear under your account |
| `apps.<owner>.spec_pull_requests` | `false` | `true`: the app also opens the spec pull requests of stories, so that you can approve them in a review |

The factory reads `apps` again for each step that posts and before each run. `wozka watch` looks up the accounts of the apps at its start, and before each pass that of an app you added or that it could not look up.

**You** are the owner of the repos' tokens. All tokens have to belong to the same GitHub account.

**People are named by their GitHub login.** An email address in the place of a login is refused, because GitHub does not show another user's email unless they made it public. When `wozka watch` starts, it looks each login up and keeps its numeric id. From then on only ids are compared, so a person who renames their account still counts until the next start. A login that GitHub does not know stops the start.

## Keys for Jira

A project whose tickets are in Jira names its Jira project as `tracker`. Its repos' own issues and pull requests on GitHub are still read. A file without these keys means what it meant before, and nothing is read from Jira. How to add the token, and an example: [jira.md](jira.md).

| Key | Default | Means |
|---|---|---|
| `jira.<site>.email` | | The email address of the account whose token the factory uses at that site, such as `acme.atlassian.net`. The token itself is [with your credentials](credentials.md), never in this file |
| `projects[].tracker.jira` | | The site of the project's tickets. It has to have an entry under `jira` |
| `projects[].tracker.project` | | The key of the Jira project, such as `PLAT`. A Jira project belongs to one entry only |
| `projects[].repos` | | In the place of `repo`: a list of the repos the tickets can be for. Each ticket gets one of them, by a rule or by triage. Only with a `tracker`, because an issue on GitHub belongs to its own repo |
| `projects[].inform` | who can edit the issue | A list of names of Jira project roles. Their direct members can answer triage's questions, besides those who can start work. An empty list: only those who can start work |
| `projects[].tickets.required` | | `true` or `false`: whether work that has no ticket gets an issue in Jira first. It has to be there when `tickets` is |
| `projects[].tickets.type` | | The name of the issue type to create, such as `Task`. Needed when `required` is `true` |
| `projects[].tickets.components` | none | A list of names of components for the created issue |
| `projects[].tickets.fields` | none | Other fields the project requires: a map of Jira's field ids, such as `priority` or `customfield_10011`, to values as Jira takes them. The project, type, summary, description, labels and assignee are refused here: the factory sets them or leaves them empty |

Only Jira Cloud sites of the form `<name>.atlassian.net` are accepted, without `https://` and without a path. Case makes no difference in the name of a site.

### People in Jira

With a login alone, a person can start work on GitHub only. To let them start work in Jira too, write a map in the place of the login, with one of the two ways to name their account:

| Form | Means |
|---|---|
| `rui-acme` | On GitHub only |
| `{ github: rui-acme, email: rui@acme.example }` | In Jira, the account with this address, when Jira shows the address to your account |
| `{ github: rui-acme, jira: <account id> }` | In Jira, the account with this id |

`email` and `jira` are refused in a project without a `tracker`.

### Rules for Jira tickets

In a project with a `tracker`, `when` of a rule holds exactly one of these, and names are compared without regard to case:

| `when` | Applies when |
|---|---|
| `label` | The ticket carries the label, added by someone who can start work |
| `jira_type` | The issue has this type |
| `component` | The issue has this component |

`jira_type` and `component` are read as they were when someone who can start work last acted on the ticket, and never apply to an issue on GitHub. A rule names a `workflow`, a `repo` of the project, or both. The workflow comes from the first rule that applies and names one, and the repo from the first that applies and names one, so the two can come from different rules.

## The limits

The limits are the circuit breaker: a hard stop for a ticket on which the factory runs or comments in a loop, for example when it takes one of its own comments for yours. When a run or a comment would go over a limit, it does not happen and the ticket is paused. Nothing more happens on it until you run `wozka resume <ticket>`; see [poller.md](poller.md#the-circuit-breaker).

They hold for every ticket on this machine. Raise them for long review rounds; there is no value that switches the breaker off. Each limit is a whole number from 1, and an hour cannot allow more than its day: `limits: { comments: { hour: 50 } }` alone is refused, because the day's default is 40.

The factory reads the limits again each time it counts a run or a comment, so a change counts from the next one, without a restart. Without a `config.yaml` the defaults hold. While the file has a mistake, no comment is posted and no run starts, and the error is the one `wozka watch` gives.

## The budget

The factory works on your own Claude plan. `budget` leaves a part of it to you: once the plan's five-hour or weekly limit is used up to your share, no new run starts until that limit resets. Your own use of the plan counts too. `runs` holds new runs by their number, whatever they use. What is held is not lost: its event waits.

```bash
wozka config set budget.weekly 50
wozka config remove budget.weekly
```

- **It holds new runs only.** Work that is already running can go past the share, up to the limit itself. The factory also knows the use only from when it last read it. For more room, choose a lower share.
- **The defaults come from ten real tickets, measured on 26 December 2026: 80%, 80% and 100 runs.** What their runs used, and why yours will differ: [usage.md](usage.md#what-it-does).
- **There is no value that switches a share off.** At `100`, runs start until the limit is used up.

The two shares are whole numbers from 1 to 100, so `80` and not `0.8`. `runs` is a whole number from 1. A key you leave out has its default, also when the file has no `budget` at all.

The factory reads the budget again at each start of a run and each agent step, so a change counts from the next one, without a restart. More: [usage.md](usage.md).

## Codex

Every agent of the factory is Claude Code, unless a workflow gives a step to Codex. Such a step sends code of the repo to OpenAI, so it is off until you name the sign-in that it uses:

| `codex` | Steps for Codex use | You store it in sbx with |
|---|---|---|
| `chatgpt` | Your ChatGPT plan | `sbx secret set openai --oauth` |
| `api-key` | Your OpenAI API key, which costs money for each use | `sbx secret set openai` |

```bash
wozka config set codex chatgpt
wozka config remove codex
```

- **There is no default.** Without the key, Codex is off, and nothing is sent to OpenAI.
- **The factory never changes from one sign-in to the other by itself.** You name the one it uses.
- **The key or token itself is never in this file.** A value other than the two is refused, and the message does not show it.
- **A change waits for your `yes`**, also from the plan to the key (`test/mcp-tools.test.ts`, "a session switches Codex on" and "from the plan to the key"; `test/config-change.test.ts`, "Codex: switched on").

The factory reads `codex` again at each start of a run and each step of Codex, so a change counts from the next one, without a restart. How to sign in, what goes to OpenAI and what it costs: [codex.md](codex.md).

## Your own instructions

What you want to tell the factory's agents in all your repos goes into `~/.wozka/WOZKA.md`, beside `config.yaml`. It is text for agents and no setting: [wozka-md.md](wozka-md.md) (`test/wozka-md.test.ts`, "a developer's personal file counts least").

## Runs: parallel and author

`parallel` keeps the factory from using more of your machine at a time than you want: a run that would be one too many does not start, and its event waits for the next try. See [engine.md](engine.md).

`author` decides whose name and email address the factory's commits carry. There is no default: who the author of the factory's commits should be is still open, so the factory commits nothing until you name one. It can be you, or a name that tells the factory's commits from yours. Commits are not signed.

The factory reads both again at the start of each run, so a change counts from the next run, without a restart.

## Ticket statuses

The factory moves the Status of a ticket's issue on the GitHub Projects it is on, at two moments: `started`, when it starts executing the spec, and `review`, when it has opened the code pull request. There is no moment for "Done", and it never moves a ticket back. How and with which right of the token: [github.md](github.md#ticket-statuses).

Per project you name the statuses to look for, as the columns of your board are called. Names are compared without regard to case or white space at their ends. A Project that has none of them is left as it is. `status: { started: [] }` switches the move to `started` off for that project.

The factory reads them again at each move, so a change counts from the next one, without a restart. Without a `config.yaml`, and for a repo or Jira project that is not in the file, the defaults hold.

## Triage

When a ticket is triggered, triage decides whether it holds enough to start, and which workflow fits: a label `<trigger label>:<workflow>`, such as `wozka:bugfix`, forces one; otherwise the first of the project's `rules` that names a workflow and applies; otherwise the triage agent picks; otherwise `default`. Labels count only when someone who can start work added them. A rule or default can name only a workflow tagged `ticket`. The whole choice: [triage.md](triage.md).

The factory reads `triage` again at each triage, so a change counts from the next one, without a restart. Without a `config.yaml`, and for a repo or Jira project that is not in the file, there are no rules and the default is `story`. A name under `triage` that is no workflow which can be chosen makes the triage fail, and the ticket and `wozka watch` name it.

## Secrets in CI

Each push of the factory runs the CI of your repo, before anybody has read the code. `wozka watch` starts no run in a repo whose CI would give secrets, a token that can write or a runner of your own to that code, and names the jobs: [github.md](github.md#secrets-in-ci) has the reason and a gate to add to them, which is the better way out. For the rights alone one line in the workflow is enough.

To let runs start all the same, for all repos of one project, accept the kind that the message names:

```bash
wozka config set ci_secrets accepted --project github.com/acme/webshop
wozka config set ci_rights accepted --project github.com/acme/webshop
wozka config set ci_runners accepted --project github.com/acme/webshop
```

**What you accept** is that a line an agent wrote, or that a text on the internet talked it into, can use what these jobs get:

- **`ci_secrets`**: read each secret of the jobs and send it away. That is a small risk for a token that can only read test data, and a large one for a key that deploys.
- **`ci_rights`**: use the token of the job for what it can write, such as a push to another branch, a package or a release. A job that states no rights may have all of them or only the right to read; the factory cannot see which.
- **`ci_runners`**: run on your machine, reach what it can reach, and leave something there for the next job. It also covers a label that the factory does not know, such as the one of a larger runner of GitHub's.

One key does not cover another kind. A workflow that cannot be read or judged can hold a job of each kind, so only all three together pass it, and the same goes for a repo for which GitHub gives no answer. An acceptance also covers the pull requests that you hand to the factory, whoever wrote them. `wozka watch` names the jobs again at each start. A key counts from the next pass and the next push, also when it is removed again, and it covers jobs that somebody adds later.

## Changing it with `wozka config`

`wozka config show` lists every setting with its value and says which are defaults, also as JSON with `--json`. When the file has a mistake, it gives the message that `wozka watch` gives.

Three actions change one setting, named by its key as in the tables above:

```bash
wozka config set interval 60
wozka config set limits.runs.hour 8
wozka config set status.review "[Code Review, QA]" --project github.com/acme/webshop
wozka config add people ana-acme --project github.com/acme/webshop
wozka config add people "{ github: rui-acme, email: rui@acme.example }" --project PLAT
wozka config add triage.rules "{ when: { label: bug }, workflow: bugfix }"
wozka config add projects "{ repo: github.com/acme/api }"
wozka config set jira.acme.atlassian.net ana@acme.example
wozka config remove people ana-acme
wozka config remove triage.rules 1
wozka config remove interval
```

- **The project** is one of its repos or the key of its Jira project. With only one project, `--project` can be left out. The keys of a project are written without `projects[]`.
- **A list or a map** is written in YAML. `author`, `tracker` and `tickets` can also be set as a whole, because their parts are needed together. Anchors and aliases are refused.
- **`remove`** takes one value of a list: a person by login, a rule by its position from 1, a project by its name. Without a value it removes the setting, and its default holds again.
- **The first project** can be added when there is no file yet.

Before anything is written, the command checks the whole file as `wozka watch` does, and shows the difference. It looks up each person that the change adds: on GitHub, and in Jira when the entry names an account there. A person who is not found is not added. Of each repo that the change adds, it says [what its CI gives to code that nobody read](#secrets-in-ci), which keeps nothing from being changed.

**Only `interval` and `status` are changed at once.** Every other setting protects the factory, such as who can start work and how much it may do. For those the command asks, and only the answer `yes` in a terminal changes the file. A key that a later version adds needs the answer too, until somebody decides otherwise. The question is a hurdle for programs and no proof of a person: a program that runs with your rights can edit the file itself.

The rest of the file stays as you wrote it. Only the part that changes is written anew, so a comment inside that part is lost; the difference shows it. When only a rewrite of the whole file works, the difference shows that as well. A file that is a link is not changed by the command: edit it by hand. A file with [a key twice](#a-key-that-is-there-twice) is neither shown nor changed.

The file is replaced as a whole, so it is never half written. When it changed between the difference and your answer, nothing is written. The content from before is in `config.yaml.previous`.

The command says from when a change counts. `parallel`, `budget`, `codex`, `author`, `limits`, `status`, `triage`, `tickets`, `ci_secrets`, `ci_rights` and `ci_runners` count from their next use. For the others, start `wozka watch` again.

**The log.** Each change is a line in `config-changes.jsonl` in the factory's folder: when, through which way, the change itself, and the fingerprints of the file before and after. A change made in an editor or by another program is noted at the next `wozka config` or start of `wozka watch`, as made outside the factory's commands. The log holds what you set, so also email addresses. It is a record and no protection: who can change the file can change the log.

## What is refused

Nothing is watched while the file has a mistake. The message names the key and the project. Refused are: a key the factory does not know, a value of the wrong kind, a repo named twice or in two projects, also as a submodule, a list of `submodules` beside `repos` or with the project's own `repo` in it, an empty label, the same name for the trigger and the approval label, an interval under 10 seconds or over a day, a limit that is no whole number from 1 or an hourly limit above its daily one, a `parallel` that is no whole number from 1, a share under `budget` that is no whole number from 1 to 100 or a `budget.runs` that is no whole number from 1, a `codex` other than `chatgpt` and `api-key`, an `author` without both a name and an email address on one line, a moment under `status` other than `started` and `review`, a status name that is empty, longer than 100 characters or not on one line, a rule without exactly one `when`, or without a `workflow` or a `repo`, a workflow name that is not a plain name (letters, digits, `.`, `_` and `-`), the mode `account` (a dedicated account is not available yet), and an email address in the place of a login in `people`.

### A key that is there twice

A file in which one map holds the same key twice is refused, at every level: a second `people` in a project, a second `runs` under `limits`, or the same owner twice under `apps`. In YAML the last one would count without a word, so the file would not mean what it seems to say. The message names the key and both lines. Keep one of them; until this check came, the last one counted. `interval` and `"interval"` are the same key. The same key in two maps is fine, such as `people` in two projects, and so is a key that overrides one from a merge (`<<: *shop`).

Write each key as `name: value`. In a rarer form, such as `? people`, a key from an alias (`*name :`) or a key without a value in braces (`{people}`), the factory cannot tell whether a key is there twice, and refuses the file too. Inside braces, put a name in quotes when it holds a comma, a bracket or a quote.

When the key is one for a private key or a token, the message says to remove both, and names the command that stores it.

`wozka watch`, `wozka config` and the MCP server all give the same message. When you save such a file while `wozka watch` runs, no run starts and nothing is posted until it is corrected.

### For Jira, and the file itself

For Jira, these are refused too: a site that is not `<name>.atlassian.net`, a `token` under `jira` (it belongs [with your credentials](credentials.md), and the message names the command), a `tracker` whose site has no entry under `jira`, a project key that Jira would not allow, a Jira project in two entries, a trigger label with a space, `repo` and `repos` together, and a rule whose `repo` is not one of the project's. Without a `tracker`, `repos`, `inform`, `tickets`, a rule with `jira_type`, `component` or `repo`, and a person's `email` or `jira` are refused.

The file is also refused when another account owns it or can change it. Fix the rights with `chmod go-w ~/.wozka/config.yaml`. On Ubuntu a file that you make in an editor is refused at first: new files get the mode 664 there, so your group can change them. After that command it has 644, which is enough. `wozka config` makes the file with the right mode by itself.
