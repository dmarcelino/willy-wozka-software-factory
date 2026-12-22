# Spec Delta

## ADDED Requirements

### Requirement: Jira is not called without asking
The tests SHALL use a stand-in for Jira on the same machine. A test that uses the real Jira SHALL run only when the developer asks for it and names a Jira project made for tests. Otherwise it SHALL be reported as skipped.

#### Scenario: The tests run as usual
- **WHEN** any of the suites runs and the developer did not ask for the tests with Jira
- **THEN** no request goes to Atlassian, and those tests are reported as skipped

#### Scenario: No token
- **WHEN** the developer asks for them and the keychain has no token for the site
- **THEN** they fail and say so

#### Scenario: What is left
- **WHEN** those tests have ended, also after a failure
- **THEN** the issues they made are deleted, or are named when the account may not delete issues

### Requirement: The stand-in for Jira is held against the real one
What the stand-in for Jira imitates SHALL be described by one set of tests that runs against the stand-in and, on request, against the real Jira. It SHALL refuse a call it does not know, and SHALL say in its source what it does not show.

#### Scenario: Jira behaves differently
- **WHEN** Jira answers one of the imitated calls in another way
- **THEN** the tests with the real Jira fail and name the call

#### Scenario: A late search
- **WHEN** a test lets the stand-in's search lag behind
- **THEN** a new label is not in the search until the test lets it catch up, and the issue read by its id shows it

### Requirement: Rules about other people in Jira
The tests of who counts in Jira SHALL run against the stand-in, in which a test can act as a given person, an app or a service desk customer. On request, and only with a second Jira account for the test project, those that a second account can show SHALL run against the real Jira.

#### Scenario: No second account
- **WHEN** the developer asks for the tests with Jira and names no second account
- **THEN** the tests about other people are reported as skipped, and the rest run
