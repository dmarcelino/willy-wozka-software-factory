# Spec Delta

## ADDED Requirements

### Requirement: Only the two agents
Before every run, the factory SHALL refuse a workflow in which a step, or the workflow for its steps, names a `provider` other than `claude` and `codex`. The refusal SHALL start nothing and count nothing.

#### Scenario: Another provider
- **WHEN** a workflow has a step with `provider: pi`
- **THEN** no run starts, and the message names the step and the two agents

#### Scenario: For the whole workflow
- **WHEN** a workflow has `provider: codex` at the top, and one of its steps has `provider: claude`
- **THEN** that step runs Claude Code, and its other agent steps run Codex

### Requirement: No option that Codex ignores
Before every run, the factory SHALL refuse a step for Codex with `allowed_tools`, `denied_tools`, `fallbackModel` or `maxBudgetUsd`, because the engine does not apply them to Codex. The message SHALL name the step and the key.

#### Scenario: Escape: a reviewer meant only to read
- **WHEN** a step for Codex has `denied_tools: [Write, Edit]`
- **THEN** no run starts, and the message says that Codex would not follow `denied_tools`
- **AND** control: the same step without that key runs, and can write

#### Scenario: The same key for Claude Code
- **WHEN** a step of Claude Code in the same workflow has `denied_tools`
- **THEN** the workflow is allowed
