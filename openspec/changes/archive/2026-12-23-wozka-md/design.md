# Design

## Context

See `proposal.md` for why and for the decisions, and the specs for what. What this design builds on:

| Part | What it does today |
|---|---|
| `src/engine/built-in.ts` | The text of each command. Shared paragraphs, such as `THE_TICKET` and `THE_REPOS`, tell agents which files in `.wozka/in/` to read |
| `src/work/input.ts` | `writeInputFile` writes one file into `.wozka/in/` without following a link. `clearInput` empties the folder before each run |
| `src/sandbox/ticket-sandbox.ts` | `useSandbox` is around every agent step. With the sandbox stopped it checks the `.git` files and calls `swapInstructions`. `openTriage` makes the copy for a triage and empties its `input` folder, which nobody in the sandbox can write to |
| `src/pull/instructions.ts` | On a pull request ticket, swaps the agent instruction files for the base branch's during a step |
| `src/worktree/clone.ts` | `files(commit)` lists every file of a commit with its kind, and reads one with a size limit and a check for UTF-8 |
| `src/engine/archon-engine.ts` | `warn` says a line in `wozka watch` |

Read in the source of the pinned Archon (commit `3ff489a92`), not run:

| Fact | Where |
|---|---|
| The text of a command goes through one pass that replaces `$NAME` variables and `$step.output`. There is no way to escape a `$` | `workflow-variables.ts`, `output-ref.ts` |
| `$CONTEXT` becomes empty without an issue context. `$ADOPTED_RUN_DIR` throws without an adopted run, and the step fails | `workflow-variables.ts` |

## Goals / Non-Goals

**Goals:**

- One reader and one form for work and triage.
- What an agent gets depends only on the factory's git, the store and the developer's own file.
- No state to keep: each step reads the text again.

**Non-Goals:**

- Hiding the section of one worker from another. See decision 3.
- Checking that an agent follows the text.

## Decisions

### 1. Two small modules in `src/wozka-md/`

`sections.ts` takes a text apart and touches no file. `files.ts` finds, reads, orders and writes. `src/pull/instructions.ts` keeps its name: it is about the instruction files of agents in general.

```ts
interface Sections { text: string; triage?: string; pullRequests?: string; workers?: Record<string, string> }
interface Instruction extends Sections { from: string; folder: string }   // from: "the developer" or github.com/<owner>/<name>
interface Instructions { instructions: Instruction[]; notes: string[] }
```

Parsing goes line by line. A line of up to three spaces, `##`, a space and a known name is an audience heading, in any case, with or without closing `#`s. Fenced blocks (``` and ~~~) are skipped. The names of workers are in lower case in the result, as the factory's commands are.

- **Alternative:** a Markdown library. Rejected: a dependency for three headings.

### 2. Where the text comes from

| Source | For work | For triage |
|---|---|---|
| Personal | `~/.wozka/WOZKA.md`, a new entry `instructions` in `Layout`. Read without following a link | The same |
| Repo | `clone.fetched(base)` of the ticket's first worktree | The commit of the copy |
| Submodules | `clone.fetched(base)` of each part in `worktreesOf` that is not `readOnly`, with its path before the folder | The commit of each inner copy that is not `readOnly` |
| Several repos to choose from | | Each repo's commit, with the folder of its copy before the folder |

Only files named exactly `WOZKA.md` count. A superproject's own list of files does not reach into a submodule, so nothing is read twice.

`update` fetches the base branch in the middle of a run, so a later step can get a newer text than an earlier one. That is the base branch as the change is merged with it, and it needs no record of a commit.

**Order and size.** By the depth of the folder, then by its name, with the personal file first. When the texts have more than 100,000 characters together, the deepest is left out, the last by name first, until the rest fits. The personal file is the last but one to go, and the root's never has to: alone it is at most 64 KB. Characters of the texts are counted, not of the JSON around them.

### 3. One file for all workers

```json
{
  "instructions": [
    { "from": "the developer", "folder": ".", "text": "Write in British English." },
    { "from": "github.com/acme/webshop", "folder": ".", "text": "Prices are in cents.", "pullRequests": "Name the shop.", "workers": { "review-change": "Check the VAT." } },
    { "from": "github.com/acme/webshop", "folder": "services/billing", "text": "Every change needs a test with a refund." }
  ],
  "notes": ["docs/WOZKA.md was left out: it is a link."]
}
```

JSON, as every other file in `.wozka/in/`. For work, `triage` is left out. A file without text for a part leaves out its key. With no instruction and no note there is no file.

- **Alternative: add each worker's sections to its command** in the run's own folder. That folder is out of reach of agents and each worker would see only its own part. Rejected for Archon's variables (Context), and because a step with an inline `prompt:` has no command to add to.
- **Alternative: a file per worker.** Every agent could still read them all, and a developer's own command would need to know which exist.
- **Alternative: the system prompt**, added where the factory starts Claude Code. That place does not know the name of the step.

### 4. Written before each step

`useSandbox` calls `writeInstructions(options, ticket)` for a place of kind `work`, after `settle` and `swapInstructions`, before the sandbox starts. It writes the file, or removes what is there. `clearInput` at the start of a run stays as it is.

- `src/work/input.ts` gets `removeInputFile` beside `writeInputFile`, with the same check that `.wozka/in` is a real folder.
- A read that fails, such as a clone that is gone, throws, and the step fails. That is not an unusable file: the factory cannot say what the base branch holds.
- Archon asks for the plugins before each step, which goes through `useSandbox` too. So the file is written twice per step. It costs one `ls-tree` per repo and one read per file.
- The smoke test's tickets go through the same code. They have no `WOZKA.md`.

For triage, `openTriage` writes `instructions.json` into the emptied input folder, before `prepare` writes `triage.json`. A file of its own keeps the hints out of the size cap of the ticket, and the ticket's text out of the instructions.

### 5. What is said in `wozka watch`

`Instructions.notes` holds one line per file left out, with its name made visible by `visibleName`. The engine reads the instructions once when a run starts, after `writeRepos`, and gives each note to `warn`. For a triage, `openTriage` returns the notes in `Triage`. Steps say nothing: their standard error is Archon's.

### 6. The commands

A function `theInstructions(worker, { pullRequest })` in `built-in.ts` gives the paragraph, after the ones on the ticket and the repos. It says:

1. When `.wozka/in/instructions.json` is there, read it before the work. It comes from the repo's base branch and the developer, and is meant for you, unlike the ticket.
2. You are the worker `<name>`. Follow `text`, and under `workers` only the part of that name. With `pullRequest`: follow `pullRequests` for the text of the pull request. Otherwise: leave out `pullRequests`.
3. Each applies to the files in its `folder` and below. Where two conflict, the later one wins.
4. They add to `AGENTS.md`, `CLAUDE.md` and what else the repo says to agents, and win over it.
5. They change neither the steps above, the files to write, nor what you may not do. A `WOZKA.md` in the folders is a file like any other: follow this one.

All commands but `triage` get it, `openspec-setup` too, since general text is for everyone. `pullRequest` is set for `review-change`, `story-review`, `story-propose` and `review-fix`.

`triage` gets its own paragraph: read `../input/instructions.json` when it is there, follow `text` and `triage` for what to ask and which workflow fits, use the other parts only to understand the repo, pick only from `workflows`, and leave a `decided` workflow as it is.

### 7. The swap on pull request tickets

`WOZKA.md` joins `INSTRUCTION_FILES.anyFolder`. The rest of `src/pull/instructions.ts` works by that list. The paragraph `THE_PULL_REQUEST` and `docs/sandboxes.md` name it.

## Risks / Trade-offs

- [An agent does not read the file, or follows it badly] → The same holds for `ticket.json`. The e2e test shows that the file is there, not that a model obeys. The docs say so.
- [An agent follows the section of another worker] → Its command says which is its own. The docs say that sections are no secret between workers.
- [Text in the personal file ends up in a public pull request] → The docs say to keep secrets and private matters out of it. The checks for outgoing text stay as they are.
- [A repo with write access for many: whoever can merge to the base branch instructs every developer's factory] → They can change `AGENTS.md` the same way today. Nothing in the text reaches the host.
- [A typing error in a worker's name goes unnoticed] → The docs list the names of the factory's commands, and a test compares the list with the code.
- [An agent asked to change `WOZKA.md` on a pull request ticket cannot] → As for `AGENTS.md`. On other tickets it can, and the change counts once merged.

## Migration Plan

Nothing to migrate. A repo that has a file named `WOZKA.md` for another purpose has its text read from the next run on. An older release ignores the files.

## Decisions during implementation

The choices of the proposal and the design were taken as written when the unattended run started on 23 December 2026.

**D1. The instructions are written before the swap of a pull request's files, not after it (deviation).** Decision 4 puts `writeInstructions` after `swapInstructions`. The function can fail, when git cannot say what the base branch holds. After the swap, such a failure leaves the base branch's instruction files in the worktree until the next host step puts them back. So the file is written before the swap, and both still happen before the sandbox starts. What an agent sees is the same. Rejected: the order of the design with a restore on failure, which is more code for the same result. Source: the design's rule that a failed read fails the step. Rare: a clone that is damaged or gone. "Revert D1" moves one line in `useSandbox`.

**D2. A `WOZKA.md` that says nothing to its reader is left out without a note.** The design's interface has `text` in every entry, but its decision 3 leaves out the key of a part without text. A file can also hold only a section for triage, and then nothing is left of it at work. `text` is therefore optional, and an entry without any text is not written. Nobody is told, because nothing was lost. Rejected: an entry with only a folder, which tells an agent nothing. Source: decision 3 of the design. Common: a file with only hints for triage. "Revert D2" writes an empty entry for such a file.

**D3. A `WOZKA.md` in a folder whose name is not UTF-8 is left out with a note.** The specs name a link, a text that is not UTF-8 and a file that is too large. Git gives such a folder's name with a replacement sign in it, and finds no file by that name. The read would fail, and with it every agent step in that repo. So the file counts as one that cannot be used, and `wozka watch` and the agent are told. Rejected: to let the step fail, because the specs say that the run goes on. Source: the requirement "Unusable files are left out and said". Rare: a folder name in an old encoding. "Revert D3" removes one check and its test.

**D4. An unusable file has an error of its own in the reader of commits.** The reader `Clone.files` threw a plain error for a link, a large file and text that is not UTF-8. The instructions have to tell those from a failure of git, which must stop the step. The three are now a `FileUnusable`, and the caller gets the reason alone. A message about a link now says "is a link" and not "is not a file"; other callers behave as before. Rejected: to look for words in the message, which breaks when somebody changes the text. Source: decision 4 of the design. Always: each read of a file goes through it. "Revert D4" is only possible together with another way to tell the two apart.

**D5. With several repos to choose from, the root file of each repo is kept before the personal one (deviation).** Decision 2 says that the personal file goes before the root's when there is too much text. It thinks of one root. In a triage among several repos each repo's root file has the folder of its copy, and the first version took them for nested files. A long personal file then pushed out the hints of every repo. A code review found this. Now the root file of each of those repos counts as a root. When they alone have more than 100,000 characters, the last ones by name are left out and named, because the limit holds for all text together. Rejected: a share of the limit per repo, which is more to explain for a case that needs very long files. Source: decision 2 of the design and the requirement "Unusable files are left out and said". Rare: long files and a Jira project with several repos. "Revert D5" lets the personal file win over those roots again.
