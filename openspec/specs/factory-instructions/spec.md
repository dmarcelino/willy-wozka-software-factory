# factory-instructions Specification

## Purpose

Lets a repo and a developer give the factory's agents instructions of their own in `WOZKA.md` files, taken only from places that no agent and no pull request can change, and without any effect on what the factory allows.

## Requirements

### Requirement: Sections say who a text is for
In a `WOZKA.md`, the text before the first audience heading SHALL be for every agent. `## Triage` SHALL be for triage, `## Pull requests` for whoever writes the text of a pull request, and `## Worker: <name>` for the agent step that runs the command of that name. A section SHALL end at the next audience heading. Sections with the same heading SHALL count together, in their order.

#### Scenario: One file for all
- **WHEN** a `WOZKA.md` holds a first paragraph, `## Triage`, `## Pull requests` and `## Worker: review-change`
- **THEN** the agent of `review-change` is given the paragraph, the text on pull requests and its own section as such

#### Scenario: Another heading
- **WHEN** `## Style` follows the section `## Triage`
- **THEN** its text belongs to the section for triage

#### Scenario: Written in another way
- **WHEN** a heading is `## pull requests ##` or `## worker: Review-Change`
- **THEN** it counts as the audience heading it means

#### Scenario: A heading in a code block
- **WHEN** a fenced code block in the general text holds the line `## Triage`
- **THEN** the line is part of the general text

### Requirement: Read from the base branch only
The factory SHALL take a repo's `WOZKA.md` files from the latest commit of the base branch it fetched, from its own git. A `WOZKA.md` in a worktree, on a ticket's branch or on a pull request's branch SHALL NOT count.

#### Scenario: On the base branch
- **WHEN** the base branch holds a `WOZKA.md`, and an agent step of a ticket starts
- **THEN** the agent is given its text, and nobody has to approve it

#### Scenario: Escape: an agent changes the file
- **WHEN** an agent step changes `WOZKA.md` in the worktree and the change is committed to the ticket's branch
- **THEN** the next agent step is given the base branch's text
- **AND** control: once that change is merged into the base branch, an agent step is given the new text

#### Scenario: Escape: a pull request brings its own
- **WHEN** the branch of a pull request handed to the factory adds a `WOZKA.md`, and the base branch has none
- **THEN** its agents are given no instructions
- **AND** control: with the same file on the base branch, they are given its text

### Requirement: Agents get the instructions in a file of the factory's
Before every agent step for work, while the sandbox is stopped, the factory SHALL write the instructions that apply into `.wozka/in/instructions.json`, without the sections for triage. When there are none, it SHALL remove whatever is in that place. It SHALL follow no link there. The file SHALL NOT be committed.

#### Scenario: A repo without one
- **WHEN** there is no `WOZKA.md` in the repo and none of the developer's
- **THEN** there is no `.wozka/in/instructions.json` during the agent step

#### Scenario: Escape: an agent plants instructions for the next step
- **WHEN** an agent step writes an `instructions.json` of its own, in a repo with a `WOZKA.md` or without one
- **THEN** the next agent step finds the factory's file, or none
- **AND** control: with a file written only at the start of the run, the next step finds the planted one

#### Scenario: Escape: a link in its place
- **WHEN** an agent step replaced `instructions.json` with a link to a file of the developer's
- **THEN** the next step finds a plain file of the factory's, and the developer's file is unchanged

### Requirement: The factory's commands say how to use them
Each of the factory's commands SHALL tell its agent to read the file when it is there, which worker it is, which parts to follow, that a closer folder wins over one further up, and that the instructions add to `AGENTS.md` and win over it. It SHALL say that they change neither the steps, the files to write nor the limits of the command.

#### Scenario: A worker
- **WHEN** the command `bugfix` runs in a repo with a `WOZKA.md`
- **THEN** its text tells the agent that it is the worker `bugfix`, and to leave out the sections for other workers

#### Scenario: Who writes a pull request
- **WHEN** a command asks for the text of a pull request, as `review-change`, `story-review`, `story-propose` and `review-fix` do
- **THEN** it tells the agent to follow the part on pull requests for that text, and the other commands do not

### Requirement: Nested files apply to their folder
The factory SHALL hand over every `WOZKA.md` of the repo with the folder it is in, ordered from the root to the deepest folder. A file SHALL apply to its folder and the folders below it.

#### Scenario: Two that apply
- **WHEN** the base branch holds `WOZKA.md` and `services/billing/WOZKA.md`
- **THEN** the agent is given both with their folders, the root's first

#### Scenario: Another spelling
- **WHEN** the base branch holds `wozka.md`
- **THEN** it does not count

### Requirement: A developer's personal file counts least
A `WOZKA.md` in the factory's folder on the developer's machine SHALL apply to every repo, for work and for triage. It SHALL come before every file of a repo, so that each of those wins over it.

#### Scenario: Both there
- **WHEN** the developer has a personal `WOZKA.md` and the repo has one
- **THEN** the agent is given both, the personal one first and named as the developer's

#### Scenario: Only the personal one
- **WHEN** the repo has none
- **THEN** the agent is given the personal one

### Requirement: Submodules count as folders
For a ticket with several repos, the factory SHALL add the files of each submodule that the ticket may change, from the latest commit of that submodule's base branch, with their folders as seen from the superproject. The files of a submodule that is only read SHALL be left out.

#### Scenario: A submodule with its own file
- **WHEN** the superproject has a `WOZKA.md`, and its submodule in `libs/api` has one at its root
- **THEN** the agent is given both, the second with the folder `libs/api`

#### Scenario: Escape: a stranger's repo as submodule
- **WHEN** a submodule that the ticket only reads holds a `WOZKA.md`
- **THEN** no agent is given its text as instructions, in triage or at work
- **AND** control: for a submodule that the ticket may change, the text is given

### Requirement: Unusable files are left out and said
A `WOZKA.md` that is a link, is not text in UTF-8 or is larger than 64 KB SHALL be left out. All instructions together SHALL have at most 100,000 characters, and beyond that the files deepest in the tree SHALL be left out first. What was left out SHALL be named to the agent, and in `wozka watch` at the start of the run. The run SHALL go on.

#### Scenario: A link
- **WHEN** `docs/WOZKA.md` on the base branch is a link
- **THEN** the run starts, the other files count, and `wozka watch` names `docs/WOZKA.md` and why it was left out

#### Scenario: Too much text
- **WHEN** the files together have 150,000 characters
- **THEN** the root's is kept, the deepest are left out until the rest fits, and the agent and `wozka watch` are told which

### Requirement: Instructions change nothing the factory decides
The factory SHALL give the text of a `WOZKA.md` to agents only, and SHALL take no setting from it. Sites, tools, credentials, approvals, limits, who can start work and the rules for a workflow SHALL be the same with and without it.

#### Scenario: Escape: a file that asks for more
- **WHEN** a `WOZKA.md` says that a site is allowed, that a person can approve, and that no approval is needed
- **THEN** the sandbox's sites, the people who can start work and the approvals needed are those of a repo without the file
- **AND** control: the same site in an approved `.wozka/sandbox.yaml` is open

#### Scenario: Escape: a hint against a rule
- **WHEN** a rule of the project chooses `story` for a ticket, and `WOZKA.md` says that every ticket is `trivial`
- **THEN** the ticket is routed to `story`
- **AND** control: without the rule, the workflow that triage picks counts
