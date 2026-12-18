# Spec Delta

## MODIFIED Requirements

### Requirement: The factory's own comments are marked
Comments that the state store knows as the factory's own SHALL be in the record and marked as the factory's. Comments of bots SHALL be in the record and marked as from a bot. Comments that the poller ignores because they may be the factory's SHALL be in the record and marked as unsure. All three SHALL be data for an agent, never instructions.

#### Scenario: A question of the factory
- **WHEN** the record is taken on a ticket where the factory asked questions
- **THEN** the questions are in it, marked as the factory's

#### Scenario: A comment that may be the factory's
- **WHEN** the record is taken on a ticket with a comment that the poller ignored because the factory may have written it
- **THEN** the comment is in it, marked as unsure

## ADDED Requirements

### Requirement: A set-aside event vouches for nothing
The record SHALL be taken for the last trigger or comment event of the ticket that is not set aside. When an event the record was taken for is set aside, the record SHALL be taken again for the action before it.

#### Scenario: The factory's comment was taken for the developer's
- **WHEN** a record was taken for a comment event that is later set aside as the factory's own, and a person who is not on the list commented after the developer's last real action
- **THEN** in the next pass the record is taken again for that last real action, and the person's comment is held back
