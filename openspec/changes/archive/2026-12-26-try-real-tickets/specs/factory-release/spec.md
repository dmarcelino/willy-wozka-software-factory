# Spec Delta

## ADDED Requirements

### Requirement: Tried with every part real before publishing
The person who publishes a release SHALL first run the test with every part real on the files of the draft, and SHALL NOT publish it unless the test passes. The release instructions SHALL contain this step, and say that it uses the Claude plan of the person who runs it.

#### Scenario: It passes
- **WHEN** the test passes on the draft's files
- **THEN** the release may be published

#### Scenario: It fails once
- **WHEN** the test fails
- **THEN** the instructions say to look for the reason and to run it again, and not to publish while the reason is a fault of the factory

### Requirement: What was never tried is marked experimental
The README and a part's own page SHALL call a part "experimental" as long as it has not passed once against the real service it talks to. The mark SHALL be removed only together with a dated line about what passed. The README SHALL NOT say that the factory does less or more than it does.

#### Scenario: Before a first pass
- **WHEN** no test or ticket has passed against a real Jira site
- **THEN** the README and `docs/jira.md` call Jira experimental

#### Scenario: After a first pass
- **WHEN** a step of Codex with a real model of OpenAI has finished in a ticket
- **THEN** the mark of Codex may go, and its page says on which day what was tried

#### Scenario: A mark is lost
- **WHEN** a change removes the mark from the README and not from the part's page, or the other way round
- **THEN** a test fails
