# Spec Delta

## ADDED Requirements

### Requirement: The defaults come from measured runs
The defaults of the budget SHALL be chosen from the figures of real tickets. The documentation SHALL name those figures: for each workflow the number of runs, their time and tokens, and the date. It SHALL say that another repo gives other figures. It SHALL NOT name the plan of the account that was measured, nor the share of its limits that the runs used, and SHALL say that it leaves them out.

#### Scenario: A developer chooses a budget
- **WHEN** a developer reads `docs/usage.md`
- **THEN** it says what a run of each measured workflow used, and when, how the defaults follow from that, and that the plan and the share of its limits are left out

#### Scenario: A workflow that was not measured
- **WHEN** no real run of a workflow was measured
- **THEN** the documentation says so, and gives no figure for it
