# Spec Delta

## ADDED Requirements

### Requirement: A real app is tried only on request
The tests of the app SHALL run against the stand-in for GitHub. The same tests SHALL run against the real GitHub only when the developer names an app that is installed on the repo for tests. Without one they SHALL be reported as skipped.

#### Scenario: No app named
- **WHEN** the developer asks for the tests with GitHub and names no app
- **THEN** the tests of the app are reported as skipped, and the rest run

#### Scenario: An app is named
- **WHEN** the developer names an app whose key is in the keychain
- **THEN** a comment, a reply and a draft pull request of the app's are made in the repo for tests, and removed or closed after it

#### Scenario: GitHub behaves differently
- **WHEN** GitHub answers a call of the app's in another way than the stand-in
- **THEN** the test fails and names the call
