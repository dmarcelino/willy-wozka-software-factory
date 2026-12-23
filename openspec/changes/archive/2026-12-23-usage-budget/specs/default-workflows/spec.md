# Spec Delta

## ADDED Requirements

### Requirement: A continued run goes on with what is there
When a run is continued, the factory SHALL say so in a file that every agent step of its own workflows for work reads. Those agents SHALL be told to look at what the earlier run left in the worktree and its commits, and to go on from there. The proposal step SHALL NOT make a second OpenSpec change beside one the earlier run made. The build of a story whose change the earlier run already archived SHALL go on to the review, which SHALL NOT archive it again.

#### Scenario: A proposal that was cut off
- **WHEN** a `story` run met a limit after its agent had made the change `add-export`, and is continued
- **THEN** the agent is told that an earlier run may have left a change, and to finish that one

#### Scenario: Cut off after the archive
- **WHEN** a `story-build` run met a limit after its review had archived the change, and is continued
- **THEN** the apply step is told that an archived change was built already and does not stop for it, and the pull request can be opened

#### Scenario: A first run
- **WHEN** a run is not continued
- **THEN** the file is not there, also when an earlier run of the ticket had it
