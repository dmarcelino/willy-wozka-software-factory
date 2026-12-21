# Spec Delta

## MODIFIED Requirements

### Requirement: Only tickets that are GitHub issues
The step SHALL move statuses only for a ticket that is an issue or a pull request on GitHub. For a pull request ticket it SHALL move the items whose content is that pull request, as it does for an issue. For any other ticket it SHALL succeed, change nothing, and say so.

#### Scenario: A Jira ticket
- **WHEN** the step is asked for on the worktree of `PLAT-7`
- **THEN** nothing is sent anywhere, and the result says that the ticket is not a GitHub issue

#### Scenario: A pull request on a Project
- **WHEN** Dependabot's pull request 51 is on a Project with a Status field, and a `pr-check` run moves the status at `started`
- **THEN** the item of pull request 51 moves to "In Progress"

#### Scenario: Escape: the issue a pull request closes
- **WHEN** pull request 51 says `Closes #13`, and issue 13 is on the same Project
- **THEN** issue 13's item is not changed
- **AND** control: the item of pull request 51 is changed
