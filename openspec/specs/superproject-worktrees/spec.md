# superproject-worktrees Specification

## Purpose
Defines how a ticket of a superproject, a repo made of git submodules, gets the code of all its repos in one folder and one sandbox: which submodules count, where their worktrees are, and how they are guarded, updated and removed.

## Requirements

### Requirement: Only listed submodules are used
A ticket of a superproject SHALL work with the superproject's repo and the submodules that the machine configuration lists for it, and with no other repo. Nothing in a repo SHALL add one.

#### Scenario: Two listed submodules
- **WHEN** the project of `github.com/acme/platform` lists `github.com/acme/platform-api` and `github.com/acme/platform-app`, and ticket 12 gets its worktree
- **THEN** the code of all three repos is in it

#### Scenario: Escape: a submodule that is not listed
- **WHEN** a commit on the superproject's base branch adds `github.com/acme/secrets` to `.gitmodules`, a repo the developer has a token for
- **THEN** its folder is empty in the worktree, in the sandbox and in triage's copy, and `wozka watch` names it
- **AND** control: once the developer lists it, its code is there

### Requirement: The places come from the base branch
Where each listed submodule belongs SHALL be read from `.gitmodules` in the commit of the superproject's base branch that the worktree starts from, never from a file in a worktree. An address in it SHALL only be compared with the listed repos, in the forms of HTTPS and SSH and relative to the superproject's own. The factory SHALL connect to GitHub's address of the listed repo.

#### Scenario: A relative address
- **WHEN** `.gitmodules` of `github.com/acme/platform` gives `../platform-api.git` for `libs/api`
- **THEN** the worktree of `github.com/acme/platform-api` is in `libs/api`

#### Scenario: Escape: an agent changes the file
- **WHEN** an agent writes another path and address for `libs/api` into `.gitmodules` in the worktree
- **THEN** the next run uses the recorded folder and repo, and nothing is fetched from that address
- **AND** control: the same change on the base branch counts for the next ticket

#### Scenario: Escape: a file of the developer
- **WHEN** `.gitmodules` on the base branch has an `include` with the path of a file in the developer's home, and that file names a listed submodule
- **THEN** that file is not read, and the submodule counts as not there
- **AND** control: the same entry written in `.gitmodules` itself is used

### Requirement: A place that cannot be used stops the ticket
When a listed submodule is not in `.gitmodules`, is there twice, or has a path that is not a submodule in the same commit, leaves the worktree, or has a part named `.git`, `.wozka`, `.archon` or `.github`, the factory SHALL make no worktree, no sandbox and no copy for triage, and SHALL name the submodule and the reason.

#### Scenario: Not there
- **WHEN** the project lists `github.com/acme/platform-api`, and `.gitmodules` does not name it
- **THEN** no run starts, and `wozka watch` says that the superproject does not have that submodule

#### Scenario: Escape: a path that leaves the folder
- **WHEN** `.gitmodules` gives the path `../other` or `.archon` for a listed submodule
- **THEN** nothing is made anywhere, and the refusal names the path
- **AND** control: with the path `libs/api` the worktree is made

### Requirement: Each repo has its own worktree in one folder
The factory SHALL make the worktree of the superproject first, and in the folder of each listed submodule a worktree of that submodule's repo, from the factory's own clone of it. Each SHALL start from the latest commit of its repo's base branch, not from the commit the superproject pins, on a branch with the name of the ticket's branch.

#### Scenario: Ahead of the pinned commit
- **WHEN** the superproject pins an older commit of `github.com/acme/platform-api` than its default branch has
- **THEN** `libs/api` holds the latest commit of the default branch, on `wozka/12-export-orders`

#### Scenario: Interrupted
- **WHEN** the factory is killed after two of three worktrees were made, and the ticket is opened again
- **THEN** the third is made, and the first two are unchanged

#### Scenario: A branch from before
- **WHEN** `github.com/acme/platform-api` already has a branch `wozka/12-old-title` that the factory has no record of
- **THEN** the call fails and names the repo and the branch, and that branch is unchanged

### Requirement: The repos of a ticket stay the same
The repos of a ticket and their folders SHALL be recorded when its worktree is made, and SHALL NOT change until the worktree is removed. When a recorded submodule is no longer listed in the machine configuration, no run of the ticket SHALL start, and `wozka watch` SHALL say why.

#### Scenario: Listed later
- **WHEN** the developer lists another submodule while ticket 12 is in `review`
- **THEN** ticket 12 goes on with the repos it has, and the next ticket gets the new one too

#### Scenario: No longer listed
- **WHEN** the developer removes `github.com/acme/platform-api` from the list while ticket 12 has a worktree of it
- **THEN** no run of ticket 12 starts, and `wozka watch` names that repo

#### Scenario: A ticket from before
- **WHEN** a ticket had its worktree of the superproject before any submodule was listed
- **THEN** it goes on with that one worktree and empty submodule folders

### Requirement: Submodules that are only read
A listed submodule SHALL be only for reading when the keychain holds no token for it, or when it is public and the superproject is not. Its worktree SHALL be made as the others are. A commit SHALL be refused, with nothing committed in any repo, when files in it have changed, and SHALL name them.

#### Scenario: A library of others
- **WHEN** a listed public submodule has no token, and an agent builds with it and changes nothing in it
- **THEN** the ticket's work is committed and pushed as usual

#### Scenario: Escape: private work in a public repo
- **WHEN** the superproject is private, its submodule `github.com/acme/toolkit` is public with a token, and an agent changes a file in it
- **THEN** nothing is committed or pushed in any repo, no branch with the ticket's title is in `github.com/acme/toolkit`, and the refusal names the file
- **AND** control: the same change in a private submodule is committed and pushed

### Requirement: No private submodule in a public superproject
When the superproject is public and a listed submodule is not, no run of its tickets SHALL start, also no triage, and `wozka watch` SHALL name the submodule and why.

#### Scenario: Escape: private code in a public ticket
- **WHEN** `github.com/acme/platform` is public, `github.com/acme/platform-api` is private, and a ticket is triggered
- **THEN** no sandbox is made, and nothing is posted on the issue
- **AND** control: with both private the triage starts

### Requirement: The agent is told which repos there are
Before each run of a ticket with several repos, the factory SHALL write `.wozka/in/repos.json` in the superproject's worktree: each repo with its folder and whether it may be changed, and the submodules whose folders are empty. The factory's commands SHALL tell the agent to read it when it is there. The same SHALL be in the input of a triage.

#### Scenario: What the agent finds
- **WHEN** a `bugfix` run starts for ticket 12 of a superproject with one submodule for reading and one that is not listed
- **THEN** `.wozka/in/repos.json` names the first with its folder and that it may not be changed, and the folder of the second as empty

#### Scenario: One repo
- **WHEN** a run starts for a ticket with one repo
- **THEN** there is no such file

### Requirement: Triage reads the submodules' code
The copy that a triage reads SHALL hold the latest base commit of each listed submodule in its folder. Triage SHALL NOT be asked which repos a ticket concerns.

#### Scenario: A question about the API
- **WHEN** an issue of `github.com/acme/platform` is triaged
- **THEN** the agent finds the code of `github.com/acme/platform-api` in `libs/api` of the copy, and answers with questions or a workflow and no repo

### Requirement: Each `.git` file is guarded
The `.git` file of each of a ticket's worktrees SHALL be hidden from agents, and SHALL be checked and restored whenever the superproject's is. No git on the host, the engine's own included, SHALL look into a submodule's folder before that.

#### Scenario: Escape: another repo in a submodule's folder
- **WHEN** a program with root in the sandbox writes a `.git` file into `libs/api` that names a git repo whose settings start a program
- **THEN** that program does not run on the host, the file holds the factory's address again, the step fails, and the sandbox is removed
- **AND** control: plain git in the superproject's worktree starts that program

### Requirement: A submodule's folder is reached through folders only
Before the factory uses a submodule's worktree on the host, every part of its path SHALL be a folder and no link. Otherwise the step SHALL fail, the sandbox SHALL be removed, and nothing outside the worktree SHALL be read or written. The next run SHALL begin with that folder made again from the ticket's branch in the factory's clone.

#### Scenario: Escape: a link in the place of a parent folder
- **WHEN** an agent replaces `libs` with a link to a folder of the developer that holds a folder `api`
- **THEN** the step fails and names `libs`, and no `.git` file and nothing else is written in the developer's folder
- **AND** control: with `libs` as it was, the step succeeds

#### Scenario: The next run
- **WHEN** the next run of that ticket starts
- **THEN** the link is removed, and `libs/api` holds the last commit of the ticket's branch

### Requirement: The agent's git works in each repo
In the sandbox, git SHALL work in the folder of each repo on that repo's files alone, and SHALL start from the files as they are. Changes in a submodule's folder SHALL NOT show as files of the superproject.

#### Scenario: Looking at changes
- **WHEN** an agent changes `libs/api/src/orders.ts` and runs `git diff` in `libs/api`
- **THEN** it sees that change and no other
- **AND** `git status` in the superproject's folder does not list the files of `libs/api`

### Requirement: One sandbox with the tools and sites of all
The sandbox of a ticket with several repos SHALL have the tools and the registries that the base branch of each repo calls for, and the sites and tools of each repo's `.wozka/sandbox.yaml`. Each such file SHALL need the developer's approval for its own repo. A refusal SHALL name every repo that waits.

#### Scenario: Java and Node
- **WHEN** `platform-api` has a `pom.xml` and `platform-app` a `package.json`
- **THEN** the sandbox has the tools and can read the registries of both

#### Scenario: Escape: a submodule's sites
- **WHEN** `.wozka/sandbox.yaml` of `platform-api` asks for a site, and the developer approved only the superproject's file
- **THEN** no sandbox starts, and the refusal shows the site and the command for `github.com/acme/platform-api`
- **AND** control: once that content is approved for that repo, the sandbox reaches the site

### Requirement: Versions that differ are not guessed
When the superproject's own files name a version of a tool, that version SHALL be installed. Otherwise, when submodules name versions of one tool that do not agree, no sandbox SHALL be made, and the error SHALL name the tool, each version with its repo and file, and that the superproject can name one. A version and a longer form of it agree, and the longer counts.

#### Scenario: Two versions of Java
- **WHEN** one submodule asks for Java 17 and another for Java 21, and the superproject names none
- **THEN** no sandbox is made, and the error names both repos, files and versions

#### Scenario: The superproject decides
- **WHEN** the approved `.wozka/sandbox.yaml` of the superproject then names Java 21
- **THEN** the sandbox has Java 21

#### Scenario: A longer form
- **WHEN** one submodule asks for Node 20 and another for 20.11.1
- **THEN** the sandbox has Node 20.11.1

### Requirement: Only the superproject's engine files count
The `.archon/` content of the superproject SHALL be checked, approved and used as that of any repo. The `.archon/` content of a submodule SHALL have no effect on a run, and SHALL need no approval.

#### Scenario: Escape: a submodule with settings for the engine
- **WHEN** `libs/api/.archon/config.yaml` holds a command that Archon would run at the start, and a run of the ticket starts
- **THEN** the command does not run on the host
- **AND** control: the same file in `.archon/` of the superproject, once approved, runs it

### Requirement: Each repo is brought up to date
When the base branch is merged for a ticket with several repos, the factory SHALL merge the latest base branch of each repo into that repo's branch. Where the ticket has no change yet, the branch SHALL only move to the latest base commit. A conflict in one repo SHALL NOT keep the others from being merged.

#### Scenario: A conflict in one
- **WHEN** both base branches moved, and that of `platform-api` conflicts in `src/orders.ts`
- **THEN** the superproject is merged, the conflict waits in `libs/api`, and the conflicting file is named as `libs/api/src/orders.ts`

#### Scenario: Unchanged so far
- **WHEN** the ticket has not changed `platform-app`, and its base branch has moved
- **THEN** `libs/app` holds the latest base commit, and its branch has no commit of the factory's

### Requirement: A base branch that moves a submodule
When the superproject's new base commit removes a submodule of the ticket, or gives it another folder or repo, the update SHALL fail, name the submodule, and change nothing in any repo.

#### Scenario: Moved to another folder
- **WHEN** the superproject's base branch moved `libs/api` to `services/api` after ticket 12 got its worktree
- **THEN** the update fails and says that the ticket has to start over for it, and every file is as it was

### Requirement: All worktrees are removed at the end
When a ticket's worktree is removed, the factory SHALL remove the worktrees and local branches of its submodules first and the superproject's last. Repeating the call SHALL finish what was interrupted. Worktrees of other tickets in the same clones SHALL stay as they are.

#### Scenario: Interrupted halfway
- **WHEN** the factory is stopped after one submodule's worktree was removed, and the ticket is ended again
- **THEN** all are removed, and no clone lists a worktree of the ticket

### Requirement: A pull request handed over in a superproject
A pull request of the superproject's repo that is handed to the factory SHALL get the one worktree of its branch, with empty submodule folders, and what it says of its result SHALL name that.

#### Scenario: A check
- **WHEN** the developer hands over pull request 51 of `github.com/acme/platform`, with green CI
- **THEN** `pr-check` works on that branch alone, and its comment says that the submodules' code was not there
