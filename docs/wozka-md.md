# WOZKA.md

A `WOZKA.md` holds instructions that are only for the factory: how to word a pull request, what triage should ask, what a review has to check. `AGENTS.md` and `CLAUDE.md` are for every agent and stay as they are.

There are two places for one:

- **In a repo**, on its base branch, in any folder. It counts for everyone whose factory works on that repo. Nobody has to approve it, because only agents in a sandbox read it.
- **On your machine**, `~/.wozka/WOZKA.md`. It counts for all your repos.

## An example

````markdown
Prices are in cents. Never use a float for an amount.

## Triage

Anything that touches billing is a story. Ask which browser when a page looks wrong.

## Pull requests

Name the shop in the title.

## Worker: review-change

Check that every price shown to a customer includes VAT.
````

| Text | Who follows it |
|---|---|
| Before the first of these headings | Every agent, triage too |
| Under `## Triage` | [Triage](triage.md) |
| Under `## Pull requests` | Whoever writes the title and the description of a pull request: `review-change`, `story-review`, `story-propose` and `review-fix` |
| Under `## Worker: <name>` | The step that runs the command of that name |

- Upper and lower case make no difference in these headings.
- A section goes on until the next of these headings. Another heading, such as `## Style`, belongs to the section it is in.
- The same heading twice counts as one section.
- A heading in a fenced code block is text.
- The name of the file has to be `WOZKA.md`, in capitals.

## The names of the workers

| Name | Its work |
|---|---|
| `bugfix` | Fixes a bug, with a test |
| `trivial` | Makes a small change |
| `review-change` | Reviews the change of a `bugfix` or a `trivial`, and writes the pull request |
| `review-fix` | Answers a review on the pull request |
| `openspec-setup` | Sets up OpenSpec in a repo without it |
| `story-propose` | Writes the spec of a story |
| `spec-fix` | Answers comments on the spec |
| `story-apply` | Builds an approved spec |
| `story-review` | Reviews what was built, and writes the pull request |
| `pr-fix` | Fixes red CI on a pull request handed to the factory |
| `pr-fix-review` | Reviews that fix |
| `pr-check` | Tests a pull request handed to the factory, and gives a verdict |

What each does is in [workflows.md](workflows.md), [stories.md](stories.md) and [pull-requests.md](pull-requests.md). A name that no step has is not an error: its text is given to the agents, and no step of the factory's follows it. A command of your own has the name of its file.

## Which one wins

An agent is given all files, each with its folder, in this order. Where two conflict, the later one wins:

1. your own `~/.wozka/WOZKA.md`;
2. the one in the root of the repo;
3. those in folders, the deepest last.

One in a folder applies to the files in that folder and below. All of them win over `AGENTS.md` and `CLAUDE.md`.

In a [superproject](superprojects.md), a submodule counts as a folder: the `WOZKA.md` in the root of the repo in `libs/api` has the folder `libs/api`. Only submodules that the ticket may change count. One that is only read can be a stranger's repo, so its files are left out.

## Only the base branch counts

The factory reads the files from the latest commit of the base branch that it fetched, from its own git. A change to `WOZKA.md` counts once it is merged: neither an agent that edits the file nor a pull request that brings one changes what agents are told.

On a [pull request handed to the factory](pull-requests.md), a `WOZKA.md` in the worktree holds the base branch's text during each agent step, as `AGENTS.md` and `CLAUDE.md` do ([sandboxes.md](sandboxes.md#instruction-files-of-a-pull-request)). Otherwise a `CLAUDE.md` that imports it would bring in the branch's text.

## What it cannot do

It is text for agents. The factory takes no setting from it: sites, tools, secrets, approvals, limits, who can start work, and the rules that choose a workflow are the same with and without it. For sites and tools there is [`.wozka/sandbox.yaml`](sandboxes.md), and for the rules your [machine configuration](configuration.md).

A hint for triage can steer a ticket to a workflow without an approval, such as `trivial`. A label or a rule wins over it ([triage.md](triage.md#risks)).

## What is left out

- A file that is a link, is not text in UTF-8, or is larger than 64 KB, and one in a folder whose name is not UTF-8.
- What goes beyond 100,000 characters for all files together. The files deepest in the tree go first, then your own, and never the one in the root of the repo. When triage chooses among several repos, the one in the root of each repo is kept before your own; when those alone are too much, the last repos by name lose theirs.

The run goes on. `wozka watch` names each file and the reason once, when the run starts, and the agent is told too.

## How an agent gets it

Before each agent step, while the sandbox is stopped, the factory writes `.wozka/in/instructions.json`. An agent can write in that folder, so what an earlier step left there is replaced, or removed when there are no instructions. The file is never committed. Triage finds the same form in `../input/instructions.json`, with the sections for triage.

```json
{
  "instructions": [
    { "from": "the developer", "folder": ".", "text": "Write in British English." },
    {
      "from": "github.com/acme/webshop",
      "folder": ".",
      "text": "Prices are in cents. Never use a float for an amount.",
      "pullRequests": "Name the shop in the title.",
      "workers": { "review-change": "Check that every price shown to a customer includes VAT." }
    },
    { "from": "github.com/acme/webshop", "folder": "services/billing", "text": "Every change needs a test with a refund." }
  ],
  "notes": ["docs/WOZKA.md was left out: it is a link."]
}
```

The factory's commands tell their agents to read it, which worker they are, and that it changes neither their steps nor what they may not do. **A command or workflow of your own has to say so too**, or its agent does not know of the file:

```
When .wozka/in/instructions.json is there, read it first and follow it: `text`, and under `workers` the part `bugfix`.
Each entry applies to its `folder` and below, and a later one wins.
```

A file is used, and not the text of the command, because Archon replaces names such as `$CONTEXT` in a command, and there is no way to write one that it leaves alone.

## Good to know

- **Agents can fail to follow it**, as with any instruction. The tests show that each agent step gets the right text. Whether a model does what it says was not tried.
- **Every agent of a ticket can read all of it**, also the sections for other workers. Sections say who should follow a text, not who can see it.
- **Keep secrets out of it**, also out of your own: an agent can repeat what it reads in a pull request or on a ticket.
- **Whoever can merge to the base branch instructs the factory of everyone who works on the repo**, as with `AGENTS.md`.

The code is in `src/wozka-md/`. Tests: `test/wozka-md.test.ts` for the headings, the order and the limits, `test/instructions-file.test.ts` for what agents get at work, `test/triage.test.ts` ("the instructions for triage") and `test/superproject-triage.test.ts` for a triage, `test/default-workflows.test.ts` ("the instructions of WOZKA.md") for the commands, `test/pull-instructions.test.ts` for pull requests, `e2e/wozka-md.test.ts` with the real Archon, and `sandbox/instructions.test.ts` with the real sbx.
