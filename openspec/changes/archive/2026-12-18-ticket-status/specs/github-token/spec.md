# Spec Delta

## ADDED Requirements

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
