# Spec Delta

## ADDED Requirements

### Requirement: The record of a Jira ticket
The record of a Jira ticket SHALL hold the issue's summary, description and comments as plain text with Markdown, its labels, its issue type and its components, and the reviews of its pull requests on GitHub. An attachment, an image or a part the factory does not know SHALL be named and not fetched. A mention SHALL be shown by the person's name.

#### Scenario: Triggered
- **WHEN** the developer triggers `PLAT-7`, a "Bug" of the component "Billing" with a table and an attached picture in its description
- **THEN** the record holds the text of the table, says that there is a picture, and holds the type "Bug" and the component "Billing"

#### Scenario: A part the factory does not know
- **WHEN** the description holds a part that Jira added later
- **THEN** the text in it is in the record, and reading does not fail

### Requirement: Issue type and components as last vouched
The record SHALL hold the issue type and the components as they were at the last action of someone who can start work. A later change SHALL be taken only with that person's next action. A change made by someone who can start work SHALL count as such an action for that value.

#### Scenario: Escape: a type changed after the trigger
- **WHEN** the developer triggers `PLAT-7` as a "Story", and someone who cannot start work changes its type to "Task" before triage starts
- **THEN** the record holds "Story"
- **AND** control: once the developer comments, the record holds "Task"

### Requirement: Edits of comments in Jira
A comment in Jira that was changed after the authorized action SHALL be judged by who changed it last. When that is someone who cannot start work, the text of the last record SHALL stay vouched. Without an earlier record the comment SHALL be held back.

#### Scenario: Escape: the developer's comment changed by someone else
- **WHEN** an administrator who cannot start work changes the developer's comment after the last record
- **THEN** the record keeps the earlier text, and lists the change as held back
- **AND** control: the developer's own change is taken with their next comment

## MODIFIED Requirements

### Requirement: Later text of others is held back
A comment written or edited after the authorized action by someone who cannot start work SHALL NOT be in the record's vouched part. It SHALL be listed as held back, with its id, author and time, until someone who can start work acts again. In Jira, an answer by someone who can inform SHALL vouch for that person's own text only.

#### Scenario: A comment after the trigger
- **WHEN** a colleague who is not on the list comments after the developer triggered the ticket
- **THEN** that comment is listed as held back and not as vouched

#### Scenario: The developer answers later
- **WHEN** the developer then comments
- **THEN** the new record holds the colleague's comment as vouched, and nothing is held back

#### Scenario: An old comment edited
- **WHEN** a colleague edits a comment of theirs that was vouched, after the developer's last action
- **THEN** the vouched part keeps the earlier text, and the edit is listed as held back

#### Scenario: Escape: someone else's text beside an answer
- **WHEN** triage asked questions on `PLAT-7`, a person who cannot edit the issue comments, and then a colleague who can edit it answers
- **THEN** the new record holds the colleague's answer as vouched, and the other person's comment stays held back
- **AND** control: when the developer answers instead, both are vouched

#### Scenario: The description completed as an answer
- **WHEN** the colleague who can edit the issue changed the description after the questions, and then says so in a comment
- **THEN** the new record holds the new description as vouched

### Requirement: A changed ticket text is not taken without a sign
When the ticket's text differs from the last record, the new text SHALL be taken as vouched only when GitHub shows no change to the ticket after the authorized action, or when Jira's change history shows that every change of the text since then was made by someone who can start work. Otherwise the earlier text SHALL stay vouched and the new one SHALL be listed as held back.

#### Scenario: The text was changed after the comment
- **WHEN** a person changes the ticket's text after the developer's comment and before the poller reads it
- **THEN** the record keeps the text from before, and the change is held back

#### Scenario: The first record
- **WHEN** there is no record yet and the text was changed between the trigger and the read
- **THEN** the text as read is taken, and the record says that a change within that time cannot be seen

#### Scenario: Escape: a Jira description changed before the first record
- **WHEN** the developer triggers `PLAT-7`, and someone who cannot start work changes its description before the poller reads it
- **THEN** the first record holds the description from before the change, as Jira's history gives it, and lists the change as held back
- **AND** control: a change by the developer in the same moment is in the record as vouched

### Requirement: The record holds the issue's labels and who added them
The record SHALL say whether the ticket is a pull request, and SHALL hold the labels on the issue when it is taken, each with whether its latest addition was by someone who can start work, decided by GitHub's numeric user id from the issue's events, or by the Jira account id from the issue's change history. A label whose adder GitHub or Jira does not tell SHALL count as added by someone who cannot start work.

#### Scenario: Labels at the trigger
- **WHEN** the developer triggers issue 12, which carries `bug` added by the developer and `ui` added by someone else
- **THEN** the record holds `bug` as added by someone who can start work, and `ui` as added by someone who cannot

#### Scenario: Removed and added again
- **WHEN** the developer added `wozka:bugfix`, someone else removed it and added it again, and the developer comments
- **THEN** the record holds `wozka:bugfix` as added by someone who cannot start work

#### Scenario: Adder not told
- **WHEN** GitHub's events do not name who added a label
- **THEN** the record holds it as added by someone who cannot start work

#### Scenario: A pull request
- **WHEN** the developer triggers pull request 31
- **THEN** the record says that the ticket is a pull request
