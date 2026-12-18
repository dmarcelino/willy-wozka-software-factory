# repo-approval Specification

## Purpose

Lets the developer see what a repo can do on their machine, approve exactly that, look it up later and take it back.

## Requirements

### Requirement: The developer approves what they were shown
`wozka approve <what>` SHALL show the content that is not approved yet, ask whether to approve it, and on the answer `yes` record exactly the content it showed. On any other answer it SHALL approve nothing and fail. The content SHALL cover `.archon/` and `.wozka/sandbox.yaml`.

#### Scenario: Approving a repo
- **WHEN** the developer runs `wozka approve github.com/acme/webshop` and answers `yes`
- **THEN** the content of the latest base branch counts as approved, and a ticket of that repo can run

#### Scenario: Another answer
- **WHEN** the developer answers `y`, presses Enter or ends the command
- **THEN** nothing is approved, and the exit code is 1

#### Scenario: It changes while the developer reads
- **WHEN** the files change after they were shown and before the developer answers `yes`
- **THEN** only the content that was shown counts as approved, and the next run is refused

#### Scenario: Nothing to approve
- **WHEN** everything is approved already, or the repo has neither file
- **THEN** the command says so, asks nothing, and the exit code is 0

### Requirement: A repo or a ticket
The command SHALL take a repo, such as `github.com/acme/webshop`, or a ticket in the forms that `wozka shell` takes. For a repo it SHALL use the base branch, which `--base` can name. For a ticket it SHALL use the base branch of that ticket and its worktree.

#### Scenario: Content of a ticket
- **WHEN** an agent changed `.archon/` in the worktree of ticket 12, and the developer runs `wozka approve 12`
- **THEN** the command shows that change, and approving it lets the ticket go on

#### Scenario: An extra in the worktree only
- **WHEN** an agent changed `.wozka/sandbox.yaml` in the worktree of ticket 12, and the developer runs `wozka approve 12`
- **THEN** that file is not shown and not approved, because only the base branch counts for it

#### Scenario: A repo the factory has not used
- **WHEN** the developer approves a repo before its first ticket
- **THEN** the command gets the base branch and shows its content

#### Scenario: An agent is working
- **WHEN** a run or a shell of the ticket is active
- **THEN** the command fails, says which of the two, and does not stop it

### Requirement: Only at a terminal
The command SHALL approve nothing without a terminal for both the question and the answer. It SHALL have no option that skips the question.

#### Scenario: From a script
- **WHEN** a script runs the command and writes `yes` to its input
- **THEN** nothing is approved, and the command says that it needs a terminal

### Requirement: The change is shown
When content of that kind was approved for the repo before, the command SHALL show what changed since the last approval that it can still compare with, and name its date. Otherwise it SHALL show everything. The question SHALL come after a list of all files concerned.

#### Scenario: One line changed
- **WHEN** one line of a workflow changed since the last approval
- **THEN** the command shows that change and the names of the files that changed, and not the other files

#### Scenario: The earlier content is gone
- **WHEN** the factory's clone of the repo was removed since the last approval
- **THEN** the command shows everything and says why

#### Scenario: A repo hides a file from git
- **WHEN** the repo's `.gitattributes` tells git to treat a workflow as a binary file
- **THEN** its text is shown all the same

### Requirement: What is shown cannot mislead
The command SHALL show text from the repo with control characters, and characters that are invisible or change the order of the text, made visible. It SHALL name a file that is not text with its size and fingerprint, and say that it cannot be shown.

#### Scenario: Codes for the terminal
- **WHEN** a script holds codes that move the cursor up and erase a line
- **THEN** the codes are shown as text, and the line before them can still be read

#### Scenario: Text in another order
- **WHEN** a workflow holds a character that reverses the order of what follows
- **THEN** that character is shown as its code

#### Scenario: A program
- **WHEN** the folder holds a compiled program
- **THEN** the command names it and says that it cannot show what it does

### Requirement: The risk comes first
The command SHALL say before the question that files in `.archon/` can start programs on this machine, outside the sandbox, and that files elsewhere in the repo that they start are not checked. It SHALL show settings, workflows and scripts before other files, and sites with full access before other sites.

#### Scenario: Settings and documentation
- **WHEN** the folder holds a `README.md` and a `config.yaml`
- **THEN** the `config.yaml` is shown first

### Requirement: Approvals can be looked up
`wozka approvals` SHALL list each approval with its repo, the kind of content, its fingerprint and its date. With a repo it SHALL list only those of that repo. It SHALL offer `--json`.

#### Scenario: Two repos
- **WHEN** content of two repos was approved and the developer runs `wozka approvals`
- **THEN** both are listed

#### Scenario: None
- **WHEN** nothing was approved
- **THEN** the command says so, and with `--json` gives an empty list

### Requirement: Approvals can be taken back
`wozka revoke <repo>` SHALL take back every approval of that repo, without a question. The next check SHALL refuse the repo's content, also during a run.

#### Scenario: Taken back
- **WHEN** the developer runs `wozka revoke github.com/acme/webshop`
- **THEN** the next run of a ticket of that repo is refused, and approvals of other repos stay

#### Scenario: There were none
- **WHEN** nothing was approved for the repo
- **THEN** the command says so, and the exit code is 0
