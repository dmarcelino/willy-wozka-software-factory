# Spec Delta

## MODIFIED Requirements

### Requirement: The record holds reviews and review comments
The record SHALL hold each submitted review of the ticket's pull requests, in every repo that has one, with the repo and number of its pull request, its author, state, commit, time and text, and each review comment with its pull request, its id, the review it belongs to, the comment it replies to, its file and line, its author, its times and its text. Reviews and review comments SHALL be marked as comments are: from a person, the factory, a bot, or unsure.

#### Scenario: A reply of the factory
- **WHEN** the record is taken after the factory replied in the thread of a review comment
- **THEN** the reply is in it, marked as the factory's, and so is the review GitHub made of it

#### Scenario: The same number in two repos
- **WHEN** a ticket has the pull requests `acme/platform-api#7` and `acme/platform-app#7`, each with a review
- **THEN** the record holds both reviews, each with its repo

#### Scenario: A record from before
- **WHEN** a record was written before it named the repo
- **THEN** its reviews count for the ticket's one repo
