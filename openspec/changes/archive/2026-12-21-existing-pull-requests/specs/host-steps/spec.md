# Spec Delta

## MODIFIED Requirements

### Requirement: The update step
A host step `update` SHALL merge the latest commit of the base branch into the ticket's branch, with the author the factory names, and SHALL print `current`, `updated` or `conflict` with the conflicting files. It SHALL refuse while the worktree has changes that are not committed. For a pull request ticket it SHALL merge only when the factory's own trial merge conflicts, or, with `--if-asked`, when the agent asked for the base branch; otherwise it SHALL print `current` and change nothing.

#### Scenario: From a workflow
- **WHEN** a workflow calls `update` after a commit, and the base branch has moved without a conflict
- **THEN** the step prints `updated`, and the branch holds the merge commit

#### Scenario: Not committed
- **WHEN** `update` is called while the agent's changes are not committed
- **THEN** it fails, names the files, and nothing changes

#### Scenario: From a triage's copy
- **WHEN** `update` is started in a triage's copy
- **THEN** it fails, and nothing is fetched or merged

#### Scenario: A pull request behind its base
- **WHEN** `update` runs for a pull request ticket whose branch is behind the base branch without a conflict, and nothing asked for the base
- **THEN** it prints `current`, and the branch has no merge commit

#### Scenario: A pull request that conflicts
- **WHEN** `update` runs for a pull request ticket whose branch conflicts with the base branch
- **THEN** it merges, leaves the conflict for the agent as for any ticket, and prints `conflict`

#### Scenario: Asked for by the agent
- **WHEN** the fix agent wrote `.wozka/out/update.json` with a reason, and `update --if-asked` runs
- **THEN** the latest base branch is merged

#### Scenario: Escape: another branch asked for
- **WHEN** `.wozka/out/update.json` names another branch or a commit
- **THEN** only the recorded base branch is merged, and the name is not used
- **AND** control: without `update.json`, `update --if-asked` prints `current`

## ADDED Requirements

### Requirement: The verdict step
A host step `verdict` SHALL read `.wozka/out/verdict.json`, refuse a verdict that is not `ready`, `after-points` or `do-not-merge`, and post one comment on the ticket's pull request with the factory's verdict line, the commit judged and the agent's text, under the rules for every comment. It SHALL submit no review.

#### Scenario: Posted
- **WHEN** the agent wrote the verdict `do-not-merge` with its findings
- **THEN** the pull request gets one comment that starts with 🔴 **Do not merge** and names the commit

#### Scenario: Escape: a verdict that is not on the list
- **WHEN** the verdict is `approve`
- **THEN** nothing is posted, and the step fails and says why
- **AND** control: `ready` is posted

#### Scenario: Escape: a bot command in the findings
- **WHEN** the agent's text holds `@dependabot merge`
- **THEN** the comment holds it made harmless, and Dependabot is not asked to merge
- **AND** control: findings without a bot command are posted as the agent wrote them

#### Scenario: Repeated
- **WHEN** the factory was killed after GitHub took the comment, and the step runs again
- **THEN** the comment the first try posted is taken, and no second one is posted

### Requirement: Comments of a pull request ticket go on its pull request
For a pull request ticket, `comment --pull-request` SHALL post on the ticket's own pull request, and the notices of the factory SHALL go there too, since it has no other issue.

#### Scenario: The fix comment
- **WHEN** a `pr-fix` run calls `comment --pull-request` with the agent's text
- **THEN** pull request 51 gets one comment

### Requirement: Nothing is pushed for a fork's pull request
The step `push` SHALL refuse, before it connects, for a pull request ticket whose branch is in another repo.

#### Scenario: A fork
- **WHEN** a workflow calls `push` for a fork's pull request
- **THEN** it fails, says that the factory cannot push to a fork, and nothing is sent

### Requirement: The stage of a pull request ticket moves to review with its status step
`status --to review` SHALL move a pull request ticket from `build` to `review`, also when no Project's Status was moved.

#### Scenario: After the verdict
- **WHEN** a `pr-check` run calls `status --to review` after its verdict
- **THEN** the ticket is in `review`
