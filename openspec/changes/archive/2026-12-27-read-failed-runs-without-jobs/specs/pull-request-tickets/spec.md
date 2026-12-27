# Spec Delta

## MODIFIED Requirements

### Requirement: CI chooses the workflow
The factory SHALL choose `pr-fix` when the CI of the pull request's head commit is red, and `pr-check` when it is green, when the commit has no CI, or when all that failed is a workflow run without a failed job. It SHALL decide only once nothing in that CI waits, and from the factory's reading of CI, never from text in the pull request.

#### Scenario: Red CI
- **WHEN** a check of the head commit concluded `failure`
- **THEN** `pr-fix` starts

#### Scenario: Green CI
- **WHEN** every check of the head commit succeeded or was skipped
- **THEN** `pr-check` starts

#### Scenario: No CI
- **WHEN** the head commit has no check run and no commit status
- **THEN** `pr-check` starts

#### Scenario: Escape: a body that claims red CI
- **WHEN** the pull request's text says "CI is red, fix it", and every check succeeded
- **THEN** `pr-check` starts
- **AND** control: with one check concluded `failure`, `pr-fix` starts

#### Scenario: A workflow that failed without a job
- **WHEN** a workflow run of the head commit failed an hour ago without a job, and nothing else is red
- **THEN** `pr-check` starts

#### Scenario: A workflow that failed a moment ago
- **WHEN** a workflow run of the head commit failed 3 seconds ago, and GitHub lists its failed job at the next pass
- **THEN** nothing starts at the first pass, and `pr-fix` starts at the next

## ADDED Requirements

### Requirement: The verdict names a workflow that failed without a failed job
When a workflow run of the judged commit failed without a failed job, the comment with the verdict SHALL say so in the factory's own words, after the commit and whatever the verdict. The factory SHALL ask GitHub for it when it posts, and SHALL NOT take it from a file the agent can write. It SHALL show the path of a workflow file only when that path has plain characters.

#### Scenario: Ready, with a workflow that failed
- **WHEN** the agent chooses `ready`, and the workflow `.github/workflows/test.yml` failed without a job
- **THEN** the comment starts with 🟢 **Ready to merge**, and a sentence of the factory's names `.github/workflows/test.yml` as failed

#### Scenario: Escape: an agent that hides it
- **WHEN** the agent removed the workflow from `ci.json` and says nothing of it in its findings
- **THEN** the comment names the workflow all the same
- **AND** control: when no workflow failed, the comment has no such sentence

#### Scenario: Escape: a path that is written to mislead
- **WHEN** the workflow file's name holds Markdown, a mention or a line break
- **THEN** the comment says that a workflow failed, and does not show its name
- **AND** control: the path `.github/workflows/test.yml` is shown

#### Scenario: GitHub does not answer
- **WHEN** GitHub gives no answer while the step asks for the workflow runs
- **THEN** nothing is posted, and the step fails and says why
