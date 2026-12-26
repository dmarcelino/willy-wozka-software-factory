# Spec Delta

## MODIFIED Requirements

### Requirement: A changed ticket text is not taken without a sign
When the ticket's text differs from the last record, the new text SHALL be taken as vouched only when GitHub shows no change to the ticket after the authorized action, or when Jira's change history shows that every change of the text since then was made by someone who can start work. Otherwise the earlier text SHALL stay vouched and the new one SHALL be listed as held back. Without an earlier text, as for the first record of a ticket on GitHub, the rules for the first record SHALL hold.

#### Scenario: The text was changed after the comment
- **WHEN** a person changes the ticket's text after the developer's comment and before the poller reads it
- **THEN** the record keeps the text from before, and the change is held back

#### Scenario: The first record
- **WHEN** there is no record yet, and somebody who cannot start work changed the text between the trigger and the read
- **THEN** the text as read is not taken, and the record waits for a confirmation

#### Scenario: Escape: a Jira description changed before the first record
- **WHEN** the developer triggers `PLAT-7`, and someone who cannot start work changes its description before the poller reads it
- **THEN** the first record holds the description from before the change, as Jira's history gives it, and lists the change as held back
- **AND** control: a change by the developer in the same moment is in the record as vouched

## ADDED Requirements

### Requirement: The first record looks at who edited
Before the first record of a ticket on GitHub takes the title and text, the factory SHALL ask GitHub who edited them. It SHALL take them only when every edit of the text and every change of the title at or after the authorized action was made by someone who can start work, compared by numeric user id. An editor GitHub does not name, and an app or bot, SHALL count as someone who cannot.

#### Scenario: Nobody edited
- **WHEN** the developer triggers issue 12, whose text was last edited the day before
- **THEN** the record holds the title and text, and does not wait

#### Scenario: Escape: an edit while the watcher was off
- **WHEN** an outsider edits the text of issue 12 after the developer triggered it and before the first read
- **THEN** the record waits for a confirmation, and does not hold the text
- **AND** control: the same edit by the developer is in the record as vouched

#### Scenario: Escape: an edit hidden behind a later one
- **WHEN** an outsider edits the text after the trigger, and then the developer edits it too, before the first read
- **THEN** the record waits for a confirmation

#### Scenario: Escape: only the title
- **WHEN** an outsider changes the title of issue 12 after the trigger, and not its text
- **THEN** the record waits for a confirmation

#### Scenario: In the same second
- **WHEN** GitHub gives the outsider's edit the same time as the trigger
- **THEN** the record waits for a confirmation

#### Scenario: A pull request
- **WHEN** the developer triggers a pull request, and its author, who cannot start work, edits its description before the first read
- **THEN** the record waits for a confirmation

### Requirement: Without the edits any later change counts
When GitHub refuses to show the edits, or shows fewer than there were since the authorized action, the first record SHALL take the title and text only when GitHub shows no change to the ticket after that action. When GitHub gives no answer, no record SHALL be taken, and it SHALL be tried again at the next pass.

#### Scenario: Escape: the edits are refused
- **WHEN** GitHub refuses the question for the edits, and the issue was last changed after the trigger
- **THEN** the record waits for a confirmation
- **AND** control: when the issue was last changed by the trigger itself, the record holds the text

#### Scenario: Too many edits to read
- **WHEN** more edits were made after the trigger than the factory reads
- **THEN** the record waits for a confirmation

#### Scenario: No answer
- **WHEN** GitHub does not answer the question for the edits
- **THEN** no record is written, no run starts, and the next pass asks again

### Requirement: A record that waits for a confirmation
A record that waits for a confirmation SHALL say so, SHALL hold neither the title nor the text, and SHALL list the change as held back with its time and, when known, its editor. The next action of someone who can start work SHALL take a new record by the rules for the first one, with that action in the place of the trigger. A review by someone who cannot start work SHALL NOT confirm the text.

#### Scenario: Confirmed
- **WHEN** the record of issue 12 waits, and the developer comments
- **THEN** the new record holds the title and text as they stand, names the developer's comment, and no longer waits

#### Scenario: Escape: a comment of the outsider
- **WHEN** the record of issue 12 waits, and the outsider who edited it comments
- **THEN** the record still waits, and the comment is listed as held back
- **AND** control: a comment of the developer confirms it

#### Scenario: Started from the developer's machine
- **WHEN** `wozka start` kept the text of issue 12, and an outsider edits it before the next pass
- **THEN** the record keeps the text of the start, lists the edit as held back, and does not wait
