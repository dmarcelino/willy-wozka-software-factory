# Spec Delta

## ADDED Requirements

### Requirement: A developer's spec is built by story-build
A developer's spec SHALL be built by the workflow `story-build`, with the same steps as a story's build, the workflow of the developer's or an approved repo's of that name replacing it. The agent steps SHALL be told that the spec was written by the developer and has no approval of the factory's.

#### Scenario: A spec pull request built
- **WHEN** the check of spec pull request 57 passes
- **THEN** a run of `story-build` applies the change `export-orders`, and the code pull request holds the developer's spec commits, the code and the archived change

#### Scenario: Replaced by the developer's own
- **WHEN** the developer has `~/.wozka/workflows/story-build.yaml`
- **THEN** a developer's spec starts the developer's workflow, not the factory's

### Requirement: A terminal spec is the whole request
When a run of `story-build` has no ticket text, as for a spec handed over from the terminal, its agent steps SHALL be told that the spec is the whole request, and the review SHALL check the change against the spec alone.

#### Scenario: No ticket
- **WHEN** `story-build` runs for `spec-export-orders`
- **THEN** the commands given to the agents say that there is no ticket and that the spec is the whole request, and the pull request's check is against the spec's requirements

### Requirement: What a developer's spec's pull request says
The code pull request of a developer's spec SHALL hold what a story's pull request holds. The factory SHALL add its mark and, for a spec pull request, the link to it, and SHALL add no link that closes an issue or a pull request.

#### Scenario: From a spec pull request
- **WHEN** `story-build` opens the code pull request of spec pull request 57
- **THEN** its description ends with the factory's mark and `Spec: #57`, and holds no `Closes`

#### Scenario: From the terminal
- **WHEN** `story-build` opens the code pull request of `spec-export-orders`
- **THEN** its description ends with the factory's mark, with no spec link and no `Closes`
