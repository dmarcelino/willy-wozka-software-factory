# Proposal

## Why

Archon runs git on the host in a ticket's worktree and finds the git data through the worktree's `.git` file. A program with root in the sandbox can replace that file while an agent step works. The factory restores the file after each step, but a step that is tried again makes Archon run git while another agent step still works. Git then follows the planted file and starts a program on the host. This is what is left of red team finding 2 ("Host commands run inside a folder the agent can write to", critical) and of the decision on host commands in section 10 of `requirements.md`.

It was seen with the real Archon and the stand-in for sbx on 22 December 2026, in the change `superprojects`. It needs a workflow with agent steps side by side. The factory's own workflows have none; a developer's own can. The maintainer decided on 23 December 2026 to close it in a change of its own.

## What Changes

- **Archon gets a git of the factory's own.** During a run, the `git` that Archon finds is a small program of the factory. It takes the git data of each worktree from the factory's records and never from a `.git` file, as the factory's own git calls do already.
- **It works only on repos that the factory named for the run.** Those are the ticket's worktrees, their clones, Archon's launch folder and the folder with the workflows. Archon also reads the `.git` file itself, and asks git about the repo that it names, so any other repo is refused.
- **The steps of a workflow that run on the host get the same git.** **BREAKING** for a workflow of a developer's own with a host step that makes or uses another git repo by calling `git`: that call is refused, with a message that says why.
- **The smoke test plants such a file while Archon's git is called**, and an escape test shows the same with the real Archon and agent steps side by side.
- **Agent steps side by side stay allowed.**

Decided in this proposal:

| Choice | Reason |
|---|---|
| Replace the git that Archon finds, instead of refusing agent steps side by side | A refusal takes away what works today, and the file would still decide what Archon's git does in each case that nobody thought of |
| Refuse unknown repos, instead of letting them through | The planted file can lead Archon to a repo anywhere in the worktree |
| No change to Archon's source | The factory pins Archon and builds it unchanged; a patch has to be carried to each new version |

Out of scope: root in the sandbox getting past the hidden `.git` file. sbx cannot prevent that, and the check after each step stays.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `host-git`: the git that Archon and the host steps of a workflow call trusts the worktree no more than the factory's own calls do, and works only on the repos of the run.

## Impact

- `src/archon.ts` (the environment of a run), `src/engine/archon-engine.ts` (which repos a run has), `src/worktree/smoke-checks.ts`, and a new source for the program.
- `docs/worktrees.md`, `docs/workflows.md`, `docs/smoke-test.md`; the local `docs/factory/red-team-review.md`.
- No change in stored data, in the configuration, or in the factory's own workflows.
- This text describes a gap that a released factory can have. Push it together with the fix, or after it.
