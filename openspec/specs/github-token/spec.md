# github-token Specification

## Purpose

Defines which credential the factory uses for GitHub, where the developer keeps it, what the factory checks about it, and where it can end up.

## Requirements

### Requirement: One token per repo
The factory SHALL use for a repo only the token that the developer stored for exactly that repo, in the credential store of the platform. It SHALL NOT use a token from the environment, from git's own settings or from another program.

#### Scenario: Two repos
- **WHEN** the developer stored a token for `github.com/acme/webshop` and a ticket works on `github.com/acme/api`
- **THEN** that token is not used

#### Scenario: A token in the shell
- **WHEN** the developer's shell holds `GITHUB_TOKEN` and the credential store has no token for the repo
- **THEN** the factory acts as if there were none

### Requirement: Without a token, only reading
Without a token for a repo, the factory SHALL read a public repo without signing in. Every step that writes SHALL be refused before it connects, with the command that adds the token and the rights it needs.

#### Scenario: A public repo
- **WHEN** a worktree is made in a public repo and no token is stored
- **THEN** it is made

#### Scenario: A push without a token
- **WHEN** a push is asked for and no token is stored
- **THEN** it is refused, and the message shows the command and names the rights

#### Scenario: A private repo
- **WHEN** a token is stored for a private repo that keeps files in Git LFS
- **THEN** its worktree is made with the real files

### Requirement: Only a limited token is used
Before a step that writes, the factory SHALL refuse a token that is not a fine-grained one, one that cannot reach the repo, and one that can read the repo's administration settings. It SHALL say what it could not check.

#### Scenario: A classic token
- **WHEN** the stored token is a classic one
- **THEN** it is refused before it is sent anywhere

#### Scenario: Administration rights
- **WHEN** GitHub shows the administration settings of the repo to the token
- **THEN** it is refused, and the message says which right to remove

#### Scenario: What GitHub does not tell
- **WHEN** the documentation describes the check
- **THEN** it says that the factory cannot see whether the token reaches other repos or may change workflow files

### Requirement: The token goes to GitHub only
The factory SHALL send a token only over HTTPS, to `github.com` for its own repo and to `api.github.com`. It SHALL NOT follow a redirect with it.

#### Scenario: A redirect
- **WHEN** the server answers a request with a redirect to another server
- **THEN** that server does not get the token

#### Scenario: The store for LFS files
- **WHEN** GitHub names another server for the content of an LFS file
- **THEN** that server does not get the token

#### Scenario: A planted address
- **WHEN** the `.lfsconfig` or `.git` file in a worktree names another server
- **THEN** that server gets no request

### Requirement: The token is handed over per call
The factory SHALL read the token when a call needs it, and give it only to the program that makes that call. It SHALL NOT be in the arguments of a program, in git's configuration, in the state store, in a message or log, in Archon's environment or in a sandbox. It SHALL NOT be in a file, other than the private file of the credential store on Linux.

#### Scenario: Looking for it during a push
- **WHEN** another program lists the running programs with their arguments during a push
- **THEN** the token is not there

#### Scenario: A failed call
- **WHEN** GitHub refuses a call, and its answer repeats the token
- **THEN** the error of the factory does not show it

#### Scenario: A workflow's own step
- **WHEN** a workflow's shell step prints its environment
- **THEN** the token is not there

#### Scenario: A secret for tests
- **WHEN** a caller names a secret for a sandbox
- **THEN** no name leads to a GitHub token

#### Scenario: Escape: a secret's name that leads to the token's file
- **WHEN** the token is in a private file, and a caller names a secret `../wozka-github/github.com%2Facme%2Fwebshop`
- **THEN** the name is refused, and nothing is read
- **AND** control: a secret stored for sandboxes in a private file is found by its name

### Requirement: GitHub's refusals are explained
When GitHub refuses a call, the factory SHALL say which call it was and what GitHub answered. When it was for a missing right or for too many requests, it SHALL name the right or the time from which to try again. It SHALL NOT repeat a call that writes by itself.

#### Scenario: A right is missing
- **WHEN** the token may not open pull requests
- **THEN** the error names the pull request and the right that is missing

#### Scenario: Too many requests
- **WHEN** GitHub asks to wait
- **THEN** the step fails with the time from which it can be repeated

### Requirement: The Projects right is optional
Moving a ticket's status SHALL use the repo's own token, checked as before any step that writes. The right to change Projects SHALL NOT be needed for any other step. Without it, moving a status SHALL change nothing and succeed, and every other step SHALL work as before.

#### Scenario: A token without the Projects right
- **WHEN** the repo's token has the rights for contents, pull requests and issues only, and a move is asked for
- **THEN** no Project is changed, the step succeeds and says what GitHub let it see, and commits, pushes, pull requests and comments work

#### Scenario: A classic token
- **WHEN** the stored token is a classic one, and a move is asked for
- **THEN** it is refused before it is sent anywhere, as for every other step

### Requirement: The reach of the Projects right is documented
The documentation of the token SHALL say which right moving a status needs, that it is optional, and that GitHub grants it for every Project of the organization, not for one repo or one Project. It SHALL say what is known of Projects of a personal account, and SHALL NOT claim more than was tried.

#### Scenario: Reading the documentation
- **WHEN** the developer reads how to make the token
- **THEN** it names the organization permission "Projects: Read and write", says it is optional and what it reaches, and marks what was not tried with the real GitHub

### Requirement: The rights to read CI are optional
Reading CI SHALL use the repo's own token, and on a private repo needs the read rights for commit statuses and Actions, and for check runs where GitHub offers it to a fine-grained token. These rights SHALL NOT be needed for any other step, and SHALL NOT be checked before a step that writes. Without them only pull request tickets SHALL be affected.

#### Scenario: A token without them
- **WHEN** the token of a private repo has the rights for contents, pull requests and issues only
- **THEN** issues are worked on as before, and a triggered pull request gets the comment that its CI cannot be read

#### Scenario: A public repo
- **WHEN** a public repo's token has none of these rights
- **THEN** CI is read, as GitHub shows it to anyone

### Requirement: The rights to read CI are documented
The documentation of the token SHALL name the read rights for CI, say that they are optional and needed only for pull requests the factory did not open, and SHALL NOT claim more than was tried with the real GitHub.

#### Scenario: Reading the documentation
- **WHEN** the developer reads how to make the token
- **THEN** it names the rights for CI and what works without them
