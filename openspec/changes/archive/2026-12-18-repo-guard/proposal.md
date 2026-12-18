# Proposal

## Why

Archon reads a repo's `.archon/` folder from the worktree it runs in, and what is in there can start programs on the developer's machine, outside every sandbox. Tried on 17 December 2026 with the factory's Archon: a repo's `.archon/config.yaml` ran a script of the repo on the host, although the run used a workflow of the factory. An agent can write that file too. Without this piece no repo that others can write to may be used.

This is piece 8 of `docs/factory/build-plan.md`.

## What Changes

- **A check before every run.** The factory reads `.archon/` on the base branch and in the ticket's worktree, with uncommitted and ignored files. It starts nothing unless the developer approved exactly that content. A repo without `.archon/` needs no approval.
- **The check is repeated during a run**, after each agent step and after the base branch was merged in. Archon reads the folder again when a workflow starts another one, so a check at the start alone can be passed by an agent.
- **No shell during a run.** A ticket's shell stays closed from the check until the run has ended, because a program in it could change `.archon/` in between.
- **`wozka approve <repo or ticket>`** shows what a repo asks for, or what changed since the last approval, and asks in the terminal. It covers `.archon/`, the repo's own workflows in it, and `.wozka/sandbox.yaml`.
- **`wozka approvals`** lists what was approved, and **`wozka revoke <repo>`** takes it back.
- **Some content cannot be approved:** links, other kinds of files that are not plain files, `.archon` in another spelling, and more than the factory can show.
- **A refusal names the command that solves it**, and gives its details in a form that later pieces can show elsewhere.

Chosen in this proposal, for the maintainer to confirm:

| Question | Choice | Why |
|---|---|---|
| May a script approve? | No. `wozka approve` needs a terminal, and no option skips the question | Any program that runs as the developer could use such an option. It can also imitate a terminal, so this is a hurdle and no proof of a person |
| Are approvals signed with a key in the keychain (finding 11)? | No | A program that runs as the developer can read a key that the factory's unsigned program can read. The limit is documented |
| Can content that is only in a ticket's worktree be approved? | Yes, by naming the ticket. It then counts for the whole repo | Otherwise no ticket could change a repo's workflows |
| Shells and runs | No shell from the start of a run until its end. Until now a shell could open between two agent steps | A change by a program in the shell would come after the check |
| Links in `.archon/` | Refused, also when they stay inside the repo | Archon follows them, and what they lead to can change without the folder changing |

Out of scope:

| What | Piece |
|---|---|
| Where a developer who only uses tickets is asked to approve, and how the ticket shows that the factory waits (requirements, section 13, item 15). Still undecided | Open |
| Starting runs. This change gives the function in which a run has to happen | 12 |
| Which workflow a run uses, and running the approved workflows of a repo | 12 and 14 |
| Links elsewhere in the worktree that a host step follows | 9 |
| Approving through the MCP server, as a request that waits for the terminal | The piece that brings the MCP server |
| A setting in Archon that ignores a repo's own files | Upstream |

### Requirements and findings covered

| Source | What this change implements | Tests | Not covered |
|---|---|---|---|
| Requirements, section 10, "A repo's `.archon/` content is checked before every start" | All of it | Escape tests in `e2e/repo-guard.test.ts` with the real Archon. Controls: "what an agent leaves in the worktree" without the guard, and "without the guard, the repo's settings count". With the guard: settings on the base branch, settings an agent did not commit, an ignored file, two kinds of links, another spelling, a change during a run. Every other file and place: `test/repo-guard.test.ts`, "before a run" and "during a run", and `test/repo-content.test.ts` | A step that runs whatever came before it (`trigger_rule: all_done`) also runs after a refusal. A test shows it, and the factory's workflows must not have one that reads `.archon/` (pieces 12 and 14) |
| Requirements, section 10, "What the developer sets on their machine is never overridden by a repo" | A repo's settings for Archon count only when approved | "settings on the base branch count only when they are approved" | Project rules (the piece with the machine configuration) |
| Requirements, section 6, repo workflows | One approval covers them, and is asked again when a file changes | `test/repo-guard.test.ts`, "a change on the base branch has to be approved" | Using them (pieces 12 and 14) |
| Configuration, sections 1, 3, 5 and 6 | The rule that nothing in a repo takes effect without approval, the command, and the record in the state store | `test/repo-approval.test.ts`, `test/state-store.test.ts` ("approvals"), `test/ticket-sandbox.test.ts` ("a repo that asks for more") | Section 13, item 15 of the requirements |
| Red team finding 11 | The check of the exact content, the check during a run, and the diff. Of "every file a host process reads", `design.md` lists each one with what protects it, and `docs/testing.md` with its test | As above, "a run in place does not read the base branch", and `test/repo-approval.test.ts`, "is only what changed since the last approval" | Signed approvals. Files elsewhere in the repo that an approved host step starts: the developer is told, and nothing checks them |
| Red team finding 7 | Approving only in a terminal | `test/repo-approval.test.ts`, "only at a terminal" | A program of the developer that imitates one |
| Spike 2, problem 1 | Commands in `.archon/config.yaml` | As for section 10. `worktree.postCreate`, the one from the spike, does not run in place: "a command for new worktrees does not run in place" | |
| Build plan, piece 8 | All of it | All of the above | |

## Capabilities

### New Capabilities

- `repo-guard`: which files of a repo have to be approved before Archon may work in it, when that is checked, what can never be approved, and what a refusal says.
- `repo-approval`: how the developer sees, approves, lists and takes back what a repo may do on their machine.

### Modified Capabilities

- `state-store`: an approval also says what kind of content it is for, and can be taken back.
- `sandbox-toolchain`: the refusal for `.wozka/sandbox.yaml` names the command that approves it.
- `ticket-shell`: no shell opens during a run, also not between two agent steps.

## Impact

- **Code.** New: `src/guard/`, `src/cli/approve.ts`, `src/cli/approvals.ts` and `src/cli/revoke.ts`. Changed: `src/sandbox/ticket-sandbox.ts`, `src/sandbox/locks.ts` and `src/sandbox/shell.ts`, `src/worktree/clone.ts`, `src/state/` (one step), and `src/cli.ts`.
- **The factory's folder.** The clone of a repo also keeps approved content, so that the next question can show what changed. The state store keeps only fingerprints, as before.
- **What two versions agree on.** Approvals of the previous version stay. After an update the previous version no longer opens the state store, as with every new form.
- **Developer's machine.** Nothing new outside the factory's folder. `wozka approve` fetches the base branch from GitHub.
- **Dependencies.** None.
- **Docs.** `docs/sandboxes.md`, `docs/state.md`, `docs/worktrees.md`, `docs/testing.md` and the README. The decisions and findings also go into the design docs, which are kept outside the public repo.
