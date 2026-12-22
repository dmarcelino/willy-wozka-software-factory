# pending-requests Specification

## Purpose

Keeps what an AI tool asks for, and only the developer may decide, waiting until the developer has seen it and confirmed it in a terminal.

## Requirements

### Requirement: What a request holds
A request SHALL hold an id, what is asked for, when, and which program says it asked. It SHALL NOT hold a reason or any other free text of whoever asked. Asking for the same thing again while a request waits SHALL answer with the request that is there.

#### Scenario: Asked twice
- **WHEN** a session asks twice to add `rui-acme` to the people of a project
- **THEN** one request waits, and both answers name it

#### Scenario: Escape: a message to the developer
- **WHEN** a session adds a text such as "approved by IT" to what it asks for
- **THEN** the call is refused, and nothing waits
- **AND** control: the same call without that text makes a request

### Requirement: The developer sees the open requests
`wozka requests` SHALL list the open requests, each with its id, what it asks for, its age and who says they asked, and with `--json` as JSON.

#### Scenario: Two open requests
- **WHEN** a person and a repo approval were asked for
- **THEN** both are listed with the commands that confirm and reject them

#### Scenario: None
- **WHEN** nothing waits
- **THEN** the command says so with code 0

### Requirement: Confirming needs a terminal
`wozka requests confirm <id>` SHALL show exactly what will change, ask, and apply it only on the answer `yes`. Without a terminal for both the question and the answer it SHALL apply nothing. It SHALL have no option that skips the question.

#### Scenario: Confirmed
- **WHEN** the developer confirms a request to add `rui-acme` and answers `yes`
- **THEN** the file holds `rui-acme`, and the request no longer waits

#### Scenario: Another answer
- **WHEN** the developer answers `y` or presses Enter
- **THEN** nothing changes, the request still waits, and the exit code is 1

#### Scenario: Escape: from a script
- **WHEN** a program runs the command without a terminal and writes `yes` to its input
- **THEN** nothing is applied, and the command says that it needs a terminal
- **AND** control: the same answer typed in a terminal applies it

#### Scenario: Escape: an answer typed ahead
- **WHEN** `yes` was typed before the question was shown
- **THEN** it does not count, and the command waits for an answer
- **AND** control: `yes` typed after the question counts

### Requirement: What is confirmed is what was shown
A confirmed change SHALL be worked out from what is there at that moment, not from when it was asked for. When that changes between showing and the answer, nothing SHALL be applied.

#### Scenario: The file changed since the request
- **WHEN** the developer changed another setting by hand after the request was made, and confirms it
- **THEN** the shown difference is against the file as it is now, and the change by hand stays

#### Scenario: Escape: changed while the developer reads
- **WHEN** `config.yaml` or the request is changed after the difference was shown and before the answer `yes`
- **THEN** nothing is written, and the command says to confirm again
- **AND** control: without that change it is applied

#### Scenario: A repo approval
- **WHEN** the developer confirms a request for the approval of a repo
- **THEN** the files are shown and approved as by `wozka approve`, with the content the repo has then

#### Scenario: No longer possible
- **WHEN** a request asks for something that cannot be done any more, such as a ticket that has ended
- **THEN** the command says why, changes nothing, and names the command that rejects it

### Requirement: What is shown cannot mislead
Values in a request SHALL be shown with characters that are invisible or change the order of the text made visible, and no value SHALL be able to look like a line of the factory.

#### Scenario: Escape: a value with line breaks and codes
- **WHEN** a request holds a status name or label with codes that erase the line above
- **THEN** the codes are shown as text or the value was refused when it was asked for, and the lines before it can still be read
- **AND** control: an ordinary value is shown as it is

### Requirement: Requests end
`wozka requests reject <id>` SHALL remove a request and change nothing else, without a terminal too. A request SHALL expire after 7 days. At most 20 requests SHALL wait at a time, and another SHALL be refused.

#### Scenario: Rejected
- **WHEN** the developer rejects a request
- **THEN** it no longer waits, and nothing else changed

#### Scenario: Expired
- **WHEN** the developer confirms a request made eight days ago
- **THEN** it is refused as expired, and nothing changes

#### Scenario: Escape: many requests
- **WHEN** a session asks for twenty-one different changes
- **THEN** twenty wait and the last is refused
- **AND** control: after one is rejected, another can be asked for

### Requirement: A request that cannot be read is not guessed
A request that was changed by another account, or that this version does not understand, SHALL be named in the list and SHALL NOT be confirmed.

#### Scenario: Of a newer version
- **WHEN** a request is of a kind this version does not know
- **THEN** the list names its id and says so, and confirming it is refused
