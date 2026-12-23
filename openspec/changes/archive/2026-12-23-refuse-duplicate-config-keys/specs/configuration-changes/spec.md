# Spec Delta

## ADDED Requirements

### Requirement: A file with a key twice is left alone
When a map in the file holds a key twice, at any level, the command and the MCP server SHALL neither show the settings nor change one. The answer SHALL be the message that `wozka watch` gives, and the file SHALL stay as it was: which of the two is meant is for the developer to say, in an editor.

#### Scenario: Another setting is changed
- **WHEN** a project holds `people` twice, and the developer sets `interval`
- **THEN** the file is unchanged, and the message names `people` and both lines

#### Scenario: Through the MCP server
- **WHEN** `limits` holds `runs` twice, and a session asks for the settings or for a change
- **THEN** it gets the same message, and no request is made
