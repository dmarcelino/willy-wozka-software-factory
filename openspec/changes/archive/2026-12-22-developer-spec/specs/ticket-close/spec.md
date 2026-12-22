# Spec Delta

## ADDED Requirements

### Requirement: A developer's spec ends without a start over
A merge or a close of the spec pull request of a developer's spec before its code pull request exists, and a merge or a close of its code pull request, SHALL end the ticket in any stage, with the parts of the end that apply: an active run cancelled, the factory's own branch deleted, the sandbox, the worktree with its local branch and Archon's folders removed. The ticket SHALL NOT move to `questions`.

#### Scenario: Spec pull request closed during the build
- **WHEN** a person closes spec pull request 57 while its `story-build` run is active and before the code pull request exists
- **THEN** the run is cancelled, the ticket ends, and `wozka watch` says why and what was removed

#### Scenario: Code pull request merged
- **WHEN** code pull request 61 of spec pull request 57 is merged
- **THEN** the ticket ends, and `wozka/57-export-orders` is deleted

#### Scenario: Code pull request closed without a merge
- **WHEN** code pull request 61 is closed without a merge
- **THEN** the ticket ends, does not move to `questions`, and `wozka watch` says that the spec stays in the closed pull requests

#### Scenario: Escape: the developer's spec branch
- **WHEN** the ticket of spec pull request 57, whose branch is `ana/export-orders`, ends
- **THEN** `ana/export-orders` is not deleted
- **AND** control: the factory's `wozka/57-export-orders` is deleted

### Requirement: The spec pull request's events after the code
Once the code pull request of a developer's spec exists, the events of its spec pull request SHALL be done and start nothing, the close that `close-spec` made among them.

#### Scenario: A comment on the closed spec
- **WHEN** the developer comments on closed spec pull request 57 after code pull request 61 was opened
- **THEN** nothing starts, and the event is done

### Requirement: A spec branch with commits of others is kept
The factory SHALL delete its spec branch at the end or at a start over only while the branch's head on GitHub is a commit that the factory pushed or took. Otherwise it SHALL leave the branch and say so in `wozka watch`.

#### Scenario: Escape: commits the factory did not take
- **WHEN** a person pushed a commit that changes `src/orders.ts` to `wozka/12-export-orders-spec`, and ticket 12 ends
- **THEN** that branch is not deleted, and `wozka watch` says that it holds commits the factory did not take
- **AND** control: a spec branch whose head the factory pushed is deleted

#### Scenario: A taken commit
- **WHEN** the spec branch's head is a person's commit that the factory took
- **THEN** the branch is deleted at the end
