# Spec Delta

## MODIFIED Requirements

### Requirement: One Jira token per site
The factory SHALL take the token of a Jira site from the credential store of the platform, by the name of the site, and the email address of its account from the machine configuration. It SHALL NOT take a token from the machine configuration, an environment variable or a repo.

#### Scenario: Two sites
- **WHEN** two projects name two Jira sites
- **THEN** each site is read with its own token

#### Scenario: A token in the machine configuration
- **WHEN** the machine configuration holds a key `token` for a Jira site
- **THEN** the file is refused, and the message names the command that stores the token

### Requirement: The token goes to Atlassian only
The factory SHALL send the token only over HTTPS to Atlassian's API address, for the site it belongs to. It SHALL NOT follow a redirect with the token. The token SHALL NOT be in a sandbox, a worktree, an argument of a program or an error message. It SHALL NOT be in a file, other than the private file of the credential store on Linux.

#### Scenario: Escape: a site with another address
- **WHEN** the machine configuration names the site `acme.atlassian.net.attacker.example`
- **THEN** the file is refused, and nothing is sent
- **AND** control: `acme.atlassian.net` is accepted

#### Scenario: Escape: a redirect
- **WHEN** an answer redirects to another address
- **THEN** the call fails, and the other address receives nothing
- **AND** control: a client that follows redirects sends its request there

#### Scenario: Escape: an answer that repeats the token
- **WHEN** Jira's answer to a failed call holds the token
- **THEN** the error message does not hold it, in either form in which it was sent
- **AND** control: the answer as received holds it

#### Scenario: Escape: a secret's name that leads to the token's file
- **WHEN** the token is in a private file, and a caller names a secret `../wozka-jira/acme.atlassian.net`
- **THEN** the name is refused, and nothing is read
- **AND** control: a secret stored for sandboxes in a private file is found by its name
