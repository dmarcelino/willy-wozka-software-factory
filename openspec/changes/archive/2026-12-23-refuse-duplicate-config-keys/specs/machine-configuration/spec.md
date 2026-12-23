# Spec Delta

## ADDED Requirements

### Requirement: A key that is there twice is refused
A file in which one map holds the same key twice SHALL be refused at every level, wherever the factory reads it. Two spellings of the same key, such as with and without quotes, SHALL count as the same. The message SHALL name the key and the line of each, and SHALL NOT show their values. Nothing SHALL be watched then.

#### Scenario: At the top
- **WHEN** the file holds `interval: 30` in line 3 and `"interval": 60` in line 9
- **THEN** it is refused, and the message names `interval` and the lines 3 and 9

#### Scenario: Escape: a second list of people
- **WHEN** a project holds `people: [rui-acme]` and further down `people: [mallory]`
- **THEN** the file is refused, and `mallory` cannot start work
- **AND** control: with one `people` that holds both names, the file is accepted

#### Scenario: The same owner twice
- **WHEN** `apps` holds `acme` twice, in the same spelling and with two ids
- **THEN** the file is refused, and the factory posts with neither app

#### Scenario: One line of JSON
- **WHEN** the file is one line of JSON in which `limits` holds `runs` twice
- **THEN** it is refused, and the message names `runs`

#### Scenario: Added while the watcher runs
- **WHEN** `wozka watch` runs and the developer saves a file with `limits` twice
- **THEN** no run starts and no comment is posted until the file is corrected, and the message says why

### Requirement: The same key in different places is allowed
The factory SHALL refuse a key only when the same map holds it twice. The same key in two maps, text that looks like a key, and a key that overrides a merged value SHALL NOT count as double.

#### Scenario: Two projects
- **WHEN** two projects each hold `people`, and `runs` and `comments` each hold `hour`
- **THEN** the file is accepted

#### Scenario: Text that looks like a key
- **WHEN** a comment, a quoted text or a text over several lines holds `interval: 60`, and the file sets `interval` once
- **THEN** the file is accepted, with that one value

#### Scenario: A merged value
- **WHEN** a project takes over another one with `<<: *shop` and sets its own `repo`
- **THEN** the file is accepted, and its own `repo` counts

### Requirement: A key that cannot be checked is refused
When a key is written in a form in which the factory cannot tell whether it is there twice, the file SHALL be refused. The message SHALL say that a key has to be written as `name: value`, and SHALL name the key when the factory knows it.

#### Scenario: Another form for a key
- **WHEN** a project holds `people: [rui-acme]`, and further down the form with a question mark, `? people`
- **THEN** the file is refused, and the message asks to write each key as `name: value`
