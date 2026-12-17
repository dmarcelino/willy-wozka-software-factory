# Design

## Context

See `proposal.md` for the motivation and the scope. What exists today:

| Part | State |
|---|---|
| `src/state/approvals.ts` | `approve` and `isApproved` by repo and SHA-256. Used for `.wozka/sandbox.yaml`. No command calls `approve` |
| `src/sandbox/ticket-sandbox.ts` | `openTicket` begins every run, `openTriage` every triage. After each step the sandbox is stopped and the `.git` file checked (`settle`) |
| `src/sandbox/locks.ts` | Two locks per ticket, held for one step. Between two steps of a run nothing is held, so a shell can open |
| `src/worktree/` | The factory's bare clone per repo, without the address of a server, and one worktree per ticket |
| `src/archon.ts` | Starts Archon from an empty folder of the factory, with an environment built from nothing |
| Runs of tickets | Nothing starts one yet (piece 12). Tests and the smoke test do |

Facts that shape the approach. "Run" was tried on 17 December 2026 on one Mac, with the factory's Archon (commit `3ff489a9`), in repos made for it, with steps on the host only. "Source" was read in Archon at that commit. All runs were in place (`--cwd <folder> --no-worktree`) and not detached, unless it says so.

**What takes effect**

| Fact | Basis |
|---|---|
| **The repo's `.archon/config.yaml` counts also when the workflow comes from the factory** (`--workflow-source`). Its `env` reached a step on the host, and `BASH_ENV` in it ran a script of the repo there | Run |
| **A `config.yaml` written during a run** was not seen by a later step of that run, but it was by a workflow that the run started as a child | Run |
| `worktree.postCreate` did not run in a run in place | Run. In spike 2 it ran, where Archon made the worktree itself |
| A run in place reads the folder as it is on disk. It does not read the base branch, which Archon does only for worktrees it makes | Source |
| The settings can name the program that is started as Claude Code, but the one the factory names (`CLAUDE_BIN_PATH`) was started | Source and Run |
| With a workflow of the same name in both places, the one of `--workflow-source` ran. Without that option, the repo's ran | Run |
| `.archon/.env` had no effect. In a detached run it did: its variable reached a step on the host | Run |
| An `.env` in the root that names `ARCHON_HOME` had no effect | Run |

**What Archon takes for the folder**

| Fact | Basis |
|---|---|
| Links are followed: `.archon` as a link, and a workflow that is a link | Run |
| `.Archon/Config.yaml` and `.Archon/Workflows/` are used on a Mac | Run |
| A valid `archon-plugin.json` in the root makes folders in the root a source of workflows, outside `.archon/`. With `--workflow-source` they were not used, also not by a child workflow | Run |
| `commands.folder` in the settings can name a folder outside `.archon/`. What is in it are prompts for agent steps | Run, and Source for what they are |
| Archon left `.archon/` as it was and wrote its artifacts elsewhere | Run, with a workflow of one step |

**Git**

| Fact | Basis |
|---|---|
| Writing only the files under `.archon/` from a commit gives the same bytes as a worktree of it, with rules for Windows line endings and with `ident` | Run, git 2.54.0 |
| A ref can point to a tree. The tree survives `git gc --prune=now`, and a fetch and `git fsck` work beside it | Run |

## Goals / Non-Goals

**Goals:**

- A caller cannot forget the check: it is inside the calls that begin a run and end a step.
- What the developer approves is what they saw, by the way it is built and not by a second comparison.
- When Archon changes what it reads from a repo, a test fails before a release with that Archon is made.

**Non-Goals:**

- Judging content. The factory does not look for dangerous settings, because a search that misses one would be worse than none.
- Protection from a program that already runs as the developer. It can write to the state store, and to anything else the factory has.
- Making an approved repo safe. An approved workflow with a step on the host may start whatever is in the worktree, which an agent can change.

## Decisions

### 1. What is covered, and what protects the rest

The guard covers `.archon/` and, as before, `.wozka/sandbox.yaml`. Finding 11 asks for every file of a repo that a program on the host reads:

| File | What protects the host |
|---|---|
| `.archon/**` | The guard |
| `.wozka/sandbox.yaml` | Approved by its SHA-256, base branch only (piece 7) |
| `.git` | Checked and restored after each step (piece 7) |
| `.gitattributes`, `.lfsconfig` | The factory's git knows no filter or address a repo names (piece 6) |
| `archon-plugin.json` | `--workflow-source`, which every run of a ticket has to get (piece 12). See decision 8 |
| A folder that `commands.folder` names | The setting is approved. The files are prompts, and agents run in the sandbox, where they can read any file anyway |
| `.env` in the root | Runs are not detached, and start from the factory's own folder |
| `.claude/settings.json` and other files for Claude Code | Claude Code runs in the sandbox, and no answer from there runs on the host (piece 7) |
| Version files and `package.json` on the base branch | Read as data. A version is checked against a fixed form (piece 7) |
| What an approved host step of the repo starts | Nothing. The developer is told (decision 6) |

- **Alternative: take `.archon/` out of the worktree** unless it is approved. Archon would find nothing, and no repo would be refused. But git would show the files as deleted, an agent could write new ones, and the requirement asks for a refusal.
- **Alternative: share `.archon/` with the sandbox for reading only.** An agent with root can mount the worktree a second time, as it can for the `.git` file. It would also stop tickets about a repo's workflows.

### 2. One fingerprint for a folder

`src/guard/content.ts` reads the `.archon/` in a folder and returns its files, or what is wrong with it:

1. It lists the root of the folder. When `lstat` finds `.archon` but the list has no such name, the disk took another spelling for it: refused. Asking the disk is safer than a rule for names.
2. It walks through the folder with `lstat`, and follows nothing. A link, a special file and a folder too large end the walk with a refusal. Files are opened with `O_NOFOLLOW` after that check, so a named pipe is never opened.
3. The fingerprint is the SHA-256 of a text with one entry per file, in the order of the bytes of their names: the length of the name, the name, whether it is executable, the size, and the SHA-256 of the content. The text begins with the name and number of its form.

Folders without files do not count, because git does not know them.

For the base branch, the files under `.archon/` are written from the fetched commit to a scratch folder in `tmp/`, by the clone's own git, and read by the same function. Names in the commit whose first part is `.archon` in another spelling, compared without case and after Unicode normalization (NFKC), are refused before that. So are submodules. When the folder has files in LFS, they are downloaded as for a worktree: `fetchLfs` gets an option for a path.

- **Alternative: the ids of git's objects.** The worktree's files would have to go back through the filters, and an agent controls the rules for those. `SHA-1` is also weaker than what the state store takes.
- **Alternative: an approval per file.** Then a file could move to a place where it means something else.

### 3. Kinds of approvals in the state store

A new step makes the table `repo_approval (repo, kind, content, approved_at)` with all but the date as key, and copies the rows of `approval` as the kind `sandbox`, because nothing else was ever recorded. The old table is dropped. Kinds are `archon` and `sandbox`. `src/state/approvals.ts` gets the kind as an argument, and `approvalsOf` and `revoke`.

Without a kind, a file of one sort could be made with the content that the fingerprint of the other is computed from. That does not work today, since `.wozka/sandbox.yaml` has to be valid, but it should not rest on that.

### 4. Where the check is

`src/guard/guard.ts` has one function that compares places with the approvals and throws a `NotApproved`. It is called in four places, all in `src/sandbox/ticket-sandbox.ts`:

| When | What |
|---|---|
| `openTicket`, after the worktree is there and the base branch is fetched, before the sandbox starts | Base branch, worktree and `.wozka/sandbox.yaml`, reported together |
| `openTriage`, before the copy is made | Base branch and `.wozka/sandbox.yaml`. The copy cannot be written to by an agent |
| `inSandbox`, after `settle` | Worktree. This covers every agent step, and the start and test of the sandbox in `openTicket` |
| `updateTicket`, after the merge | Worktree |

In `inSandbox` a failed check makes the step fail, as a changed `.git` file does, but the sandbox stays: changing `.archon/` can be what the ticket asks for. After a shell the result is only shown, because no run is active then and the next one checks.

`needsFor` keeps its own check of `.wozka/sandbox.yaml`. Another ticket can have fetched a newer base branch in between.

A triage does not use `.wozka/sandbox.yaml`. It is in the report all the same, so that the developer is asked once and not again at the build. It alone does not stop a triage.

- **Alternative: a check that the caller makes.** Piece 12 would have to know about it, and so would every later caller.
- **Alternative: checking only at the start,** as the requirement says. The second fact in the table shows why that is not enough.

### 5. A run holds the ticket

`duringRun(options, ticket, wanted, work)` takes a third lock of the ticket, `active`, calls `openTicket`, and lets `work` run Archon. It gives the lock back when `work` has ended. Piece 12 runs Archon inside it.

- The lock is separate from the two others, because the agent steps of the run are processes of their own that take those.
- A second run is refused at once and does not wait. Two runs of one ticket at a time are a mistake of the caller.
- `wozka shell` looks at `active` in the same places where it looks for a waiting step today: before it opens, and after it has the sandbox.
- `wozka approve <ticket>` takes `active`, `run` and `sandbox` without waiting, or refuses.

The operating system drops the lock when its process ends. If that process is killed and its Archon goes on, the lock is gone too. Piece 12 has to end Archon with it.

Two steps at the same moment stay a gap: while an agent step runs, a child workflow that starts beside it can read what the agent writes before the check. No lock can prevent that, since Archon decides. The factory's workflows must not have an agent step and a child workflow side by side (see "For later pieces").

- **Alternative: keep the sandbox locks for the whole run.** The agent steps of that run would wait for it forever.
- **Alternative: let shells open between steps and check after them.** The change is there before the check, and Archon can read it at any moment.

### 6. Asking for approval

`wozka approve <what>` tells a repo from a ticket by its form: a repo is `github.com/<owner>/<name>`, and a ticket has a key behind that, or is a key alone.

1. Without a terminal on both standard input and output it refuses.
2. It gets the latest base branch. For a ticket it also takes the three locks, stops the sandbox and checks the `.git` file with `settle`, and reads the worktree.
3. It keeps what it read as a git tree in the clone (decision 7), and gives the locks back. **From here on it works only with that tree.** What is shown, what the fingerprint is computed from and what is approved are the same bytes, so a change during the reading cannot slip in.
4. It shows, per kind and place: the files, then the changes or the whole content, then the list of files again. When the base branch and the worktree have the same content it appears once.
5. It prints one paragraph about what an approval allows, and asks for `yes`.

About `.archon/` that paragraph says: these files can start programs on this Mac with your rights, outside the sandbox. Programs elsewhere in the repo that they start are not checked, and an agent can change them. Before it come `config.yaml`, `workflows/` and `scripts/`, then the rest. The order follows from the place and not from what is in a file.

`.wozka/sandbox.yaml` is shown with `describeExtras`, which puts full access first, and as text.

Text goes through one function that replaces control characters other than line breaks and tabs, characters that change the direction of text, and invisible ones by their code, such as `\u{202e}`. A file with a zero byte, or that is not UTF-8, is named with its size and SHA-256.

- **Alternative: an option such as `--yes`,** for scripts. Every program of the developer could use it, an agent outside the sandbox among them. A program can also start the command in a terminal of its own, so the question is a hurdle and not a proof. `docs/sandboxes.md` says so.
- **Alternative: a system dialog.** Harder to imitate, but it cannot show a diff. The requirements allow both. It can come with the MCP server.
- **Alternative: signing approvals with a key in the keychain** (finding 11). The factory's program is not signed by Apple, so the keychain cannot tell it from another program of the developer, which could then read the key as well. This is how the keychain is used through `security`, and was not tried for this design. It would add a key to look after and stop nobody who can already write to the store.

### 7. Showing what changed

Approved content is kept in the factory's clone of the repo, as a tree under `refs/wozka/approved/<kind>/<fingerprint>`. The state store may hold no content of a repo, and the clone has it already. Content that is shown and not approved has no ref, and git removes it in time.

The last approval is the latest of that repo and kind that is in the store and has its ref. `git diff` compares the two trees, with `--no-ext-diff`, `--no-textconv`, `--no-renames`, `--no-color` and `--text`. With `--text`, a rule in the repo cannot make git leave out a file as binary. `wozka revoke` removes the refs too. Without a ref everything is shown.

The trees are written with `git hash-object --no-filters` and an index of their own, so no rule of the repo changes the bytes.

- **Alternative: copies in a folder of the factory.** The same content, with its own cleaning up and its own program for the comparison.

### 8. Workflows of a repo

Approving `.archon/` is also the consent to use the workflows in it: the requirements let the developer switch them on per repo and ask again on each change, which is what the approval does. Nothing uses them yet.

Every run of a ticket has to get `--workflow-source`, which is up to piece 12. The runs in today's tests do not have it. Without it, Archon takes workflows from the worktree, and with an `archon-plugin.json` also from outside `.archon/`. For an approved workflow of a repo, the source can be the kept tree (decision 7), written to a folder of the factory. Then not even a change during the run could reach it. Pieces 12 and 14 decide that.

### 9. Tests that hold Archon to the facts

`e2e/repo-guard.test.ts` runs the real Archon on the planted files of the tables above. Each test has two halves: without the guard the planted file takes effect, with it the run does not start. The facts that the design relies on as harmless are tests too: an `.env` in the root, an `archon-plugin.json` beside `--workflow-source`, and a base branch with other settings than the worktree. They fail when a new Archon behaves in another way.

No check is added to the smoke test. It is for what differs between machines. Here that is how the disk treats names, and the guard asks the disk each time. A git that writes files in another way than expected leads to a second question, not to a run.

## Risks / Trade-offs

- **[A developer who is asked often approves without reading]** → Only a change is shown, and only for files that can act on the host. A repo without `.archon/` is never asked about. The risk stays.
- **[An approved host step starts a script that an agent changed]** → The command says so each time. The factory's own workflows do not depend on files of the repo. Finding 2 asks for the same of every host step.
- **[A new file of the repo takes effect in a later Archon]** → The tests of decision 9 catch changes to what is known. A new kind of file has to be looked for in Archon's changes when it is pinned again. `docs/testing.md` gets that as a step.
- **[A repo with a link in `.archon/` cannot be used]** → The refusal names the link. Files can take its place.
- **[A change on the base branch stops every ticket of that repo]** → Intended. Nothing is lost: tickets go on after the approval.
- **[An approval from one ticket counts for the whole repo]** → The content is the same wherever it is. The command says it.
- **[A file that macOS adds, such as `.DS_Store`, leads to a refusal]** → The refusal names the file, which can be deleted. Leaving out names would open a way past the check.
- **[The clone grows with approved content]** → At most 10 MB per approval, and git keeps equal files once.

## Migration Plan

The step in the state store runs at the first use after an update, as every step does. Approvals for `.wozka/sandbox.yaml` stay. No command could give one yet, so only those made by hand exist. Going back to the previous version works until then, as `docs/state.md` describes.

### For later pieces

| Piece | What to know |
|---|---|
| 9 | Pushing must name its refs. Those under `refs/wozka/` stay on this machine |
| 10 | `NotApproved` has the repo, the ticket, the places with their files, and the command. How a ticket shows it is open (requirements, section 13, item 15) |
| 12 | Run Archon inside `duringRun`, with `--workflow-source`, never with `--detach`, and end it when the factory's process ends |
| 12, 14 | No agent step and child workflow side by side in one worktree |
| 12, 14 | An `mcp:` file that a workflow names is read from the folder of the run. Name none there |
| 14 | Approved workflows of a repo can run from the kept tree instead of the worktree |

## Decisions during implementation

- **The choices in `proposal.md` are built as written.** The maintainer started the implementation after they were listed for confirmation, and did not comment on them one by one.
- **`duringRun` checks the worktree once more when the run has ended**, and throws the `NotApproved` itself. A trial with the real Archon showed that it does not pass on what a failed agent step says: the run only reports that the stream ended. Without this, nobody would see which file it was, or the command.
- **A limit that the design did not name: `trigger_rule: all_done`.** A step with that rule also runs after a failed one. A child workflow with it read the settings an agent had written, although the check had failed the step. A test in `e2e/repo-guard.test.ts` shows it. The run is still refused at its end. The factory's workflows must not have such a child workflow, which is a rule for pieces 12 and 14 and is in `docs/sandboxes.md`.
- **More that cannot be approved:** a file or folder named `.git` inside `.archon/`, because git cannot keep it to show it later, a file that cannot be read, and more than 1,000 folders. All three are content that the factory "cannot check or show".
- **A `.wozka/sandbox.yaml` that cannot be used is part of the refusal**, beside what else is missing, and no longer an error of its own.
- **LFS is asked for only when a file in `.archon/` is a pointer.** A triage then still needs no git-lfs in a repo that uses LFS elsewhere.
- **A refusal names the files that changed since the last approval** when that can still be compared, and all of them otherwise.
- **The trial by hand used no new public repo**, because making one publishes something, and nobody had asked for that. Instead, on 17 December 2026: the compiled release approved, compared and revoked the `.archon/` of a public repo that exists already (Archon's own, 35,800 lines, with another branch in the place of a change). Compiled programs from the tests went through refusal, approval, a change on the base branch, its diff and revoking, with a local repo made for it and one real sandbox.
- **There is no pager.** All of a large folder goes to the terminal at once, with the list of files and the question at the end. The specs ask for no more.
- **Whether a changed file is text is decided with git's id of its content.** Comparing lengths, as first written, took some broken UTF-8 for text.
- **`wozka approve <ticket>` does not hold `active`**, as decision 5 says, but only looks at it, before and after it takes the two other locks. With `active` held, a run that began at that moment was refused because of a run that did not exist. Now it waits, because it needs the other two to open the ticket.
- **Found in a code review after the first version, fixed, each with a test:**
  - Files of the base branch that were gone before they were read counted as "nothing to approve". `wozka update` can cause that, because it empties `tmp/`. The check now fails and says to try again. The update still empties the folder.
  - A `yes` that was typed before the question was taken as its answer.
  - An unknown setting in `.wozka/sandbox.yaml` could put lines of its own into a refusal.
  - A folder that cannot be entered, or a path that is too long, gave an error that was no refusal.
  - A changed `.git` file that no step had noticed was restored at the end of a run without an error.
  - A name with a decomposed accent, as Linux can commit it, could not be checked on a Mac.
