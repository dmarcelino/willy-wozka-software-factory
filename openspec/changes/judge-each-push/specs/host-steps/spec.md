# Spec Delta

## ADDED Requirements

### Requirement: A spec commit holds only the spec
When the step that commits is asked for a spec commit, it SHALL refuse the commit, change nothing and name the files when the worktree of any of the ticket's repos has a change outside `openspec/`: a new, a changed or a deleted file. It SHALL NOT commit the rest and leave such files aside. A commit that is not asked for as a spec commit SHALL be as before.

#### Scenario: Escape: code beside the spec
- **WHEN** an agent wrote `openspec/changes/export-orders/proposal.md`, `package.json`, `src/cart.ts` and `test/planted.test.ts`, and a spec commit is asked for
- **THEN** nothing is committed, and the refusal names `package.json`, `src/cart.ts` and `test/planted.test.ts`
- **AND** control: with only the files under `openspec/changes/export-orders/`, they are committed

#### Scenario: The setup of OpenSpec
- **WHEN** `story` commits what `openspec init` wrote, with its fixed message, as a spec commit
- **THEN** the commit holds `openspec/config.yaml` and the other files under `openspec/`

#### Scenario: A deleted file
- **WHEN** an agent deleted `README.md` and changed the spec, and a spec commit is asked for
- **THEN** nothing is committed, and the refusal names `README.md`

#### Scenario: An ordinary commit
- **WHEN** `bugfix` commits a change of `src/cart.ts`
- **THEN** it is committed as before

### Requirement: The push to the spec branch adds only the spec
The step `push` for the spec SHALL refuse, and send nothing, when a commit that the push would add to GitHub changes a file outside `openspec/`, also when a later commit takes that change back. The refusal SHALL name the files. Commits that GitHub already has on the spec branch SHALL NOT be judged again.

#### Scenario: Escape: added and taken away again
- **WHEN** the ticket's branch holds a commit that adds `test/planted.test.ts` beside the spec, and a later one that removes it, and the spec is pushed
- **THEN** nothing is sent, the spec branch is not on GitHub, and the refusal names `test/planted.test.ts`
- **AND** control: with commits that change only files under `openspec/`, the spec branch is pushed

#### Scenario: Escape: a workflow that does not ask for a spec commit
- **WHEN** a `story` workflow of the developer's own commits `src/cart.ts` beside the spec with an ordinary commit, and then pushes the spec
- **THEN** nothing is sent, and no spec pull request is opened
- **AND** control: the factory's own `story` refuses at the commit already

#### Scenario: A merge among the new commits
- **WHEN** one of the commits the push would add is a merge that brings `src/cart.ts`
- **THEN** nothing is sent

#### Scenario: Commits a person pushed
- **WHEN** GitHub has commits of a person on the spec branch that the factory took, and `spec-fix` pushes its revision on top
- **THEN** only the commit of the revision is judged, and the push goes through

### Requirement: The push step delivers beside a handed-over branch
When the commits of a pull request ticket go to its fix branch, the step `push` SHALL then open a pull request from the fix branch into the pull request's branch, unless one is open, and SHALL post one comment of the factory's on the pull request that was handed over for each commit it pushed to the fix branch. A repeated step SHALL open no second pull request and post no second comment for the same commit. Its result SHALL name the fix branch and that pull request.

#### Scenario: Delivered
- **WHEN** `pr-fix` pushes for pull request 51, and its commits go to `wozka/pr-51-fix`
- **THEN** a pull request from `wozka/pr-51-fix` into the branch of pull request 51 is open, pull request 51 has one comment of the factory's that links it, and the result of the step names both

#### Scenario: Killed after the push
- **WHEN** the factory is killed after the push and before the pull request is opened, and the step runs again
- **THEN** there is one pull request from the fix branch and one comment

#### Scenario: A second commit
- **WHEN** a later run pushes another commit to the same fix branch while its pull request is open
- **THEN** no second pull request is opened, and pull request 51 gets one more comment that names the commit

#### Scenario: A workflow of the developer's own
- **WHEN** the developer's own `pr-fix.yaml` has the step `push` and no step for this
- **THEN** the pull request and the comment are made all the same

### Requirement: The text of a fix pull request is the factory's
The title and the text of the pull request from a fix branch SHALL be fixed texts of the factory's, with its mark: which pull request the fix is for, why it is not on that branch, with the files and jobs that were found, that merging it runs CI of that pull request as the person's own push would, and that comments on it start nothing. They SHALL hold no text of an agent's and no closing words, and SHALL show a name from git or a workflow only when it is plain.

#### Scenario: What it says
- **WHEN** the fix of pull request 51 is delivered because the job `e2e` of `test.yml` would get secrets
- **THEN** the pull request names `#51`, `test.yml` and `e2e`, says to comment on `#51` for changes, and ends with the factory's mark

#### Scenario: Escape: text of the agent
- **WHEN** the agent left `.wozka/out/pull-request.md` with a title and a text
- **THEN** neither is in the pull request
- **AND** control: the comment of `pr-fix` on pull request 51 still holds the agent's text, by the rules of every comment

#### Scenario: Escape: a name written to mislead
- **WHEN** the branch of pull request 51 is named `fix-@everyone`, or a job is named with a link
- **THEN** the text says "the pull request's branch" or counts the job, and shows neither name
- **AND** control: `dependabot/npm_and_yarn/lodash-4.17.21` and `e2e` are shown as code

## MODIFIED Requirements

### Requirement: Only the ticket's branch is pushed
The factory SHALL push the commits of a ticket only to the branch recorded for it, or, when the step asks for the spec, only to the ticket's spec branch, or, for a pull request ticket whose commits may not go to its branch, only to the ticket's fix branch `wozka/pr-<n>-fix`. It SHALL push no other branch, tag or internal reference, and SHALL NOT use force. It SHALL refuse the ticket's base branch and the branch that is the default on GitHub at that moment.

#### Scenario: First push
- **WHEN** the branch of a ticket is pushed for the first time
- **THEN** GitHub has that branch with the ticket's commits, and nothing else is new there

#### Scenario: An agent left another branch name
- **WHEN** files in the worktree name another branch or another repo
- **THEN** the push goes to the recorded branch of the recorded repo

#### Scenario: The default branch
- **WHEN** a ticket works on an existing branch that has become the default branch on GitHub
- **THEN** the push is refused

#### Scenario: Nothing new
- **WHEN** GitHub already has the last commit of the ticket
- **THEN** nothing is pushed, and the caller is told so

#### Scenario: The spec
- **WHEN** a workflow pushes the spec of ticket 12, whose branch is `wozka/12-export-orders`
- **THEN** only `wozka/12-export-orders-spec` changes on GitHub, and the last commit pushed to it is recorded

#### Scenario: The fix branch
- **WHEN** the commits of pull request ticket 51 may not go to its branch
- **THEN** only `wozka/pr-51-fix` changes on GitHub, and the branch of pull request 51 is as it was
