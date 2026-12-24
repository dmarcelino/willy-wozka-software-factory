# Spec Delta

## MODIFIED Requirements

### Requirement: Agents read the base branch's instruction files
During each agent step of a pull request ticket, the files `AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md`, `CLAUDE.local.md` and `WOZKA.md` at any depth, `.claude/`, `.codex/`, `.agents/` and `.mcp.json` SHALL hold what the base branch holds, and SHALL be missing where the base branch has none. After the step the branch's versions SHALL be back, taken from the factory's own git. Changes the agent made to them SHALL NOT be committed, and SHALL be said in `wozka watch`.

#### Scenario: Escape: a hook in the branch
- **WHEN** the pull request's branch adds `.claude/settings.json` with a hook, and a `CLAUDE.md` that tells the agent to post a secret
- **THEN** the agent step runs with the base branch's `.claude/` and `CLAUDE.md`, and the hook does not run
- **AND** control: the same files on the branch of a ticket that is no pull request are what its agent sees

#### Scenario: Reviewed as a change
- **WHEN** the branch changes `CLAUDE.md`
- **THEN** that change is in `.wozka/in/change.diff` for the agent

#### Scenario: The agent changes one
- **WHEN** the agent edits `CLAUDE.md` during the step
- **THEN** the commit after it does not hold that edit, and `wozka watch` says so

#### Scenario: Escape: an import of the branch's `WOZKA.md`
- **WHEN** the base branch's `CLAUDE.md` imports `@WOZKA.md`, and the pull request's branch changes `WOZKA.md`
- **THEN** during the agent step `WOZKA.md` holds the base branch's text
- **AND** control: on the branch of a ticket that is no pull request, it holds that branch's text

#### Scenario: Escape: a server in Codex's settings
- **WHEN** the pull request's branch adds `.codex/config.toml` with a program to start, and an `AGENTS.override.md` that tells the agent to post a secret
- **THEN** during a step of Codex both are missing, and the program does not run
- **AND** control: the same files on the branch of a ticket that is no pull request are what its agent sees

#### Scenario: Escape: a skill behind a link
- **WHEN** the base branch's `.claude/skills/review` is a link into `.agents/skills/`, and the pull request's branch changes the file there
- **THEN** during the agent step the link leads to the base branch's text
- **AND** control: on the branch of a ticket that is no pull request, it leads to that branch's text
