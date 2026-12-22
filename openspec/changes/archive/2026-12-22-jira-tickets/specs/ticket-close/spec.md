# Spec Delta

## ADDED Requirements

### Requirement: A Jira ticket ends as a GitHub ticket does
What this specification says of the ticket's issue SHALL hold for a Jira issue, with "closed" meaning a move to the category "Done". The merge of the code pull request SHALL end the ticket and SHALL NOT move the Jira issue.

#### Scenario: Merged
- **WHEN** a person merges the pull request of `PLAT-7`
- **THEN** the ticket ends, its worktree, sandbox and branch are removed, and the issue stays in the status it had

#### Scenario: Done with an open pull request
- **WHEN** a person moves `PLAT-7` to "Done" while its pull request is open
- **THEN** the pull request gets the comment and is closed, and the ticket ends

#### Scenario: A pull request closed without a merge
- **WHEN** the pull request of `PLAT-7` is closed without a merge
- **THEN** `PLAT-7` gets one comment with the link to it, and the ticket is in `questions`

### Requirement: A ticket that starts over chooses its repo again
When a Jira ticket of a project with several repos starts over, the factory SHALL forget which repo was chosen, in the same transaction that moves it to `questions`, once its branches are deleted and its worktree is removed.

#### Scenario: The wrong repo
- **WHEN** the pull request of `SHOP-4` in `github.com/acme/app` is closed without a merge, and the developer comments that it belongs in the API
- **THEN** triage reads both repos again and can choose `github.com/acme/api`
