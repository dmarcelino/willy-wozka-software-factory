# Spec Delta

## ADDED Requirements

### Requirement: Rules about other people are tried with a second account
The tests of who counts SHALL run against the stand-in for GitHub with made-up people. On request, and only when the developer names a second GitHub account with its own token for the test repo, the same tests SHALL run against the real GitHub. Without that account they SHALL be reported as skipped, and SHALL name what they would have shown.

#### Scenario: No second account
- **WHEN** the developer asks for the tests with GitHub and names no second account
- **THEN** the tests about other people are reported as skipped, and the rest run

#### Scenario: A label by the second account
- **WHEN** the tests run with a second account, which adds the trigger label to an issue assigned to the developer
- **THEN** the poller records no event, on the real GitHub as on the stand-in

### Requirement: The stand-in imitates the events
The stand-in for GitHub SHALL serve the lists the poller reads, with people other than the developer, ids that only grow, conditional answers and pages. A test SHALL be able to add a label, an assignment, a comment, an edit, a review, a merge or a close as a given person.

#### Scenario: A test adds a label as a colleague
- **WHEN** a test adds the trigger label as a made-up colleague
- **THEN** the stand-in's list of events names that colleague as the actor
