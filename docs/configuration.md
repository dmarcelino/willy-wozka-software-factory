# Machine configuration

Your own settings for the factory on this machine are in `config.yaml` in the factory's folder (`~/.wozka` by default). You write it; the factory only reads it, and nothing in a repo can change it or add to it. The code is in `src/config/machine.ts`.

For now it holds what `wozka watch` needs: which repos to watch, the labels, and who besides you can start work. Later versions add keys. A key the factory does not know is refused, so a misspelt key never goes unnoticed.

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
  - repo: github.com/acme/api
trigger:
  label: wozka            # the label that hands a ticket or pull request to the factory
  mode: label+assignee    # or: label
labels:
  approved: approved      # the label that approves a spec
interval: 30              # seconds between two passes, at least 10
```

## Keys

| Key | Default | Means |
|---|---|---|
| `projects` | | A list of at least one project. Each has a `repo` and optionally `people` |
| `projects[].repo` | | The repo on GitHub, such as `github.com/acme/webshop`. Each repo needs [a token](github.md#the-token) |
| `projects[].people` | none | GitHub logins of the people who can start work on this project besides you: trigger a ticket, comment so that the factory acts, approve. Only on this project |
| `trigger.label` | `wozka` | The trigger label |
| `trigger.mode` | `label+assignee` | `label+assignee`: the ticket carries the label and is assigned to you, and both were set by someone who can start work. `label`: the label alone, set by such a person |
| `labels.approved` | `approved` | The approval label. It has to differ from the trigger label |
| `interval` | `30` | Seconds between two passes. GitHub can ask for more |

**You** are the owner of the repos' tokens. All tokens have to belong to the same GitHub account.

**People are GitHub logins.** An email address is refused, because GitHub does not show another user's email unless they made it public. When `wozka watch` starts, it looks each login up and keeps its numeric id. From then on only ids are compared, so a person who renames their account still counts until the next start. A login that GitHub does not know stops the start.

## What is refused

Nothing is watched while the file has a mistake. The message names the key and the project. Refused are: a key the factory does not know, a value of the wrong kind, a repo named twice, an empty label, the same name for the trigger and the approval label, an interval under 10 seconds, the mode `account` (a dedicated account is not available yet), and an email address in `people`.

The file is also refused when another account owns it or can change it. Fix the rights with `chmod go-w ~/.wozka/config.yaml`.
