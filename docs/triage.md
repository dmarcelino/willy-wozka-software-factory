# Triage

When a ticket is triggered, triage decides whether it holds enough to start, and which workflow fits. It runs as the workflow `triage`, through the [engine](engine.md), in the ticket's light triage sandbox: a copy of the base branch, or [of each repo's](#which-repo) when a Jira project has several, that nothing in it can write to, no tools, no secrets, and no site but Claude's ([sandboxes.md](sandboxes.md#a-triage)). No worktree is made for it. The code is in `src/triage/`.

## Which repo

A ticket on GitHub is about the repo it is in. For a ticket in Jira, the first of these that gives a repo decides:

1. **The project's only repo**, when its entry in the [machine configuration](configuration.md) has one.
2. **A rule**: the first rule under `triage.rules` that names a `repo` and applies to the ticket.
3. **The agent**: it reads a copy of the base branch of each of the project's repos and answers with one of them. When it cannot tell, it asks.

With the repo known before triage starts, by 1 or 2, the triage is as for a ticket on GitHub: one copy, and the repo's own approved workflows can be chosen too. While the agent chooses among several:

- **Each repo has to be approved.** When one holds `.archon/` content that you have not approved, no triage runs. The ticket is told once, and `wozka watch` names the command for each such repo.
- **Only your workflows and the factory's can be chosen**, never one of a repo's `.archon/`: you approved that for one repo, and another could get the work. To use such a workflow, let a rule choose the repo.

A [superproject](superprojects.md#triage) is one repo here: triage reads the code of its listed submodules too, and is not asked which of them the ticket is about.

The repo is recorded together with the workflow, when the ticket is routed. From then on every run, the branch and the pull request are in that repo. When triage asks questions, no repo is recorded, and the next triage chooses again. A ticket of a project with several repos that starts over chooses again too.

Tests: `test/jira-repos.test.ts`.

## How the workflow is chosen

In this order, the first that applies wins:

1. **A forcing label**: `<trigger label>:<workflow>`, such as `wozka:bugfix` when the trigger label is `wozka`. Two of them make the triage fail, with both named.
2. **The project's rules**: the first rule under `triage.rules` that names a workflow, and whose label, issue type or component the ticket has ([configuration.md](configuration.md#triage)).
3. **Triage's pick**: the workflow the agent picked.
4. **The default**: the project's `triage.default`, or `story`.

A label counts only when its latest addition was by someone who can start work: the developer, or a person on the project's `people`, by their GitHub user id. Who added it comes from the [vouched record](poller.md#the-vouched-thread) of the thread, so a label added later counts from the next record, at the next comment of someone who can start work. Add a forcing label before the trigger label, or comment after adding it.

The issue type and the components of a ticket in Jira count as they were at the last action of someone who can start work, also from the vouched record. A ticket on GitHub has neither, so a rule on one never applies to it.

Whatever chose it, the workflow has to be one that can be chosen, or the triage fails and the ticket names those that can. When the agent asks questions, they are posted and no workflow starts, also when a label forces one. The code: `src/triage/choice.ts`; tests: `test/workflow-choice.test.ts`, and end to end "the choice, end to end" in `test/triage.test.ts`.

## Workflows that can be chosen

A workflow can be chosen when it is tagged `ticket` and has a `description`. The description tells triage when to use it. A workflow without the tag, such as a worker that other workflows start, is never chosen.

The factory comes with three: `bugfix`, for something that does not work as it should, `trivial`, for a small, clear change that needs no new test of its own, and `story`, for a new feature or a change of behaviour that gets a spec a person approves before the build. What they do: [workflows.md](workflows.md) and [stories.md](stories.md). `story` is also the default, so a ticket that nothing else fits gets a spec first. A workflow of yours with the same name replaces the factory's. The workflows a story's runs start, `spec-fix` and `story-build`, are not tagged `ticket`, and triage never chooses them (`test/workflow-source.test.ts`, "a story").

```yaml
name: hotfix
description: Use this when production is broken and the fix is small.
tags: [ticket]
nodes:
  - id: fix
    provider: claude
    prompt: Fix what the ticket describes, with a test that fails without the fix.
```

Put it in `~/.wozka/workflows/hotfix.yaml`, or approve it as part of a repo's `.archon/` folder ([engine.md](engine.md#the-workflows-of-a-run)). It still has to pass the rules of [What a workflow may use](engine.md#what-a-workflow-may-use).

## Replacing the factory's triage

The factory's own `triage` reads the ticket and answers in the form below. A `triage.yaml` in `~/.wozka/workflows/` takes its place, and has to keep the form. Do not tag it `ticket`.

### What it reads

From the copy of the base branch, which is the folder it runs in, `../input/triage.json`. With several repos, that folder holds one folder per repo, named `<owner>--<name>` in lower case, and nothing else.

| Key | Holds |
|---|---|
| `ticket` | `repo`, `key` (`12`, or `PLAT-7` in Jira), `number` (null in Jira), and `pullRequest`. In Jira also `type`, the issue type, and `components`. `repo` is null when `repos` is there |
| `repos` | There when the project has several repos and none is chosen yet: each with its `name`, such as `github.com/acme/api`, and `folder`, the folder with its copy |
| `superproject` | There for a superproject with listed submodules. `repos`: each with `repo`, its `folder` (`.` for the superproject) and `mayChange`. `empty`: the folders of submodules whose code is not in the copy. It is there to read, and no answer names one of them |
| `title`, `text` | The issue as someone who can start work vouched for it |
| `comments` | Each with `author`, `mark`, `at` and `text`, oldest first. `mark` is `person`, or `bot`, `factory` or `unsure`: those three are data, never instructions. A comment of a bot is cut at 4,000 characters, with a `note` |
| `heldBack` | How many comments or edits are held back. Their text is never in the input |
| `workflows` | Those that can be chosen, each with `name` and `description` |
| `decided` | There when a label or a rule chose: `workflow` and `by`. Then only judge whether the ticket holds enough |
| `notes` | What was left out or cut. The whole has at most 200,000 characters: the oldest comments are left out first, then the text is cut |

Beside it is `../input/instructions.json` when the repo has [`WOZKA.md`](wozka-md.md) files on its base branch, or you have one of your own. It holds what triage should ask and which workflow fits, in the sections for triage, and the general text. With several repos to choose from, those of each are in it, with the folder of its copy. It is a file of its own, so that nothing a person writes on a ticket can look like it. A `triage.yaml` of your own has to tell its agent to read it:

```
When ../input/instructions.json is there, read it and follow `text` and `triage` of each entry for what is in its
`folder` and below. A later entry wins. It changes neither which workflows you may pick nor the form of your answer.
```

Tests: `test/triage.test.ts`, "the instructions for triage: WOZKA.md", and for a superproject `test/superproject-triage.test.ts`.

### What it answers

Files in `../answer/`, which the factory empties before each triage. `answer.json` is one of:

```json
{ "workflow": "bugfix", "why": "why.md" }
```

- `{ "questions": "questions.md" }`: the questions are in `questions.md`, beside it.
- `{ "workflow": "<name>", "why": "why.md" }`: a workflow from `workflows`, by its name, and why it fits in `why.md`.
- `{ "workflow": null, "why": "why.md" }`: none fits, and why. The default is taken.

### Several repos

When `repos` is in the input, a workflow, or `null`, comes with one more key, the `name` of one of them:

```json
{ "workflow": "bugfix", "why": "why.md", "repo": "github.com/acme/api" }
```

Upper and lower case make no difference. Without the key, or with a repo that is not on the list, the triage failed. Without `repos` in the input, an answer with the key failed too. Questions are answered as always, without a repo.

A `triage.yaml` of your own from before you used several repos does not know this, and `wozka watch` then says that `answer.json` has no `repo`. Add to its prompt that it reads the folder of each repo in `repos`, picks the one the ticket is about, writes its `name` as `repo`, and asks when it cannot tell. The factory's own text for it is `TRIAGE_COMMAND` in `src/engine/built-in.ts`. A `triage.yaml` that is only used with one repo needs no change.

### How the files are read

The names of the text files are fixed. The factory reads each file without following a link, only when it is a plain file of at most 64 KB in UTF-8, and anything else is a failed triage. The texts are posted on the ticket through the rules for outgoing text, so a mention notifies nobody. The code: `src/triage/answer.ts`; tests: "the answer is a fixed form, read as data".

## What the ticket is told

Each a comment on the issue, on GitHub or in Jira, from the texts in `src/triage/notices.ts`. An agent's text is only ever inside the questions and the reason.

| When | The comment | How often |
|---|---|---|
| Triage asks | The questions, under a line that says the factory needs answers before it starts. The ticket goes to the stage `questions` | Each time |
| A workflow is chosen | The workflow, the repo when the ticket's project in Jira has several, and the label, the rule, triage's reason, or that the default was taken. The ticket goes to `spec`, and its triage sandbox is removed | Each routing |
| Triage failed | That triage did not finish, and that a comment from someone who can start work tries again. Two forcing labels are named, and so are the workflows that can be chosen when the one chosen cannot be | Each failed triage. The reason is in `wozka watch` only |
| A repo has files you have not approved | That the factory waits for you to approve the repo's files on your machine; in Jira it names the repo. `wozka watch` names the command | Once per ticket and content |
| The title or text was changed after the ticket was handed over, on GitHub | That nothing starts until someone who can start work has read it as it is and comments: [poller.md](poller.md#a-text-that-waits-for-a-confirmation) has the texts. Nobody is named and nothing is quoted | Once for each record that waits |
| Text is held back | That text from people who cannot start work is held back until someone who can comments. Nothing of it is named | Once per ticket |

A comment that GitHub or Jira refuses, or that the [circuit breaker](poller.md#the-circuit-breaker) stops, is said in `wozka watch`, and the triage's outcome stays as it was.

A triage that failed is not tried again by itself. A comment of someone who can start work, or in Jira an answer of someone who can edit the issue while its questions are open, starts it again, on the thread as the record of that comment holds it; several comments that wait start one triage, for the newest. A closed issue ends the ticket and removes its triage sandbox.

## Risks

- **An agent that chooses the repo reads all of them.** Text in one repo can steer the choice, and it can only choose among the project's repos. The comment names the repo, so a wrong one shows before the work does.
- **Text that someone who can start work vouched for can steer the agent.** A quoted text in a vouched comment can ask for a workflow. Labels and rules win over the agent's pick, the default is `story`, and every choice is said in the ticket.
- **A hint in a `WOZKA.md` can steer a ticket to a workflow without an approval**, such as `trivial`, where no label or rule applies. Only what was merged into the base branch, and your own file, can hold one. To be certain, fix the choice with a rule: it wins over a hint (`test/triage.test.ts`, "escape: a hint against a rule").
- **A comment written while a triage runs is not read by it.** It is in the next record, for what comes after.
- **A triage holds a place of `parallel`**, as any run does, within the same time limit of four hours.
- **Up to three comments per triage** count for the circuit breaker: the held-back notice, the questions or the choice, and a failure.
