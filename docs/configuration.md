# Machine configuration

Your own settings for the factory on this machine are in `config.yaml` in the factory's folder (`~/.wozka` by default). You write it; the factory only reads it, and nothing in a repo can change it or add to it. The code is in `src/config/machine.ts`.

For now it holds what `wozka watch` needs: which repos to watch, the labels, and who besides you can start work; the limits of the circuit breaker; what runs get; and how triage chooses a workflow. Later versions add keys. A key the factory does not know is refused, so a misspelt key never goes unnoticed.

## Example

The smallest file that works:

```yaml
projects:
  - repo: github.com/acme/webshop
    people: [rui-acme]   # optional: who else can start work there, by GitHub login
```

With every key:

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
interval: 30              # seconds between two passes, at least 10
limits:                   # per ticket, before the factory pauses it
  runs: { hour: 5, day: 20 }
  comments: { hour: 10, day: 40 }
parallel: 5               # runs at a time on this machine, for all tickets together
author:                   # whose name the factory's commits get; without it, nothing is committed
  name: Ana Lima
  email: ana@acme.example
```

## Keys

| Key | Default | Means |
|---|---|---|
| `projects` | | A list of at least one project. Each has a `repo` and optionally `people`, `status` and `triage` |
| `projects[].repo` | | The repo on GitHub, such as `github.com/acme/webshop`. Each repo needs [a token](github.md#the-token) |
| `projects[].people` | none | GitHub logins of the people who can start work on this project besides you: trigger a ticket, comment so that the factory acts, approve. Only on this project |
| `projects[].status.started` | `In Progress` | The status a ticket gets when the factory starts executing its spec. A name, or a list of names of which the first that the Project has wins. An empty list switches this moment off. See [ticket statuses](#ticket-statuses) |
| `projects[].status.review` | `In Review`, `Review`, `Code Review` | The same for when the factory has opened the code pull request |
| `projects[].triage.rules` | none | A list of rules, each `when: { label: <label> }` and `workflow: <name>`. The first whose label the ticket carries, added by someone who can start work, chooses the workflow. See [triage](#triage) |
| `projects[].triage.default` | `story` | The workflow a ticket gets when no label, rule or triage chose one |
| `trigger.label` | `wozka` | The trigger label |
| `trigger.mode` | `label+assignee` | `label+assignee`: the ticket carries the label and is assigned to you, and both were set by someone who can start work. `label`: the label alone, set by such a person |
| `labels.approved` | `approved` | The approval label. It has to differ from the trigger label |
| `interval` | `30` | Seconds between two passes. GitHub can ask for more |
| `limits.runs.hour`, `limits.runs.day` | `5`, `20` | How many runs the factory starts on one ticket within any hour, and within any 24 hours, before it pauses the ticket |
| `limits.comments.hour`, `limits.comments.day` | `10`, `40` | The same for the comments it posts on one ticket. The notice of a pause does not count |
| `parallel` | `5` | How many runs may be active at a time on this machine, for all tickets together. A ticket that waits, for example for a review, does not count |
| `author.name`, `author.email` | none | Whose name the commits of the factory's runs get, as author and as committer. Without it, runs start, and every step that commits fails and names this key |

**You** are the owner of the repos' tokens. All tokens have to belong to the same GitHub account.

**People are GitHub logins.** An email address is refused, because GitHub does not show another user's email unless they made it public. When `wozka watch` starts, it looks each login up and keeps its numeric id. From then on only ids are compared, so a person who renames their account still counts until the next start. A login that GitHub does not know stops the start.

## The limits

The limits are the circuit breaker: a hard stop for a ticket on which the factory runs or comments in a loop, for example when it takes one of its own comments for yours. When a run or a comment would go over a limit, it does not happen and the ticket is paused. Nothing more happens on it until you run `wozka resume <ticket>`; see [poller.md](poller.md#the-circuit-breaker).

They hold for every ticket on this machine. Raise them for long review rounds; there is no value that switches the breaker off. Each limit is a whole number from 1, and an hour cannot allow more than its day: `limits: { comments: { hour: 50 } }` alone is refused, because the day's default is 40.

The factory reads the limits again each time it counts a run or a comment, so a change counts from the next one, without a restart. Without a `config.yaml` the defaults hold. While the file has a mistake, no comment is posted and no run starts, and the error is the one `wozka watch` gives.

## Runs: parallel and author

`parallel` keeps the factory from using more of your Mac and your Claude subscription than you want: a run that would be one too many does not start, and its event waits for the next try. See [engine.md](engine.md).

`author` decides whose name and email address the factory's commits carry. There is no default: who the author of the factory's commits should be is still open, so the factory commits nothing until you name one. It can be you, or a name that tells the factory's commits from yours. Commits are not signed.

The factory reads both again at the start of each run, so a change counts from the next run, without a restart.

## Ticket statuses

The factory moves the Status of a ticket's issue on the GitHub Projects it is on, at two moments: `started`, when it starts executing the spec, and `review`, when it has opened the code pull request. There is no moment for "Done", and it never moves a ticket back. How and with which right of the token: [github.md](github.md#ticket-statuses).

Per project you name the statuses to look for, as the columns of your board are called. Names are compared without regard to case or white space at their ends. A Project that has none of them is left as it is. `status: { started: [] }` switches the move to `started` off for that project.

The factory reads them again at each move, so a change counts from the next one, without a restart. Without a `config.yaml`, and for a repo that is no project of the file, the defaults hold.

## Triage

When a ticket is triggered, triage decides whether it holds enough to start, and which workflow fits: a label `<trigger label>:<workflow>`, such as `wozka:bugfix`, forces one; otherwise the first of the project's `rules` whose label the ticket carries; otherwise the triage agent picks; otherwise `default`. Labels count only when someone who can start work added them. A rule or default can name only a workflow tagged `ticket`. The whole choice: [triage.md](triage.md).

The factory reads `triage` again at each triage, so a change counts from the next one, without a restart. Without a `config.yaml`, and for a repo that is no project of the file, there are no rules and the default is `story`. A name under `triage` that is no workflow which can be chosen makes the triage fail, and the ticket and `wozka watch` name it.

## What is refused

Nothing is watched while the file has a mistake. The message names the key and the project. Refused are: a key the factory does not know, a value of the wrong kind, a repo named twice, an empty label, the same name for the trigger and the approval label, an interval under 10 seconds, a limit that is no whole number from 1 or an hourly limit above its daily one, a `parallel` that is no whole number from 1, an `author` without both a name and an email address on one line, a moment under `status` other than `started` and `review`, a status name that is empty, longer than 100 characters or not on one line, a rule that is not exactly one `when` with a `label` and a `workflow`, a workflow name that is not a plain name (letters, digits, `.`, `_` and `-`), the mode `account` (a dedicated account is not available yet), and an email address in `people`.

The file is also refused when another account owns it or can change it. Fix the rights with `chmod go-w ~/.wozka/config.yaml`.
