# Spec Delta

## MODIFIED Requirements

### Requirement: The approval rule
An approval event SHALL be recorded for a pull request of a recorded ticket when someone who can start work adds the approval label to it, writes a comment on it that is exactly `approved`, apart from white space at its start and end, or submits an approving review on it when it is the spec pull request the factory opened for that ticket. The event SHALL name the pull request's head commit at the time it is read, and for a review the commit that GitHub names as reviewed.

#### Scenario: The approval label by the developer
- **WHEN** the developer adds the label `approved` to a ticket's draft pull request
- **THEN** one approval event is recorded with the head commit of that pull request

#### Scenario: The approval label by someone else
- **WHEN** a person who is not on the list adds the approval label
- **THEN** no approval event is recorded, and the poller logs that it ignored it

#### Scenario: The word in a sentence
- **WHEN** the developer comments "looks approved to me"
- **THEN** a comment event is recorded and no approval event

#### Scenario: The exact word
- **WHEN** the developer comments `approved` followed by a line break
- **THEN** one approval event is recorded, and no comment event for the same comment

#### Scenario: An approving review of the spec
- **WHEN** someone on the project's list submits an approving review on a ticket's spec pull request
- **THEN** one approval event is recorded with the commit that was reviewed, and no review event for the same review

#### Scenario: Escape: an approving review of a colleague
- **WHEN** a colleague with write access who is not on the list submits an approving review on the spec pull request
- **THEN** a review event is recorded and no approval event
- **AND** control: the same review by someone on the list is an approval

#### Scenario: An approving review of the code
- **WHEN** someone who can start work submits an approving review on a code pull request
- **THEN** a review event is recorded, as before

#### Scenario: A review that asks for changes
- **WHEN** the developer submits a review on the spec pull request that asks for changes or only comments, also with the text `approved`
- **THEN** a review event is recorded and no approval event

#### Scenario: Dismissed before it was read
- **WHEN** an approving review was dismissed on GitHub before the poller read it
- **THEN** no approval event is recorded

### Requirement: Reviews from people with write access
A submitted review on a pull request of a recorded ticket SHALL be recorded as an event when GitHub says its author has write or admin rights on the repo, or the author can start work. A review that is pending SHALL NOT be an event. One that is an approval by the approval rule SHALL be recorded as that and not as a review. The event SHALL name the review's commit and state.

#### Scenario: A colleague with write access
- **WHEN** a colleague who is not on the list and has write access submits a review with comments
- **THEN** one review event is recorded with that colleague as its author

#### Scenario: Someone with read access
- **WHEN** a person with read or triage rights submits a review
- **THEN** no event is recorded

#### Scenario: GitHub does not say
- **WHEN** GitHub refuses to say what rights the author has
- **THEN** no event is recorded, and the poller logs why

### Requirement: When unsure whose a comment is, it is ignored
A comment from the developer's account that is not known as the factory's own SHALL be ignored when it was created from 1 minute before to 5 minutes after the factory recorded a comment, to be posted under that account, for the same thread whose posting has neither been confirmed nor withdrawn. The same SHALL hold for a review from the developer's account, by the time it was submitted. It SHALL NOT be an event and SHALL NOT be held back, and the poller SHALL say on standard error, without its text, that it ignored it.

#### Scenario: Escape: the factory's comment changed by GitHub
- **WHEN** the factory is killed while posting a comment that GitHub stores with a changed text, and the poller then reads it
- **THEN** no event is recorded for it, and a line names the comment as ignored because it may be the factory's

#### Scenario: Control: the developer comments later
- **WHEN** the developer comments in that thread 10 minutes after that announcement
- **THEN** an event is recorded

#### Scenario: Someone else in that time
- **WHEN** a person on the project's list, who is not the developer, comments within that time
- **THEN** an event is recorded, because the factory posts as nobody on the list

#### Scenario: Escape: killed while replying
- **WHEN** the factory is killed after posting a reply in a review comment's thread and before recording its ids, and the poller then reads the review GitHub made of it
- **THEN** no event is recorded for that review, and a line names it as ignored because it may be the factory's

#### Scenario: The app posts
- **WHEN** the factory was killed while posting a comment with an app, and the developer comments in that thread a minute later
- **THEN** an event is recorded, because that comment of the factory's cannot be from the developer's account

#### Scenario: Escape: the app was configured in between
- **WHEN** the factory was killed while posting under the developer's account, an app is then configured, and the poller reads the comment that GitHub stored with a changed text
- **THEN** no event is recorded for it
- **AND** control: a comment of the developer's 10 minutes after that announcement is an event
