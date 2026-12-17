# Tasks

## 1. Git

- [x] 1.1 Write `src/git.ts` with the settings of decision 1 and move the callers of `git` and `initRepo` over from `src/layout.ts`. Done when the existing tests pass, and tests show that a hooks folder, a credential helper and another address for GitHub in the user's settings have no effect, that `GIT_DIR` and `GIT_SSH_COMMAND` in the shell have none, that `ext::` and `file://` addresses are refused by default without anything being run, and that a repo that asks for a sign-in (a local HTTP server that answers 401) fails without waiting
- [x] 1.2 Add the gentler stop to `src/exec.ts` and use it for git. Done when tests show that a program that ends on SIGTERM can clean up, that one that ignores it is killed 5 seconds later, and that all other callers behave as before
- [x] 1.3 Add the test that no other file in `src/` starts git or `git-lfs`. Done when it fails with the name of the file after adding such a call, and passes without it
- [x] 1.4 Give Archon the same settings in `src/archon.ts`. Done when a test with the stand-in shows the variables, a settings file of Archon that names one of them is refused, and an end-to-end test with the real Archon shows that a host step that commits runs neither a hook from the user's settings nor a monitor from the repo's configuration, with a control that both run without the settings
- [x] 1.5 Find `git-lfs` and give every git call for a repo the settings of decision 2. Have the CI workflow make sure that `git-lfs` is there. Tests that need it are skipped and reported without it, but fail in CI. Done when tests with the real `git-lfs` and a small LFS server cover every scenario of "Git LFS is the one helper", each with a control that shows that the planted address or program is used without the factory's settings, and show that the clone gets no hooks and that a path with a space works

## 2. Clones

- [x] 2.1 Add `repos` and `worktrees` to `src/layout.ts` and the function that turns a repo, tracker or key into a folder (decision 3). Done when tests cover `..`, an empty part, a leading `-` or `.`, a slash in a key, upper and lower case, and a host other than `github.com` for a repo
- [x] 2.2 Add the lock that is waited for to `src/lock.ts` (decision 5). Done when tests show that two tasks in one process and two processes take turns, that waiting ends at the time limit with a message that names the repo, and that a killed holder blocks nobody
- [x] 2.3 Turn a key and a title into a branch name (decision 3). Done when tests cover every scenario of "The branch of a new worktree" that is about the name, titles of exactly 50 and 51 characters, one long word, a title of hyphens only, one with a line break, `..`, `@{` and a leading `-`, and show that every result passes `git check-ref-format --branch`
- [x] 2.4 Make and fetch clones in `src/worktree/` (decision 4), including the default branch. Done when tests cover every scenario of "The factory's own clone" and "The base branch", a default branch that was renamed between two fetches, and that no address is stored in the clone's configuration
- [x] 2.5 Download the LFS files of a commit into the clone, and find out whether it uses LFS (decision 2). Done when tests cover a `.gitattributes` file in a subfolder, a repo without LFS, a missing `git-lfs`, a file that is missing on the server, a server that cannot be reached, and that a second worktree of the same commit causes no request for a file

## 3. Worktrees

- [x] 3.1 Add the step and `src/state/worktrees.ts` (decision 6), and its line in `docs/state.md`, where the sentence that nothing uses the store changes too. Done when tests show that a store of the previous form keeps what it holds, that a ticket gets no second worktree, that two tickets cannot have the same branch of a repo, and that an unknown state in the file is an error
- [x] 3.2 Write `ensureWorktree` (decision 7). Done when tests cover every scenario of "One worktree per ticket", "The branch of a new worktree", "A branch of an unknown earlier attempt is not reused", "Real files for Git LFS" except the one about an update, "Starting from an existing branch" and "What the factory does not know is left alone", with two real processes that ask for the same ticket, and six that ask for different tickets of one repo
- [x] 3.3 Finish or undo an interrupted creation. Done when a test kills a process at each step of creating, and the next call returns a complete worktree each time

## 4. Update and removal

- [x] 4.1 Write `updateWorktree` (decision 7). Done when tests cover every scenario of "Brought up to date by a merge" and "A conflict changes nothing", a conflict between a deleted and a changed file, file names with spaces and other characters, a comparison of all files before and after a conflict, an LFS file changed on the base branch, one changed on both sides, and one that cannot be downloaded
- [x] 4.2 Finish an interrupted update. Done when a test kills a process at each step of updating, also with only part of the files written, and `ensureWorktree` then returns a worktree with either the old or the complete new state and with all commits of the ticket
- [x] 4.3 Write `removeWorktree` (decision 7). Done when tests cover every scenario of "Removed at the end", two worktrees of one repo whose folders have the same last part, a missing folder, and a process that is killed at each step
- [x] 4.4 Test links and planted files. Done when tests cover every scenario of "Nothing is written or deleted outside the worktree" and "Git does not trust the worktree", each with a control that shows that the planted program or link works without the protection

## 5. Smoke test and docs

- [x] 5.1 Add the check `host git` (decision 9). Done when tests show that it passes, that it fails when one of the factory's settings is left out, and that it fails when plain git runs nothing that was planted
- [x] 5.2 Add the check `Git LFS` and the option `--git-lfs`, passed on in `src/transition.ts` (decision 9). Done when tests show that it passes, that it fails when the address or the filter is left out of the factory's settings, that it is left out without a warning when there is no `git-lfs`, and that an update passes the path on
- [x] 5.3 Describe both checks in `docs/smoke-test.md`, with `--git-lfs` under "What two versions agree on", and in `docs/testing.md` that an escape test for a program on the host needs no sandbox and which unit tests are skipped without `git-lfs`. Done when both docs name the checks, and the example there still passes as written
- [x] 5.4 Write `docs/worktrees.md`: the folders, branch names, Git LFS, the three calls and what a caller has to do after each result, stopping the sandbox first, why the clone has no remote address, and how to look at a worktree safely. Done when its example runs as written in a test
- [x] 5.5 Record the decisions of `proposal.md` and the result of the runs in place in `docs/factory/`: `requirements.md` sections 7, 10 ("Git LFS needs an explicit allow") and 13, `configuration.md` section 4 and `build-plan.md`. Done when no passage there still calls them open or unverified. These files are not in the public repo, so they are not part of a commit

## 6. Integration check

- [x] 6.1 Add end-to-end tests with the real Archon for every scenario of "Runs can start in the worktree", and for two runs at the same time in two worktrees of one repo. Done when they pass, and when a control shows that a remote address in the clone makes the later ticket fail. If the control does not fail with a newer Archon, decision 4 can be looked at again
- [x] 6.2 Run the type check, the unit tests and the end-to-end tests on a compiled build. Done when all pass, and an update between two real builds reports the checks `host git` and `Git LFS` as passed
- [x] 6.3 Fetch two small public repos from GitHub once by hand, one of them with LFS files: create, update and remove a worktree. Done when all three work for both and the LFS files are real, since every other test uses local repos and a local LFS server
- [x] 6.4 Run the sandbox suite on the same build. Done when it passes, or when the summary says that it did not run and why
