# Design

## Context

- The factory's own git calls name the git data themselves (`Git` in `src/git.ts`). Archon's do not: it calls `git` by name in the worktree, at many places in its source.
- `Archon.environment()` in `src/archon.ts` builds the whole environment of a run. Its `PATH` holds only system folders, so the factory decides which `git` is found. Nothing in Archon's source calls `/usr/bin/git` by its path.
- Archon drops an inherited `GIT_DIR` before some of its calls (`withoutRepositorySelectors`), and it calls git in more than one repo. Setting `GIT_DIR` for the whole run therefore does not work.
- Archon also reads the `.git` file itself (`packages/git/src/worktree.ts`): it takes the main repo from its `gitdir:` line, and can call git there.

Tried on 23 December 2026 with macOS's git, one worktree, without Archon: a shell script named `git` that sets `GIT_DIR` and `GIT_WORK_TREE` and starts `/usr/bin/git`. In a subfolder it gave the same answers as git alone to `rev-parse` (`--show-toplevel`, `--git-common-dir`, `--absolute-git-dir`, `--show-prefix`), `status --ignore-submodules=none`, `worktree list` and `ls-files`. With a planted `.git` file, git alone ran the planted filter and the script did not.

## Goals / Non-Goals

**Goals:**
- No git call on the host during a run reads a `.git` file or folder that an agent can write.
- One place decides that, whatever Archon calls and whenever.

**Non-Goals:**
- To keep root in the sandbox from replacing the file. The check after each step stays, and still removes the sandbox.
- To protect a host step that calls `/usr/bin/git` by its path. Such a step is the developer's own and approved.

## Decisions

**1. A `git` program in a folder of the factory, first on the `PATH` of Archon.** The engine writes it for each run, into a folder of the run that no sandbox gets, with the list of the run's repos. The program finds the folder of the call from the working folder and `-C`, with links resolved, and looks it up:

| The folder is in | It does |
|---|---|
| a worktree of the ticket, the deepest one that fits | Sets `GIT_DIR` and `GIT_WORK_TREE` from the list, and starts `/usr/bin/git` |
| a clone of the ticket's repos, or Archon's launch folder | Sets `GIT_DIR`, and starts `/usr/bin/git` |
| the folder with the workflows | The same when it is a repo. Otherwise git is told not to look above it |
| anywhere else | Prints why, and ends with 128, as git does without a repo |

A repo in another folder of the worktree is so never looked at: the call is about the ticket's own repo. Rejected: to set `GIT_DIR` for the run, for the reason above; to compare the file before each call, because it can be replaced between the check and the call.

**2. `--git-dir` and `--work-tree` as arguments, and a `GIT_DIR` that is set already, are refused** unless they name what the list has. Otherwise a value that Archon took from the planted file gets past the table.

**3. A small program and not a shell script when the script is too slow.** Archon calls git many times in a run. A shell script costs a few milliseconds; the factory's own program costs more to start. The script is the first choice, and task 1.2 measures it. It gets its list from a file next to it, and no value of a call is ever read as shell code.

**4. The host steps `wozka host-step` do not change.** They use `Git` with the path of the system's git.

**5. The environment stays built in one place.** `Archon.environment()` takes the folder of the run as an optional value and puts it first on the `PATH`. Archon's commands outside a run, such as its version, keep the `PATH` they have.

## Risks / Trade-offs

- [Archon calls git in a folder that is not in the table] → Task 1.1 lists every call of a run with git's own trace before anything is built, for one repo, several repos, a triage and a retried step. A folder that belongs to the run gets a row. The refusal names the folder, so a missed one is seen.
- [A host step of a developer's workflow uses a repo of its own] → It fails with a message that says why. `docs/workflows.md` gives the way out: call the system's git by its path.
- [A new version of Archon calls git by its path] → The escape test runs with the pinned Archon at each change of the pin.
- [`GIT_DIR` changes what `git init` and `git clone` do in a worktree] → Both are refused there, with the same message.

## Migration Plan

Nothing is stored. A run that was stopped before the update and is continued after it gets the new git. To go back, install the earlier release.

## What the trials showed

**Task 1.1, every git call of a run.** On 23 December 2026 the tests of `e2e/` ran with a `git` first on Archon's `PATH` that writes down each call. In the eight files whose trace could be compared, git's own trace held the same number of calls, so none went around the `PATH`. Archon set `GIT_DIR` in none of them.

| Called from | About | The calls | Row in decision 1 |
|---|---|---|---|
| Archon's launch folder | the launch folder (`-C`) | `rev-parse --show-toplevel` | clone or launch folder |
| Archon's launch folder, once from the worktree | the clone (`--git-dir <clone>`) | `config --get core.worktree`, `worktree list --porcelain` | clone. The folder of the call does not say it, the argument does: D2 |
| Archon's launch folder | the worktree (`-C`) | `rev-parse` with `--git-dir`, `--git-common-dir`, `--show-toplevel`; `remote`; `worktree list` | worktree |
| The worktree | the same | `status` with `--ignore-submodules=none`, `rev-parse`, `hash-object`, `reflog show`, `symbolic-ref`, `config --get core.fileMode`, `ls-files` | worktree |
| The folder of a submodule, listed or not | the same | `rev-parse --show-prefix`, `rev-parse --verify HEAD^{commit}` | the deepest worktree |
| Archon's launch folder | a triage copy (`-C`) | `worktree list`, and then `config --list --name-only`, which has to succeed | a row of its own: D3 |

A step that is tried again while another works makes the same calls as any step. No call was made in the folder with the workflows. It keeps its row.

**Task 1.2, the program in use.** The four cases end as before with it: one repo, several, a triage, and a step that is tried again (`e2e/`). A call takes 12 ms and not 6, or 13 with `-C`: the median of 200 calls on one Mac with Apple silicon. To write the program takes 14 ms for each run. The nine traced test files made between 110 and 1,381 calls each, in one to several runs. The shell script stays, so decision 3 needs no other program.

## Decisions during implementation

**D1. The git that git itself starts is the factory's too (deviation).** Decision 1 puts a `git` first on Archon's `PATH`. A trial showed that this is not enough. When a repo in a folder of the worktree is in the index, for example after a host step ran `git add --all`, git starts a second git to look into that folder. It finds that second git in its own folder of programs, before the `PATH`, and a planted program then ran on the host. The run's folder now also has git's own programs, as links, without the `git` among them (`GIT_EXEC_PATH`). The second git is then the factory's, and it refuses the other repo. A developer notices that `git status` fails after such a `git add`, and says which folder was refused. Rejected: a list of git's options and commands that look into other repos, because Archon asks for one of them itself, and a list is never complete; to change `--ignore-submodules=none` in the call, because a commit looks into the folder too. Source: the spec, "SHALL NOT follow a `.git` file or folder in them". **Rare**: it needs a host step of a developer's own that adds such a folder, and an agent that is hostile. "Revert D1" removes the links, and that gap is open.

**D2. A repo that the call names is looked up by that name.** Decision 2 refuses `--git-dir` unless it names "what the list has". Archon calls `git --git-dir <clone>` from its launch folder in each run, so to compare it only with the repo of the folder would refuse every run. The program now takes the repo of the list whose git data has exactly that name. The same holds for a `GIT_DIR` that is set. A work tree has to be the one of that repo. Another way to write the same path is refused, because a link on the way can change after the check. So is a name that is no full path: `-` is how the list says that a folder has no repo, and `--git-dir=-` first got past the list to a planted repo with that name. Rejected: to look up the real path, for that reason. Source: decision 2 and task 1.1. **Always**: each run makes this call.

**D3. A folder without a repo gets no repo, whatever is in it (deviation).** Decision 1 tells git not to look above the folder with the workflows. Git still looks in the folder itself. For a triage, Archon also works in a copy of the files without a repo, and the table had no row for that. Both folders are now on the list without git data, and git is told that there is no repo (`GIT_DIR=/dev/null`). A `.git` folder in a triage copy is so not followed. Archon gets the answer it got before: no repo, with exit code 128. Rejected: git's setting for the folders above, because it does not cover the folder itself; to refuse the call, because Archon then takes the failure for another error. Source: the spec, and task 1.1. **Always** for a triage, which makes these calls each time.

**D4. More commands are refused than `init` and `clone`.** The spec says that a run's git works only on the repos of the run. Some commands make or name another repo without changing the folder. So these are refused too: `worktree` with anything but `list`, `upload-pack`, `upload-archive`, `receive-pack`, `for-each-repo`, `--recurse-submodules`, also shortened, and `--exec-path=<folder>`. A fetch from a folder on the same Mac is refused by git itself (`protocol.file.allow=never`). A fetch over the network is not touched. Archon used none of them in the traced runs. Rejected: to refuse only the two of the design, because the others reach the same repos. Source: the spec, "The engine's git knows only the repos of the run". **Not today**: no workflow of the factory uses one. A host step of a developer's own could. "Revert D4" leaves the two.

**D5. The program is in the folder of the run's workflows.** The design wants a folder of the run that no sandbox gets. That is `~/.wozka/runs/<run>/`, which the engine makes for the workflows of the run. The program is in `run-git/` in it. It goes with that folder when a run ends, fails, or is found left behind after a kill, so nothing new has to be cleaned up. Rejected: a folder beside it, which needs its own cleaning. Source: the engine's own convention.

**D6. The tests of the mark on submodules keep the system's git.** The tests of `superprojects` show that a mark in the index keeps git out of a submodule's folder, with a control without the mark. With the new program the control would pass for another reason, and would show nothing. These tests therefore give Archon the system's git. All others in that file use the run's. The mark stays: it also holds for a host step that calls `/usr/bin/git` by its path. Rejected: to drop the mark or its tests, because that takes away a protection. Source: the spec of `superproject-worktrees`.

**D7. A git that git starts for the same repo works as usual.** A review of the change found that `git stash` and `git gc` failed in a run, and that `git commit` printed a refusal. Git starts itself for parts of these commands, and names the worktree as `.`. The program compared that text with the full path. It now takes `.` for the worktree when the call is in the worktree's own folder. It also lets git clear away old worktrees in `git gc`, but only when git started that call itself. Rejected: to leave it, because a host step could then not stash or clean up, and the spec asks for the same answers as before. Source: the spec, "A run without such a change". **Common**: each `git commit` of a host step reaches it.

**D8. The program asks the system for the name of the folder.** On most Mac disks `LIBS/API` is the same folder as `libs/api`. A shell keeps the letters that were typed, so a call in `LIBS/API` first worked on the repo around the submodule, without an error. The program now starts `/bin/pwd` for the real name. This costs about 3 ms for each call, and is in the times above. The design wanted nothing but the shell before git starts. Rejected: to compare without regard to upper and lower case, because some disks do tell them apart; to compare the folders themselves and not their names, because a link that an agent made in place of a submodule's folder would then count as that folder. Source: the spec, "from each folder of the worktree". **Rare**: a host step has to write the name in other letters.

**D9. A refusal does not show the arguments.** The spec wants a message that names the folder. The first form showed the whole call, and the address of a repo can hold a token. The engine puts the output of a failed step into the error of the run. The message now shows the folder and the command, such as `git clone`. Only for `git init` it shows the arguments, because they name the folder that was meant. Rejected: to remove only what looks like a token, because that is never complete. Source: a review of the change, and the spec, which asks only for the folder. **Rare**: a host step has to use an address with a token in it.

**D10. In a factory's folder with a colon in its name, a run fails at once.** The `PATH` separates its folders with colons. In such a folder the program would not be found, and the system's git would be used without a word. The run now fails before Archon starts, with a message that names the folder. Rejected: to go on without the program, because the gap is then open. Source: the spec, "SHALL NOT follow". **Rare**: the developer has to choose such a folder.

**D11. Two older tests now wait for their condition, and one test file is split.** The full test runs showed three points that are not about git in a run. A test in `e2e/engine.test.ts` waited one second for an agent step to start, and failed on a busy Mac, also on the commit before this change. It now waits until the step has started. A test in `test/worktree.test.ts` failed when a checkout went over the end of a second. It now sets the time of the file itself. The longer smoke test took `test/update.test.ts` over the limit of four minutes, so its tests with a sandbox are now in `test/update-sandbox.test.ts`. Rejected: to run these tests again until they pass. Source: the rules in `docs/testing.md`. **Common** for the first on a busy Mac, **Rare** for the second.

**D12. The scenario "the engine follows the file itself" says what each call does.** It said that a call in a planted repo in the worktree fails. Only a call that names that repo does. A call from its folder works on the ticket's own repo, as in any other folder of the worktree, and nothing of the planted repo runs. The maintainer decided on 23 December 2026 to change the scenario and not the code. The test is "the .git file names it as the main repo, and Archon calls git there" in `test/engine-git.test.ts`.
