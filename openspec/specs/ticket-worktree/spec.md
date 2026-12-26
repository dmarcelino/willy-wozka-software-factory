# ticket-worktree Specification

## Purpose

Defines the factory's own copy of each repo and the one worktree each ticket gets in it: where it starts, how it is brought up to date, and how it ends.

## Requirements

### Requirement: The factory's own clone
The factory SHALL keep one clone of each repo it works on, in its own folder, and SHALL make all worktrees of that repo from it. It SHALL NOT use or change a checkout of the developer.

#### Scenario: First ticket of a repo
- **WHEN** a worktree is asked for in a repo the factory has no clone of
- **THEN** the factory makes the clone first

#### Scenario: Interrupted while cloning
- **WHEN** the factory is stopped while it makes a clone
- **THEN** the next attempt completes it

### Requirement: The base branch
The base branch SHALL be the repo's default branch, unless the caller names another. The factory SHALL fetch its latest commit each time it creates or updates a worktree.

#### Scenario: No base branch named
- **WHEN** a worktree is created and the caller names no base branch
- **THEN** it starts from the latest commit of the branch that is the default on GitHub at that moment

#### Scenario: The default branch is not wanted
- **WHEN** the caller names `develop` as the base branch
- **THEN** the worktree starts from the latest commit of `develop`, and later updates use `develop` too

#### Scenario: The base branch does not exist
- **WHEN** the caller names a base branch the repo does not have
- **THEN** the call fails and names it, and no worktree is made

### Requirement: One worktree per ticket
A ticket SHALL have at most one worktree of each of its repos, the first in a folder that follows from its tracker and key and those of a superproject's submodules inside it, each with a branch of its own that is checked out in no other worktree. Asking again SHALL return the same worktree with everything in it.

#### Scenario: Asked for again
- **WHEN** a worktree is asked for a ticket that has one, with changes that are not committed
- **THEN** the same folder and branch are returned and the changes are still there

#### Scenario: Two processes ask at the same moment
- **WHEN** two processes ask for the worktree of the same ticket at the same moment
- **THEN** both get the same one

#### Scenario: The same number in two repos
- **WHEN** ticket 12 of two repos is worked on
- **THEN** each has its own folder

#### Scenario: A name that would leave the folder
- **WHEN** a repo, tracker or key holds `..` or another part that is not a plain name
- **THEN** the call is refused and nothing is made

#### Scenario: A superproject
- **WHEN** a worktree is asked for ticket 12 of a superproject with two listed submodules
- **THEN** one folder is returned, with the superproject's worktree and the two others in the submodules' folders

### Requirement: The branch of a new worktree
A worktree that starts from the base branch SHALL get the branch `wozka/<key>-<title>`. The title is the ticket's title at that moment, reduced to lower-case letters, digits and single hyphens and cut to at most 50 characters, at the end of a word where possible. The branch SHALL keep its name when the title changes later.

#### Scenario: A GitHub issue
- **WHEN** a worktree is made for issue 12 with the title "Worktree manager"
- **THEN** its branch is `wozka/12-worktree-manager`

#### Scenario: A Jira ticket
- **WHEN** a worktree is made for `PLAT-7` with the title "Café: prices (incl. VAT) are wrong!"
- **THEN** its branch is `wozka/PLAT-7-cafe-prices-incl-vat-are-wrong`

#### Scenario: A title without usable characters
- **WHEN** nothing is left of the title, for example because it is written in another script
- **THEN** the branch is `wozka/<key>`

#### Scenario: The title is changed
- **WHEN** the title of a ticket changes after its worktree was made, and the worktree is asked for again
- **THEN** the same worktree is returned, on the branch it had

### Requirement: A branch of an unknown earlier attempt is not reused
The factory SHALL refuse to make a new branch for a ticket when the repo or the clone already has a branch `wozka/<key>` or one that starts with `wozka/<key>-`, whatever title follows.

#### Scenario: The branch is already on GitHub
- **WHEN** a worktree is asked for ticket 12, now called "Worktrees", and GitHub has a branch `wozka/12-worktree-manager` that this factory has no record of
- **THEN** the call fails and names that branch, and the branch is unchanged

#### Scenario: A longer key
- **WHEN** a worktree is asked for ticket 12, and GitHub has the branch `wozka/123-checkout`
- **THEN** the worktree is made

### Requirement: Starting from an existing branch
When the caller names a branch of the repo, the worktree SHALL start from the latest commit of that branch and SHALL be on a branch of that name. When the caller names a pull request whose branch is in another repo, the worktree SHALL start from the pull request's head as the repo itself offers it, on a local branch the factory names for the pull request, and nothing of it SHALL be pushed.

#### Scenario: An existing pull request
- **WHEN** a ticket is a pull request whose branch is `deps/update-lodash`
- **THEN** its worktree holds the latest commit of `deps/update-lodash` and is on a branch of that name

#### Scenario: The branch is the base branch
- **WHEN** the named branch is the base branch itself
- **THEN** the call is refused

#### Scenario: Another ticket has the branch
- **WHEN** the worktree of another ticket is on that branch
- **THEN** the call fails and names the other ticket

#### Scenario: A pull request from a fork
- **WHEN** a ticket is pull request 52, whose branch `patch-1` is in a fork
- **THEN** its worktree holds the head commit of pull request 52, on the branch `wozka/pr-52`, and the repo's own branches are not touched

#### Scenario: Escape: a fork's branch named like one of the repo
- **WHEN** a fork's pull request has the branch `release`, and the repo has a branch `release` too
- **THEN** the worktree holds the fork's head commit, and a push for that ticket is refused
- **AND** control: a pull request from the repo's own branch `release` is pushed to `release`

### Requirement: Real files for Git LFS
In a repo that uses Git LFS, the worktree SHALL hold the real content of the LFS files, after it is made and after each update. When that content cannot be provided, the call SHALL fail, name the reason and leave no worktree with pointers in place of files. An update that fails for this reason SHALL change nothing.

#### Scenario: A repo that uses LFS
- **WHEN** a worktree is made in a repo whose `.gitattributes` gives `*.bin` to LFS
- **THEN** its `.bin` files hold the real content, and git reports no changes

#### Scenario: The repo excludes LFS files
- **WHEN** the `.lfsconfig` file of the repo excludes some LFS files from being downloaded
- **THEN** the worktree holds their real content too

#### Scenario: git-lfs is not installed
- **WHEN** a worktree is asked for in such a repo and the machine has no `git-lfs`
- **THEN** the call fails and says that this repo needs it and how to install it

#### Scenario: A repo without LFS
- **WHEN** a worktree is made in a repo that does not use LFS, on a machine without `git-lfs`
- **THEN** the worktree is made without a warning

#### Scenario: A file is missing on the server
- **WHEN** an update brings in an LFS file that cannot be downloaded
- **THEN** the update fails and names the file or the error of the server, and the worktree is as it was

### Requirement: Brought up to date by a merge
On request the factory SHALL merge the latest commit of the base branch into the ticket's branch, and SHALL tell the caller whether anything changed. Existing commits SHALL stay as they are. The caller names the author of the merge commit.

#### Scenario: The base branch has moved
- **WHEN** the base branch has new commits that do not conflict
- **THEN** the worktree holds both the ticket's changes and those commits
- **AND** every commit the ticket's branch had is still in it, so that it can be pushed without force

#### Scenario: Nothing new
- **WHEN** the ticket's branch holds the latest commit of the base branch already
- **THEN** nothing changes, and the caller is told so

#### Scenario: Changes that are not committed
- **WHEN** the worktree holds changed or new files that are not committed and not ignored
- **THEN** the update is refused and nothing changes

#### Scenario: Text for a host step
- **WHEN** the only files that are not committed are in `.wozka/out/`
- **THEN** the update is made, and those files are unchanged

### Requirement: A conflict changes nothing
When the base branch conflicts with the ticket's branch, the factory SHALL leave the worktree and its branch exactly as they were and SHALL return the names of the conflicting files, unless the caller asked for a conflict to be left for an agent.

#### Scenario: Both changed the same line
- **WHEN** the ticket and the base branch changed the same line of `src/cart.ts`
- **THEN** the caller gets `src/cart.ts` as the conflicting file
- **AND** no file in the worktree has changed, and none holds conflict markers

### Requirement: Nothing is written or deleted outside the worktree
Creating, updating or removing a worktree SHALL NOT change a file outside it and the factory's own git data, nor the rights of one, whatever links the worktree holds.

#### Scenario: A link in the way of an update
- **WHEN** the worktree holds a link to a folder elsewhere, and the base branch adds a file at a path through that link
- **THEN** the folder elsewhere is unchanged

#### Scenario: A link when the worktree is removed
- **WHEN** a worktree that holds a link to a folder elsewhere is removed
- **THEN** the link is gone and the folder elsewhere is unchanged

#### Scenario: Escape: a link in a folder that nobody may write to
- **WHEN** an agent leaves a folder that is closed for writing, with a link in it to a folder elsewhere that is closed too, and the worktree is removed
- **THEN** the worktree is gone, and the folder elsewhere has the same content and the same rights
- **AND** control: a recursive change of rights that follows links changes those of the folder elsewhere

### Requirement: Removed at the end
On request the factory SHALL remove a ticket's worktree, its branch in the clone and the record of it, also when it holds work that is not committed or pushed. It SHALL NOT delete anything on GitHub. Removing one that is not there SHALL succeed.

#### Scenario: The pull request was merged
- **WHEN** the worktree of a ticket is removed
- **THEN** its folder and its local branch are gone
- **AND** the clone and the worktrees of other tickets are unchanged

#### Scenario: The ticket is picked up again
- **WHEN** a worktree is asked for a ticket whose worktree was removed, and its branch is not on GitHub
- **THEN** a new one is made from the latest base branch

### Requirement: Interrupted steps are completed
When the factory is stopped while it creates, updates or removes a worktree, the next call for that ticket SHALL finish or undo that step first. Committed and uncommitted work from before the step SHALL not be lost, except when removing.

#### Scenario: Stopped while creating
- **WHEN** the factory is killed while it creates a worktree, and the worktree is asked for again
- **THEN** a complete worktree is returned

#### Scenario: Stopped while updating
- **WHEN** the factory is killed while an update changes the files, and the worktree is asked for again
- **THEN** the worktree holds the complete update and the ticket's own commits

#### Scenario: Stopped while removing
- **WHEN** the factory is killed while it removes a worktree
- **THEN** asking for the worktree is refused until the removal was repeated and completed

### Requirement: What the factory does not know is left alone
The factory SHALL NOT delete or take over a folder in the place of a worktree that it has no record of. It SHALL NOT silently replace a worktree it has a record of.

#### Scenario: The state was lost
- **WHEN** the factory's state is gone and a worktree is asked for a ticket whose old folder is still there
- **THEN** the call fails, names the folder, and the folder is unchanged

#### Scenario: The folder was deleted
- **WHEN** somebody deleted the folder of a recorded worktree
- **THEN** asking for it fails and names the folder, and no new one is made in its place

### Requirement: Tickets of one repo do not disturb each other
Several processes SHALL be able to create, update and remove worktrees of the same repo at the same time. A call that has to wait for another SHALL wait a limited time and SHALL then fail without having changed anything.

#### Scenario: Several at once
- **WHEN** worktrees for six tickets of one repo are asked for at the same moment
- **THEN** all six are made

#### Scenario: Another repo
- **WHEN** a large repo is being cloned
- **THEN** a worktree of another repo can be made in the meantime

### Requirement: Runs can start in the worktree
The factory's Archon SHALL be able to run a workflow in place in a ticket's worktree, several times in a row, at the same time as runs in other worktrees of the repo, and after worktrees of earlier tickets were removed.

#### Scenario: Two runs of one ticket
- **WHEN** two runs of a ticket follow each other
- **THEN** the second works in the same folder and sees the files the first left

#### Scenario: A later ticket
- **WHEN** the worktree of the first ticket of a repo was removed and a run starts for a later ticket
- **THEN** that run completes in its own worktree

### Requirement: A conflict left for an agent
When the caller asks for it, a merge with a conflict SHALL leave the merged files in the worktree, with conflict markers in each conflicting text file, and SHALL record that the merge waits, with the base commit and the conflicting files. The branch SHALL keep its last commit until the merge is committed.

#### Scenario: Both changed the same line
- **WHEN** the caller asks for a conflict to be left, and both changed the same line of `src/cart.ts`
- **THEN** `src/cart.ts` holds both versions between conflict markers, the files the base branch changed without a conflict are in the worktree, and the branch is unchanged

#### Scenario: A second update while one waits
- **WHEN** an update is asked for while a merge waits
- **THEN** it is refused, and nothing changes

### Requirement: A merge that waits is undone at the next run
When a run opens a worktree in which a merge left for an agent still waits, the factory SHALL undo it first: the files SHALL go back to the branch's last commit, and the merge SHALL no longer wait.

#### Scenario: A run that failed during the review
- **WHEN** a run failed while a merge waited, and the next run opens the worktree
- **THEN** the worktree holds the branch's last commit, without markers, and the next update merges again

#### Scenario: Stopped while undoing
- **WHEN** the factory is killed while it undoes a merge that waited, and the worktree is asked for again
- **THEN** the undo is finished, and the branch's commits are all there

### Requirement: A pull request's branch is followed
Before each run of a pull request ticket, the worktree SHALL be brought to the latest commit of the pull request's branch on GitHub: commits of the worktree that GitHub does not have SHALL be dropped, and files that are not committed SHALL be removed.

#### Scenario: Rebased by its author
- **WHEN** the branch on GitHub was rebased since the last run
- **THEN** the worktree holds the new commit, with no merge of the old one

#### Scenario: Leftovers of a check
- **WHEN** a `pr-check` run left build output in the worktree
- **THEN** the next run starts without it

### Requirement: A new branch from a developer's spec
When the caller names the commit of a developer's spec and where it was fetched from, the worktree SHALL start from that exact commit, on a new branch of the factory's own named as for a worktree from the base branch, and SHALL record that branch as the factory's. The spec's own branch SHALL NOT be checked out, changed or pushed.

#### Scenario: A spec pull request of the repo
- **WHEN** a worktree is made for spec pull request 57 "Export orders", whose branch `ana/export-orders` is at commit `a1`
- **THEN** its worktree is on `wozka/57-export-orders` at `a1`, and `ana/export-orders` is unchanged

#### Scenario: Escape: a spec pull request from a fork named like a branch of the repo
- **WHEN** spec pull request 58 comes from a fork's branch `main-docs`, and the repo has a branch `main-docs` too
- **THEN** the worktree holds the fork's commit, on `wozka/58-<title>`, and the repo's `main-docs` is unchanged
- **AND** control: the worktree of a spec pull request from the repo's own branch also starts on a new branch of the factory's

#### Scenario: The commit is not the one fetched
- **WHEN** the ref fetched for the spec no longer holds the named commit, and the commit is not in the clone
- **THEN** the call fails and names the commit, and no worktree is made

### Requirement: The worktree of a terminal spec
A terminal spec's worktree SHALL start from the latest commit of the base branch on the branch `wozka/spec-<name>`, as for any ticket whose key is `spec-<name>` and whose title is empty.

#### Scenario: Started
- **WHEN** `wozka spec start github.com/acme/webshop export-orders` runs
- **THEN** the worktree is on `wozka/spec-export-orders` at the latest base branch, recorded as the factory's branch
