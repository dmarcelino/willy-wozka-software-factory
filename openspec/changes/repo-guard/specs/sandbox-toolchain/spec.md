# Spec Delta

## MODIFIED Requirements

### Requirement: Only what the developer approved
The factory SHALL NOT make or start a sandbox for a repo with a `.wozka/sandbox.yaml`, unless the developer approved exactly that content for that repo.

#### Scenario: Not approved
- **WHEN** the base branch holds the file and it was not approved
- **THEN** no sandbox starts, and the error shows the sites and tools it asks for and the command that approves them

#### Scenario: Changed since the approval
- **WHEN** the file on the base branch has changed since it was approved
- **THEN** the next start is refused until the new content is approved

#### Scenario: Approved for another repo
- **WHEN** the same content was approved for another repo only
- **THEN** no sandbox starts
