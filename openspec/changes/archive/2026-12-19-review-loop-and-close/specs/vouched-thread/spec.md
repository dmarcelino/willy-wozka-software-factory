# Spec Delta

## MODIFIED Requirements

### Requirement: The thread is recorded at each authorized action
When the poller records a trigger event, a comment event or a review event, it SHALL record the ticket's title, text and comments, with their authors and times, and the reviews of the ticket's pull requests with their review comments, as it reads them then. The record SHALL say whose action it was and when it happened.

#### Scenario: Triggered
- **WHEN** the developer triggers issue 12, which has a text and two comments
- **THEN** the record of the ticket holds the title, the text and both comments, and names the developer's trigger

#### Scenario: A review
- **WHEN** a colleague with write access submits a review with two comments on ticket 12's pull request
- **THEN** a new record is taken, holds the review and both comments, and names the colleague's review

## ADDED Requirements

### Requirement: The record holds reviews and review comments
The record SHALL hold each submitted review of the ticket's pull requests, with its author, state, commit, time and text, and each review comment with its id, the review it belongs to, the comment it replies to, its file and line, its author, its times and its text. Reviews and review comments SHALL be marked as comments are: from a person, the factory, a bot, or unsure.

#### Scenario: A reply of the factory
- **WHEN** the record is taken after the factory replied in the thread of a review comment
- **THEN** the reply is in it, marked as the factory's, and so is the review GitHub made of it

### Requirement: A review vouches for itself only
A review that counts SHALL be vouched with its own text and review comments. A review that does not count, and the review comments in it, SHALL be held back. A review by someone who cannot start work SHALL NOT vouch for any other text: comments and reviews of others after the latest action of someone who can start work SHALL stay held back.

#### Scenario: Escape: a review by someone with read access
- **WHEN** a person with read access submits a review with a comment after the developer's last action
- **THEN** the review and its comment are listed as held back, and their text is not in the vouched part
- **AND** control: a review by a colleague with write access is in the vouched part

#### Scenario: A colleague's review does not vouch for others
- **WHEN** a person who is not on the list comments on the pull request, and then a colleague with write access submits a review
- **THEN** the record holds the colleague's review as vouched, and the person's comment stays held back

#### Scenario: The developer vouches for it
- **WHEN** the developer then comments
- **THEN** the person's comment is vouched in the new record
