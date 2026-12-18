# Spec Delta

## MODIFIED Requirements

### Requirement: An approval is for exactly one content
The factory SHALL keep which content of a repo the developer approved, of which kind it is, and when. Content that differs in any way from what was approved, or is of another kind, SHALL NOT count as approved. An approval SHALL count until it is taken back.

#### Scenario: Approved content
- **WHEN** the developer approved a content of a repo
- **THEN** that content counts as approved for that repo, and for no other repo

#### Scenario: The content changes
- **WHEN** the content of a repo differs from what was approved
- **THEN** it does not count as approved

#### Scenario: Two versions in use
- **WHEN** the developer approves a new content while a ticket still has the previously approved one in its worktree
- **THEN** both count as approved

#### Scenario: Another kind
- **WHEN** a content was approved as a repo's `.wozka/sandbox.yaml`
- **THEN** the same fingerprint does not count as approved for its `.archon/` folder

#### Scenario: Taken back
- **WHEN** the approvals of a repo are taken back
- **THEN** none of its contents counts as approved, and those of other repos still do

#### Scenario: Approved with an older version
- **WHEN** a newer factory opens a state in which a `.wozka/sandbox.yaml` was approved by an older version
- **THEN** that content still counts as approved
