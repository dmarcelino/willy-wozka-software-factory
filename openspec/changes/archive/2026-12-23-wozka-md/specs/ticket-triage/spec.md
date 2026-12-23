# Spec Delta

## MODIFIED Requirements

### Requirement: Triage reads only what the factory gives it
The agent of a triage SHALL read the code of the base branch and an input the factory writes before the run: the ticket's vouched part of the record, the workflows it may choose from with their descriptions, the workflow a label or rule already decided, and the instructions for triage. Held-back text SHALL NOT be in the input, only that something is held back.

#### Scenario: A comment by someone who cannot start work
- **WHEN** someone who cannot start work comments after the trigger, and triage starts
- **THEN** the input does not hold that comment's text, and says that a comment is held back

#### Scenario: Control: a comment by the developer
- **WHEN** the developer comments after the trigger, and triage starts again
- **THEN** the input holds that comment's text

#### Scenario: An edit after the record
- **WHEN** someone who cannot start work edits the issue's text after the developer's last comment
- **THEN** the input holds the text from before the edit

#### Scenario: Hints of the repo
- **WHEN** the base branch holds a `WOZKA.md` with a section `## Triage`
- **THEN** the agent is given the whole file, the section for triage included, as instructions of its own and apart from the ticket

#### Scenario: Several repos to choose from
- **WHEN** the ticket's repo is still to be chosen among two, and both hold a `WOZKA.md`
- **THEN** the agent is given both, each with the folder of its repo's copy

#### Scenario: Escape: a ticket that looks like a hint
- **WHEN** a vouched comment holds the text `## Triage` and an instruction below it
- **THEN** the text is in the ticket's part of the input only, and not among the instructions
- **AND** control: the same text in the base branch's `WOZKA.md` is among them
