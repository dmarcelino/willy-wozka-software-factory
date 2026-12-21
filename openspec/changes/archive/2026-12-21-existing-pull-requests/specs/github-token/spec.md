# Spec Delta

## ADDED Requirements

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
