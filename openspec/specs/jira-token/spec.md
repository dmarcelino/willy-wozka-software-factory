# jira-token Specification

## Purpose

Defines the token with which the factory reads and writes in Jira: where it is kept, what it may do, where it is sent, and what happens when it is missing or refused.

## Requirements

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

### Requirement: A missing or refused token is explained
Without a token, or when Jira refuses it, the factory SHALL send nothing more to that site for the pass or step, and SHALL say which site it is and how to add or replace the token.

#### Scenario: No token
- **WHEN** the keychain holds no token for `acme.atlassian.net` and `wozka watch` starts
- **THEN** the projects of that site are not read in Jira, their repos are still read on GitHub, and the message names the scopes and the command

#### Scenario: An expired token
- **WHEN** Jira answers that the token is not valid
- **THEN** the message says that it is not valid or has expired, and names the command that replaces it

### Requirement: The reach of the token is documented
The documentation SHALL name the scopes the token needs and what each is for. It SHALL say that Jira offers no token for one project, that the token therefore reaches everything its account can see and change with these scopes, and that every such token expires.

#### Scenario: A developer reads it
- **WHEN** a developer reads how to add the token
- **THEN** the command shown is the one the factory names, and the scopes are those the factory uses

### Requirement: Jira's limits are respected
When Jira answers that there were too many calls, the factory SHALL make no further call to that site before the time Jira names. A write SHALL NOT be repeated by itself.

#### Scenario: Too many calls
- **WHEN** Jira answers a read with a wait of 60 seconds
- **THEN** the site is read again only after 60 seconds, and `wozka watch` says so once

#### Scenario: Other sources go on
- **WHEN** one Jira site asks to wait
- **THEN** GitHub and other Jira sites are read as before
