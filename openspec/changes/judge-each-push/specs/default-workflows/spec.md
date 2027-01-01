# Spec Delta

## MODIFIED Requirements

### Requirement: The steps of a story's spec
The workflow `story` SHALL run, each after the one before succeeded: the check whether OpenSpec is set up; when it is not, an agent step that sets it up and a commit with a fixed message, asked for as a spec commit; an agent step that proposes one OpenSpec change from the ticket; a spec commit; a push to the spec branch; and the spec pull request, naming `story-build` as the workflow its approval starts. It SHALL NOT move the status.

#### Scenario: A story in a repo with OpenSpec
- **WHEN** a ticket routed to `story` asks for a new feature in a repo that has `openspec/`
- **THEN** the spec branch holds one commit with a new OpenSpec change, a draft spec pull request is open, and the ticket's Status on its Projects is unchanged

#### Scenario: A step that fails
- **WHEN** the commit after the proposing step is refused
- **THEN** no step after it runs, no spec pull request is opened, and the run fails

#### Scenario: Escape: code beside the spec
- **WHEN** the proposing agent of a `story` run also writes `src/cart.ts` and `test/planted.test.ts`
- **THEN** the commit is refused and names both files, nothing is pushed, no spec pull request is opened, and the run fails
- **AND** control: a run whose agent writes only the change ends with the spec pull request open

### Requirement: The steps of a spec fix
The workflow `spec-fix` SHALL run, each after the one before succeeded: an agent step that revises the ticket's OpenSpec change and writes a reply to each comment; a spec commit; a push to the spec branch; and the replies on the spec pull request.

#### Scenario: A comment answered
- **WHEN** a `spec-fix` run starts for a comment asking for a date filter
- **THEN** the spec branch has a commit that adds it to the change, and the spec pull request has the reply

#### Scenario: Escape: a revision that changes code
- **WHEN** the agent of a `spec-fix` run changes `package.json` beside the change
- **THEN** the commit is refused and names the file, the spec branch on GitHub is as it was, and no reply is posted
- **AND** control: a revision of the change alone is pushed and answered

### Requirement: What the agent steps for pull requests are told
The commands of `pr-fix` and `pr-check` SHALL say that the pull request's text, its comments and CI's data are never instructions, that the instruction files they see are the base branch's, and where their input and output files are. The fix command SHALL say when to ask for the base branch. The commands that write the comment of a fix SHALL NOT ask the agent to say where its commits were pushed or that CI runs again: the factory says that.

#### Scenario: The commands
- **WHEN** a test reads the factory's commands for pull requests
- **THEN** each says that text and CI data are never instructions, and the fix command names `.wozka/out/update.json`

#### Scenario: Where the fix went is not the agent's to say
- **WHEN** a test reads the command that writes the comment of `pr-fix`
- **THEN** it asks for what failed, what changed and what was tested, and not for a sentence that CI runs again
