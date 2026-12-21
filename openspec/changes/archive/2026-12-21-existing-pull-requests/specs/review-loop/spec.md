# Spec Delta

## MODIFIED Requirements

### Requirement: Reviews and comments in review start a fix run
When a ticket is in `review` and no run of it is active, a review event or a comment event of the ticket SHALL start a run of the workflow `review-fix` for the newest of them. The others waiting SHALL be done with it. A comment event counts on the ticket's issue and on its pull requests. On a pull request ticket whose pull request the factory did not open, only reviews and comments of people who can start work SHALL start it, and for a fork's pull request none SHALL: it gets one comment that the factory cannot push to a fork.

#### Scenario: A review with comments
- **WHEN** a colleague with write access submits a review with three comments on ticket 12's pull request
- **THEN** one run of `review-fix` starts for that review

#### Scenario: A comment on the issue
- **WHEN** the developer comments on issue 12 while the ticket is in `review`
- **THEN** a run of `review-fix` starts for that comment

#### Scenario: Several waiting
- **WHEN** two reviews and a comment wait on a ticket in `review`
- **THEN** one run starts for the newest, and all three events are done

#### Scenario: During a fix run
- **WHEN** a review is submitted while a run of `review-fix` is active for the ticket
- **THEN** it stays new, and starts the next run after that one ended

#### Scenario: Someone who cannot start work comments
- **WHEN** a person who is not on the list comments on the pull request
- **THEN** nothing starts, and the comment is held back

#### Scenario: Escape: a colleague's review of a handed-over pull request
- **WHEN** a colleague with write access who is not on the list submits a review on Dependabot's pull request 51, whose ticket is in `review`
- **THEN** nothing starts, and the review is done
- **AND** control: the same review on the factory's own pull request of issue 12 starts `review-fix`

#### Scenario: The developer after a verdict
- **WHEN** the developer comments "fix what you found" on pull request 51 after its verdict
- **THEN** a run of `review-fix` starts on the branch of pull request 51

#### Scenario: A fork
- **WHEN** the developer comments on a fork's pull request whose ticket is in `review`
- **THEN** no run starts, and the pull request gets one comment that the factory cannot push to a fork

### Requirement: Each fix run merges the base branch first
A fix run SHALL merge the latest commit of the ticket's base branch into its branch before its agent step, and SHALL leave a conflict for the agent as the work runs do. Nothing SHALL merge the base branch between fix runs. On a pull request ticket, the fix run SHALL merge the base branch only when its branch conflicts with it, as the update step says.

#### Scenario: The base branch moved
- **WHEN** commits were added to the base branch after the pull request was opened, and a review starts a fix run
- **THEN** the run merges them before its agent starts, and pushes the merge commit

#### Scenario: A conflict
- **WHEN** the merge in a fix run conflicts
- **THEN** the agent finds `.wozka/in/conflict.json`, and the commit after it is the merge commit

#### Scenario: Nothing asked
- **WHEN** the base branch moves while the ticket is in `review` and nobody reviews or comments
- **THEN** no run starts

#### Scenario: A pull request behind its base
- **WHEN** a review starts a fix run of Dependabot's pull request 51, whose branch is behind the base branch without a conflict
- **THEN** the run merges nothing, and the pushed commits hold no merge commit

