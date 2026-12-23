# Proposal

## Why

A team cannot tell the factory how to work in its repo: what triage should ask, which areas need a story, how to word a pull request. `AGENTS.md` is read by every agent, also outside the factory. Section 8 of `docs/factory/configuration.md` designs a file for this, `WOZKA.md`, and nothing reads it yet.

This is piece 23 of `docs/factory/build-plan.md`: "**`WOZKA.md`.** Reading, sections per audience, nested files, triage hints. Sits on the workflows, since it feeds their prompts. How sections reach Archon's prompts is open. Left by piece 14: the input of triage has no `WOZKA.md` hints yet."

## What Changes

- **A repo can have a `WOZKA.md`**, at its root and in any folder. It needs no approval, because it is only text for agents.
- **Sections say who a text is for.** `## Triage`, `## Pull requests` and `## Worker: <name>`. Text before the first of these is for everyone.
- **A developer can have a personal one**, `WOZKA.md` in the factory's folder (`~/.wozka/WOZKA.md`). It counts least.
- **Agents get it as a file of the factory's**, `.wozka/in/instructions.json`, beside `ticket.json`. It is read from the base branch and written anew before every agent step, so no agent can change the rules of its own ticket.
- **Triage gets it too**, as `../input/instructions.json`, with the hints for triage.
- **A superproject's submodules count as folders**, each with the file of its own base branch.
- **On a pull request the factory did not open**, `WOZKA.md` joins the instruction files that hold the base branch's version during an agent step.
- **Files that cannot be used are said**, in `wozka watch` and to the agent. They stop nothing.

Decided before this proposal, in `configuration.md`, section 8, unless another place is named:

| What | Where |
|---|---|
| The headings, and who reads which part | The table there |
| Read from the base branch only. It cannot loosen security | |
| It adds to `AGENTS.md`, and wins where the two conflict | |
| Nested files: every one from the changed file up to the root applies, and the closest wins | |
| Order: personal file, superproject root, submodule root, subdirectory | |
| No opt-in for hints. A project's rule wins over a hint | Section 7 |
| The risk that a hint steers a story to a workflow with no approval step is accepted | Section 7 |

The proposal was asked for with `-y`, so no questions were put to the maintainer. These are decisions of the proposal, and the apply run takes them as written:

| Decision | Why |
|---|---|
| The sections reach the agents as a file, and the factory's commands say to read it. This settles the point marked (open) in `configuration.md`, sections 8 and 10 | The ticket, the review and the repos reach them the same way. Text put into a command would go through Archon's variables: a `WOZKA.md` that mentions `$CONTEXT` would lose that word, and one that mentions `$ADOPTED_RUN_DIR` would fail the step (read in the source of the pinned Archon) |
| The file is written before every agent step, not once per run | An agent can write in `.wozka/in/`. Written once, one step could change the rules of the next |
| `<name>` in `## Worker: <name>` is the name of a command, such as `review-change` | It is what an agent step runs, and what a developer replaces by name |
| Every agent of a run can see the sections for other workers. Its command tells it to follow only its own | The factory does not know which step it starts. No secret belongs in the file. `## Triage` is left out for workers, which the factory can do |
| All nested files are handed over, each with its folder | Before the work nobody knows which files will change |
| Another heading after `## Triage` belongs to that section | The design says that only text before the first audience heading is for everyone |
| The file of a submodule that is only read is left out | Nothing changes there, so by the rule for nested files it never applies. It can be a stranger's repo, whose text must not instruct our agents |
| An unusable file (a link, not UTF-8, over 64 KB) is left out and said, and the run goes on | A missing instruction cannot loosen security. Stopping every ticket of a repo for a text file costs more |
| At most 100,000 characters in all. The files deepest in the tree go first | It keeps room for the work. The root's text applies to most of it |
| `WOZKA.md` is swapped on pull request tickets | A `CLAUDE.md` of the base branch can import it with `@WOZKA.md`, and would then load the branch's |

Not built:

| What | Why |
|---|---|
| Sections in a superproject's root file for one submodule | Left out for now in `configuration.md`, section 8. A `WOZKA.md` in a parent folder of the submodule works |
| A command that shows what applies to a folder | Nobody asked for it |
| A warning for a `## Worker:` name that no command has | A repo's file can name a worker that only another developer's machine has |

### Requirements and findings covered

| Source | What this change implements | Tests | Not covered |
|---|---|---|---|
| Build plan, piece 23 | All of the above | All of the below | |
| Requirements, section 6, `WOZKA.md` | The file, its sections, nested files | `test/wozka-md.test.ts`, `test/instructions-file.test.ts`, `e2e/wozka-md.test.ts` | Whether a real model follows it |
| Requirements, section 6, choosing the workflow | Hints for triage | `test/triage.test.ts` | |
| Red team finding 3, a handed-over pull request reads the base branch's files | The swap of `WOZKA.md`, and the source of the instructions | Escape in `test/pull-instructions.test.ts` | |
| Configuration, section 8, read from the base branch only | The file is read from the factory's git and written before each step | Escapes in `test/instructions-file.test.ts`, each with its control: a changed `WOZKA.md` in the worktree, a planted `instructions.json`, a link in its place, a read-only submodule's file | |
| Configuration, section 8, it cannot loosen security (red team finding 10) | No host code takes a setting from the text | Escapes, each with its control: a file that asks for a site and for approvals (`test/instructions-file.test.ts`), a hint against a rule (`test/triage.test.ts`) | A hint that steers triage where no rule applies: the accepted risk |

## Capabilities

### New Capabilities

- `factory-instructions`: what a `WOZKA.md` holds and for whom, where it is read from, how nested, personal and submodules' files combine, and how agents get it.

### Modified Capabilities

- `ticket-triage`: the instructions are part of what the factory gives a triage.
- `pull-request-tickets`: `WOZKA.md` is one of the instruction files taken from the base branch.

## Impact

- **Code.** New: `src/wozka-md/`. Changed: `src/sandbox/ticket-sandbox.ts`, `src/engine/archon-engine.ts`, `src/engine/built-in.ts`, `src/pull/instructions.ts`, `src/layout.ts`.
- **State store, machine configuration, GitHub.** Nothing changes. The personal file is a file of its own, not a key.
- **Repos without a `WOZKA.md`.** Their agents get no new file, and work as today.
- **A developer's own workflows and commands** go on working. To follow a `WOZKA.md`, they need a line that says to read the file.
- **Pull request tickets.** A change that an agent makes to `WOZKA.md` on one is not kept, as for `AGENTS.md`.
- **Docs.** New: `docs/wozka-md.md`. Changed: `docs/workflows.md`, `docs/triage.md`, `docs/sandboxes.md`, `docs/superprojects.md`, `docs/configuration.md`, `docs/testing.md`, the README, and the factory's design docs.
