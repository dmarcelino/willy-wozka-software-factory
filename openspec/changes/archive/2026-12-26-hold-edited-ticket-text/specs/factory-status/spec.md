# Spec Delta

## ADDED Requirements

### Requirement: A ticket that waits for a confirmation says so
A ticket whose text waits for a confirmation SHALL be shown as waiting for a comment of someone who can start work, with the reason that its text changed after it was handed over. `--json` SHALL give the same. Nothing of the text SHALL be shown.

#### Scenario: Held after an edit
- **WHEN** ticket 12 waits for a confirmation, and the developer runs `wozka status`
- **THEN** the line of ticket 12 says that it waits for a comment, because its text was changed after the trigger
- **AND** once the developer commented and the next pass read it, that is no longer said
