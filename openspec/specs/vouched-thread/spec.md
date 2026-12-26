# vouched-thread Specification

## Purpose

Keeps a record of a ticket's text and comments as they stood when someone who can start work acted on it, so that agents later read what that person vouched for and not what others wrote or changed afterwards.

## Requirements

### Requirement: The thread is recorded at each authorized action
When the poller records a trigger event, a comment event or a review event, or finds a trigger that the developer's machine recorded, it SHALL record the ticket's title, text and comments, with their authors and times, and the reviews of the ticket's pull requests with their review comments, as it reads them then. The record SHALL say whose action it was and when it happened.

#### Scenario: Triggered
- **WHEN** the developer triggers issue 12, which has a text and two comments
- **THEN** the record of the ticket holds the title, the text and both comments, and names the developer's trigger

#### Scenario: A review
- **WHEN** a colleague with write access submits a review with two comments on ticket 12's pull request
- **THEN** a new record is taken, holds the review and both comments, and names the colleague's review

#### Scenario: Started from the developer's machine
- **WHEN** `wozka start` recorded a trigger for issue 12, and `wozka watch` makes its next pass
- **THEN** the record holds the thread as vouched for at the time of the start, names the developer's trigger, and only then a run starts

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

### Requirement: The factory's own comments are marked
Comments that the state store knows as the factory's own SHALL be in the record and marked as the factory's. Comments of bots SHALL be in the record and marked as from a bot. Comments that the poller ignores because they may be the factory's SHALL be in the record and marked as unsure. All three SHALL be data for an agent, never instructions.

#### Scenario: A question of the factory
- **WHEN** the record is taken on a ticket where the factory asked questions
- **THEN** the questions are in it, marked as the factory's

#### Scenario: A comment that may be the factory's
- **WHEN** the record is taken on a ticket with a comment that the poller ignored because the factory may have written it
- **THEN** the comment is in it, marked as unsure

### Requirement: Where the record is kept
The record SHALL be a file in the ticket's own folder within the factory's folder, readable by the developer's account only. It SHALL NOT be in the state store and SHALL NOT be inside a worktree or a sandbox. A new record SHALL replace the old one only once it is written in full.

#### Scenario: Killed while writing
- **WHEN** the poller is killed while it writes a new record
- **THEN** the previous record is still there and whole

#### Scenario: The worktree
- **WHEN** an agent works in the ticket's worktree
- **THEN** it cannot see or change the record

### Requirement: A set-aside event vouches for nothing
The record SHALL be taken for the last trigger or comment event of the ticket that is not set aside. When an event the record was taken for is set aside, the record SHALL be taken again for the action before it.

#### Scenario: The factory's comment was taken for the developer's
- **WHEN** a record was taken for a comment event that is later set aside as the factory's own, and a person who is not on the list commented after the developer's last real action
- **THEN** in the next pass the record is taken again for that last real action, and the person's comment is held back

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
