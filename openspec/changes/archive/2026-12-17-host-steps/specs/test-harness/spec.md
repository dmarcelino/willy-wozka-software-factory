# Spec Delta

## ADDED Requirements

### Requirement: GitHub is not called without asking
The tests SHALL use a stand-in for GitHub on the same machine. A test that uses the real GitHub SHALL run only when the developer asks for it and names a repo made for tests. Otherwise it SHALL be reported as skipped.

#### Scenario: The tests run as usual
- **WHEN** any of the suites runs and the developer did not ask for the tests with GitHub
- **THEN** no request with a token is made, and those tests are reported as skipped

#### Scenario: The developer asks for them
- **WHEN** the developer asks for them and the keychain has no token for the repo they named
- **THEN** they fail and say so

#### Scenario: Nothing is left
- **WHEN** those tests have ended, also after a failure
- **THEN** the branches they made are gone and their pull requests are closed, or the error names what is left

### Requirement: The stand-in for GitHub is held against the real one
What the stand-in for GitHub imitates SHALL be described by one set of tests that runs against the stand-in and, on request, against the real GitHub.

#### Scenario: GitHub behaves differently
- **WHEN** GitHub answers one of the imitated calls in another way
- **THEN** the tests with the real GitHub fail and name the call

### Requirement: No conclusion about GitHub's pages from a stand-in
Whether GitHub loads an image, notifies somebody or closes an issue for a text SHALL be tested on the real GitHub. The stand-in SHALL say in its source that it does none of this.

#### Scenario: A rule for text is added
- **WHEN** a rule of the cleaning relies on how GitHub reads a text
- **THEN** the tests with the real GitHub have a text for it
