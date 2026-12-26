# usage-budget Specification

## Purpose

Keeps part of the developer's Claude plan free for the developer's own work, and lets the factory stop at a limit of the plan and go on after it by itself.

## Requirements

### Requirement: A share of the plan is left to the developer
The factory SHALL start no new run while the plan's five-hour or weekly limit is known to be used up to the share that the budget names for it, or beyond. That SHALL hold until that limit resets, for every ticket on the machine. A run that began its work before SHALL go on. The budget SHALL be compared as it is configured at that moment.

#### Scenario: Over the share
- **WHEN** the budget for five hours is 80, 83% is known to be used, and the limit resets at 15:00
- **THEN** no run starts for any ticket before 15:00, the events stay new, and they start their runs at a pass after it

#### Scenario: Under the share
- **WHEN** 79% of the five-hour limit and 40% of the weekly limit are used, and both shares are 80
- **THEN** runs start

#### Scenario: A run that is at work
- **WHEN** a run's second agent step begins and 85% is used
- **THEN** the step runs

#### Scenario: The share is raised
- **WHEN** runs are held at 83%, and the developer sets the share to 95
- **THEN** runs start at the next pass

### Requirement: The factory asks how much is used
Before an agent step the factory SHALL ask Claude Code, in the ticket's sandbox and without using a model, how much of the five-hour and the weekly limit is used and when each resets, unless it learned that within the last 5 minutes. Use by the developer or on another machine SHALL count as well. When the first agent step of a run finds a share reached, the run SHALL end there, before a model is used, and wait.

#### Scenario: The developer used the plan
- **WHEN** the developer's own sessions used 85% of the five-hour limit, and a run begins its first agent step
- **THEN** the step uses no model, the run waits for the reset, and no other run starts before it

#### Scenario: Asked a moment ago
- **WHEN** a step begins 2 minutes after the figures were read
- **THEN** they are not asked for again

### Requirement: Without figures the factory goes on
When the figures cannot be read, because Claude Code gives none, gives them in another form or does not answer within 15 seconds, the step SHALL run, and the status SHALL say that the use of the plan is not known. The cap on runs SHALL hold all the same.

#### Scenario: An API key
- **WHEN** sbx is signed in to Claude with an API key, for which there are no limits of a plan
- **THEN** steps run, and the status says that the use of the plan is not known

#### Scenario: Another form
- **WHEN** Claude Code answers without a figure for five hours
- **THEN** the step runs, and nothing is recorded for five hours

### Requirement: Figures from a sandbox are bounded
The figures come from a sandbox, where an agent can replace programs. The factory SHALL take a figure only when it is a number from 0 up and its reset is a time ahead, SHALL never hold runs for longer than 5 hours for the five-hour limit and 7 days for the weekly one from when a figure was first read, and until a limit resets SHALL never replace its figure with a lower one or its reset with another. No other text from the answer SHALL be kept or shown.

#### Scenario: Escape: a reset far away
- **WHEN** a program in a sandbox claims that the five-hour limit is used up and resets in a year
- **THEN** runs are held for at most 5 hours
- **AND** control: a reset in 2 hours holds them for 2 hours

#### Scenario: Escape: a lower figure
- **WHEN** 90% is known, and a program in another ticket's sandbox claims 1% before the reset
- **THEN** runs stay held
- **AND** control: 1% read after the reset lets runs start

#### Scenario: Escape: a figure that is no number
- **WHEN** a program in a sandbox answers with a text where a figure belongs
- **THEN** nothing of it is recorded or printed, and the step runs
- **AND** control: a number in its place is recorded

### Requirement: The factory stops at a limit of the plan
A run SHALL stop when Claude Code ends a step because a limit was reached, when a limit is known to be used up at the start of a step, and when Claude Code says during a step that it uses paid extra usage. Its sandbox SHALL be stopped and checked as after every step, and Archon SHALL neither try the step again nor wait for the reset itself.

#### Scenario: The limit is reached during a step
- **WHEN** the five-hour limit is reached in the middle of an agent step
- **THEN** the run ends, no later step runs, and no run starts for any ticket before the reset

#### Scenario: Extra usage is switched on
- **WHEN** the plan allows paid extra usage and Claude Code says that it began to use it
- **THEN** the step ends, and the run waits as at any limit

#### Scenario: Used up between two steps
- **WHEN** the figures read before a run's third step say 100%
- **THEN** that step does not start, and the run waits for the reset

### Requirement: A limit that is not the whole plan's holds one run
When a step ends at a limit that is neither the five-hour nor the weekly one, such as a limit for one model, only that run SHALL wait, until the reset that was named and for at most 7 days. When no limit of the plan was named, as when requests are throttled, only that run SHALL wait, for 15 minutes.

#### Scenario: A weekly limit for one model
- **WHEN** a step ends at the weekly limit of one model
- **THEN** that run waits for its reset, and runs of other tickets start

#### Scenario: Throttled
- **WHEN** a step ends because requests were throttled, with no limit of the plan
- **THEN** that run is continued after 15 minutes

### Requirement: A run that met a limit goes on by itself
After the wait, `wozka watch` SHALL continue the run once, for the same event and the same workflow, also when it was not running at the reset. The ticket SHALL get no comment about the wait, and the run SHALL NOT count as failed. A merge or close of the ticket meanwhile SHALL end it as usual, without continuing the run. Each run SHALL still count for the circuit breaker.

#### Scenario: After the reset
- **WHEN** a `bugfix` run of ticket 12 met the five-hour limit, which has reset
- **THEN** `bugfix` is continued for ticket 12, and the ticket holds no comment that the work failed

#### Scenario: Stopped over the weekend
- **WHEN** the limit reset while `wozka watch` was not running
- **THEN** the run is continued after the next start

#### Scenario: A triage
- **WHEN** a triage meets a limit
- **THEN** the ticket is not told that triage did not finish, and triage is continued after the reset

#### Scenario: Closed while it waits
- **WHEN** the issue is closed before the reset
- **THEN** the ticket ends at the next pass, and nothing is continued

### Requirement: A cap on runs per machine
The factory SHALL admit at most as many runs within 24 hours as the budget's `runs` says, for all tickets together, counted from its own records and never from a sandbox. A run over it SHALL NOT start, its event SHALL stay new, and it SHALL start once an earlier run is more than 24 hours old.

#### Scenario: The cap is reached
- **WHEN** `runs` is 100, 100 runs were admitted in the last 24 hours, and a ticket is triggered
- **THEN** no run starts, no ticket is paused, and the run starts when the oldest of them is more than 24 hours old

#### Scenario: Escape: a sandbox that hides its use
- **WHEN** programs in sandboxes always claim that 0% is used, and the cap is reached
- **THEN** no run starts
- **AND** control: with a higher cap the next run starts

### Requirement: The developer can make the factory look again
`wozka resume --usage` SHALL forget what is known of the plan's use, and end the wait of runs that met a limit, so that the next run reads the figures anew. It SHALL change neither the budget nor the count of runs. No tool of the MCP server SHALL do it.

#### Scenario: More was bought
- **WHEN** runs are held until Friday, the developer moved to a larger plan and runs `wozka resume --usage`
- **THEN** the next pass starts a run, which reads the figures before it uses a model

#### Scenario: Still used up
- **WHEN** the developer does the same and the plan is still used up
- **THEN** the next run ends before it uses a model, and runs are held again

#### Scenario: With a ticket
- **WHEN** `--usage` is given together with a ticket
- **THEN** the command refuses with code 2 and changes nothing

### Requirement: Codex is outside the Claude plan
Before a step of Codex the factory SHALL NOT ask how much of the Claude plan is used, and a limit of that plan SHALL NOT stop the step. New runs SHALL be held by the budget all the same, whichever agents their workflows use, and a run with steps of Codex SHALL count for the cap on runs.

#### Scenario: The plan is used up during a run
- **WHEN** 100% of the five-hour limit is used, and the next step of a run is for Codex
- **THEN** the step runs, and a step of Claude Code after it waits for the reset

#### Scenario: A new run
- **WHEN** runs are held at 83% with a budget of 80, and an event would start a workflow that has only steps of Codex
- **THEN** it does not start before the reset

### Requirement: The defaults come from measured runs
The defaults of the budget SHALL be chosen from the figures of real tickets. The documentation SHALL name those figures: for each workflow the number of runs, their time and tokens, and the date. It SHALL say that another repo gives other figures. It SHALL NOT name the plan of the account that was measured, nor the share of its limits that the runs used, and SHALL say that it leaves them out.

#### Scenario: A developer chooses a budget
- **WHEN** a developer reads `docs/usage.md`
- **THEN** it says what a run of each measured workflow used, and when, how the defaults follow from that, and that the plan and the share of its limits are left out

#### Scenario: A workflow that was not measured
- **WHEN** no real run of a workflow was measured
- **THEN** the documentation says so, and gives no figure for it
