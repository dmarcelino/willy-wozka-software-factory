# Spec Delta

## ADDED Requirements

### Requirement: The defaults come from measured runs
The defaults of the budget SHALL be chosen from the figures of real tickets. The documentation SHALL name those figures: for each workflow the number of runs, their time and tokens, and the share of the limits they used, with the kind of plan and the date. It SHALL say that another plan or repo gives other figures.

#### Scenario: A developer chooses a budget
- **WHEN** a developer reads `docs/usage.md`
- **THEN** it says what a run of each measured workflow used, on which kind of plan and when, and how the defaults follow from that

#### Scenario: A workflow that was not measured
- **WHEN** no real run of a workflow was measured
- **THEN** the documentation says so, and gives no figure for it
