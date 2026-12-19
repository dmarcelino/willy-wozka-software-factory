# Spec Delta

## ADDED Requirements

### Requirement: The reply step
A host step `reply` SHALL read `.wozka/out/replies.json` and post each reply in the thread of the review comment it names, on the ticket's open pull request, and the general answer, when there is one, as one comment on that pull request. It SHALL print the ids it posted and the review comments of the run that got no reply.

#### Scenario: Three comments answered
- **WHEN** a fix run was given a review with three comments, and the agent wrote a reply to each and a general answer
- **THEN** three replies are posted in the threads of those comments and one comment on the pull request, and the step prints their ids

#### Scenario: A comment left unanswered
- **WHEN** the agent wrote replies to two of the three comments
- **THEN** the two are posted, and the step names the third as not answered

#### Scenario: Nothing to post
- **WHEN** the file holds no reply and no general answer
- **THEN** nothing is posted, and the step succeeds and says so

#### Scenario: No open pull request
- **WHEN** the ticket has no open pull request
- **THEN** nothing is posted, and the step fails and says why

### Requirement: A reply goes only to a review comment of the record
The `reply` step SHALL post a reply only in the thread of a review comment that is in the ticket's vouched record, on the ticket's open pull request, and that is not the factory's own. Which comments those are SHALL come from the factory's records, never from a file in the worktree.

#### Scenario: Escape: a comment of another pull request
- **WHEN** `replies.json` names the id of a review comment on another pull request of the repo
- **THEN** nothing is posted, and the step fails and names the id
- **AND** control: a reply to a review comment of the ticket's pull request in the record is posted

#### Scenario: Escape: the agent changed its input
- **WHEN** the agent added an id of another review comment to `.wozka/in/review.json`, and names it in `replies.json`
- **THEN** nothing is posted, and the step fails and names the id

#### Scenario: Escape: a reply to the factory's own reply
- **WHEN** `replies.json` names a reply the factory posted earlier
- **THEN** nothing is posted, and the step fails and names the id

### Requirement: Replies follow the rules of every comment
Each reply and the general answer SHALL go through the rules for outgoing text and the scan for secrets, SHALL be refused when it is only `approved`, and SHALL be recorded before and after posting as every comment of the factory's is. A repeated step SHALL post no reply twice. When one text is refused, the step SHALL post none.

#### Scenario: Escape: a secret in a reply
- **WHEN** a reply holds the value of a level 4 secret of the ticket's sandbox
- **THEN** no reply is posted, and the step fails and names the reply

#### Scenario: A repeated step
- **WHEN** the factory is killed after two of three replies were posted, and the step is repeated
- **THEN** the third reply is posted, and the first two are not posted again

#### Scenario: Escape: `replies.json` is a link
- **WHEN** the agent made `.wozka/out/replies.json` a link to a file of the developer's
- **THEN** the step is refused, and nothing of that file is read or posted

### Requirement: The reviews of replies are recorded
For each reply posted, the `reply` step SHALL record as the factory's own both the reply's id and the id of the review that GitHub returns with it.

#### Scenario: A reply posted
- **WHEN** a reply is posted and GitHub answers with its id and its review's id
- **THEN** the state store knows both as the factory's own
