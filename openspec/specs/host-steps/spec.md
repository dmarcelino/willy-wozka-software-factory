# host-steps Specification

## Purpose

Defines the fixed steps with which the factory commits, pushes, opens a pull request and comments for a ticket, so that the work of an agent leaves the machine only in the ways listed here.

## Requirements

### Requirement: No host step beside an agent
A host step SHALL use a ticket's worktree only while nothing runs in the ticket's sandbox and no other step uses it. Before that, the worktree SHALL pass the same checks as after an agent step.

#### Scenario: An agent step is still running
- **WHEN** a host step starts while an agent works on the same ticket
- **THEN** it waits until that step has ended and its sandbox is stopped

#### Scenario: Between two agent steps of a run
- **WHEN** a workflow has a host step between two agent steps
- **THEN** it works, although the run of the ticket is active

#### Scenario: Files that nobody approved
- **WHEN** the worktree has content in `.archon/` that the developer did not approve
- **THEN** the step is refused as an agent step is, and nothing is committed or pushed

#### Scenario: An unknown folder
- **WHEN** a host step is started in a folder that is not the worktree of an open ticket
- **THEN** it fails and changes nothing

### Requirement: A commit holds what changed
On request the factory SHALL commit every new, changed and deleted file of the worktree that git does not ignore, as one commit on the ticket's branch. The caller names the author. When nothing changed, no commit SHALL be made and the caller SHALL be told so.

#### Scenario: New, changed and deleted
- **WHEN** an agent added one file, changed a second and deleted a third
- **THEN** the commit holds exactly these three changes
- **AND** git then reports no changes in the worktree

#### Scenario: Nothing changed
- **WHEN** a commit is asked for in a worktree without changes
- **THEN** the branch is unchanged, and the caller is told that there was nothing to commit

#### Scenario: A file that only looks changed
- **WHEN** the repo holds a file with Windows line endings that its own rules would change, and nobody touched it
- **THEN** the commit does not hold that file

#### Scenario: No author
- **WHEN** a commit is asked for without a name and an email address for the author
- **THEN** it is refused, and nothing of the developer's git settings is used instead

#### Scenario: Killed halfway
- **WHEN** the factory is killed during a commit, and the commit is asked for again
- **THEN** the branch holds the changes exactly once

### Requirement: A commit does not reach outside the worktree
A commit SHALL hold a link as a link, and SHALL NOT hold content from outside the worktree.

#### Scenario: A folder replaced by a link
- **WHEN** an agent replaced a folder of the repo by a link to a folder of the developer
- **THEN** the commit holds the link and the deletion of the files, and nothing from the developer's folder

### Requirement: Some changes are never committed
The factory SHALL refuse a commit, change nothing and name the files when the worktree has a change in `.github/workflows/` or `.github/actions/`, a change to a file by which another CI system that the factory knows decides what it runs, a changed or deleted submodule that has no worktree of the ticket's, a changed `.gitmodules` file in a repo with submodules, a git repo in one of its folders that is no worktree of the ticket's own, or a Git LFS pointer to a file that is not there.

#### Scenario: A workflow of CI
- **WHEN** an agent changed `.github/workflows/test.yml` and other files
- **THEN** nothing is committed, and the refusal names that file

#### Scenario: Escape: an action of the repo
- **WHEN** an agent changed `.github/actions/setup/action.yml`, which a workflow with secrets uses
- **THEN** nothing is committed, and the refusal names that file
- **AND** control: a change to `scripts/setup.sh` is committed

#### Scenario: Escape: another CI system
- **WHEN** an agent added `.gitlab-ci.yml`, or changed `.CircleCI/config.yml` in another spelling
- **THEN** nothing is committed, and the refusal names that file
- **AND** control: `docs/gitlab-ci.yml` is committed

#### Scenario: A repo inside the worktree
- **WHEN** an agent left a cloned repo in the folder `vendor/tool`
- **THEN** nothing is committed, and the refusal names that folder

#### Scenario: Another address for a submodule
- **WHEN** a repo has a submodule and an agent changed its address in `.gitmodules`
- **THEN** nothing is committed, and the refusal names `.gitmodules`

#### Scenario: A pointer written by hand
- **WHEN** an agent wrote a pointer to a file that does not exist, under a name that the repo keeps in LFS
- **THEN** nothing is committed, and the refusal names that file

#### Scenario: A file that only looks like a pointer
- **WHEN** an agent wrote the same text under a name that the repo does not keep in LFS
- **THEN** it is committed as an ordinary file

#### Scenario: The base branch changed a workflow
- **WHEN** the base branch was merged into the ticket's branch and brought a changed workflow file along
- **THEN** later commits of the ticket are not refused for that file

#### Scenario: A submodule without a worktree
- **WHEN** a superproject has a submodule that is not listed, and an agent put files into its folder
- **THEN** nothing is committed, and the refusal names that folder

### Requirement: Only the ticket's branch is pushed
The factory SHALL push the commits of a ticket only to the branch recorded for it, or, when the step asks for the spec, only to the ticket's spec branch. It SHALL push no other branch, tag or internal reference, and SHALL NOT use force. It SHALL refuse the ticket's base branch and the branch that is the default on GitHub at that moment.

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

### Requirement: Work of others is not overwritten
When the ticket's branch on GitHub has commits that the worktree does not have, the push SHALL change nothing, and the caller SHALL be told that the branch has moved.

#### Scenario: A colleague pushed to the branch
- **WHEN** somebody else pushed a commit to the ticket's branch and the factory pushes
- **THEN** GitHub keeps that commit, and the caller is told that the branch has moved

### Requirement: LFS files come before the commits
Before a push, the factory SHALL upload the Git LFS files of the commits. When a file cannot be uploaded or is missing, nothing SHALL be pushed.

#### Scenario: A new file in LFS
- **WHEN** an agent added a file that the repo keeps in LFS
- **THEN** the content is uploaded, and then the commit with the pointer is pushed

#### Scenario: A pointer without its file
- **WHEN** the content of a committed LFS file is not there any more
- **THEN** the push fails and names the file, also when the repo's `.lfsconfig` allows incomplete uploads

### Requirement: One pull request per ticket branch
On request the factory SHALL open a pull request from the ticket's branch to its base branch, as a draft when asked. When an open one exists for that branch and base, it SHALL return that one and open no other.

#### Scenario: Asked for twice
- **WHEN** the factory was killed after it opened a pull request, and the step is repeated
- **THEN** the same pull request is returned, and there is only one

#### Scenario: The branch is not on GitHub
- **WHEN** a pull request is asked for before the branch was pushed
- **THEN** the step fails with what GitHub says, and no pull request is opened

### Requirement: The factory marks its pull requests
The factory SHALL add to each pull request it opens that it was made by the factory, and a link to its ticket. For a GitHub issue, the link SHALL close the issue when the pull request is merged into the default branch, unless the ticket works on several repos. Text of an agent SHALL NOT be able to leave this out.

#### Scenario: A GitHub issue
- **WHEN** a pull request is opened for issue 12 of the same repo
- **THEN** it says that the factory made it, and holds `Closes #12`

#### Scenario: A Jira ticket
- **WHEN** a pull request is opened for `PLAT-7`
- **THEN** it names `PLAT-7`, and closes no issue on GitHub

#### Scenario: A very long text
- **WHEN** the text of the agent is longer than the factory allows
- **THEN** it is cut and says so, and the mark and the link are still there

#### Scenario: Escape: a ticket with several repos
- **WHEN** the first of two pull requests for issue 12 of a superproject is merged
- **THEN** the issue stays open, because no pull request of it holds a closing word
- **AND** control: with `Closes acme/platform#12` in it, the merge closes the issue

### Requirement: Comments are recorded before they are posted
On request the factory SHALL post a comment on the ticket's issue or pull request. It SHALL record the comment's fingerprint before and its id after posting, and SHALL withdraw the record only when GitHub clearly refused the comment. When a record with the same fingerprint for the same thread has neither been confirmed nor withdrawn, the factory SHALL first look in that thread for a comment with that fingerprint from the account that record was made for, the developer's or the app's, created after that record, and SHALL take the one it finds as its own instead of posting again.

#### Scenario: Posted
- **WHEN** a comment was posted
- **THEN** the factory recognises it as its own by its id

#### Scenario: No answer
- **WHEN** the connection ends before GitHub has answered
- **THEN** the step fails, and the comment is still recognised by its fingerprint if it did arrive

#### Scenario: Refused
- **WHEN** GitHub answers that the comment is not allowed
- **THEN** the step fails with that reason, and a later comment with that text is not taken for the factory's

#### Scenario: A thread of something else
- **WHEN** a comment is asked for on another issue than the ticket or its pull request
- **THEN** it is refused

#### Scenario: A repeated step posts once
- **WHEN** the factory is killed after GitHub took a comment and before its id was recorded, and the step is repeated
- **THEN** no second comment is posted, the step returns the id of the first, and the agent's file is removed

#### Scenario: Repeated after the comment did not arrive
- **WHEN** the connection ended before GitHub took a comment, and the step is repeated
- **THEN** the comment is posted once

#### Scenario: Repeated with an app
- **WHEN** the factory is killed after GitHub took a comment of the app's and before its id was recorded, and the step is repeated
- **THEN** no second comment is posted, and the step returns the id of the first

#### Scenario: Escape: somebody else's comment with the same text
- **WHEN** the step is repeated, the app's comment did not arrive, and the developer posted the same text in that thread meanwhile
- **THEN** the developer's comment is not taken for the factory's, and the app posts its own
- **AND** control: the same text by the app's account is taken, and nothing is posted

### Requirement: Output of an agent is data
A host step SHALL take text of an agent only from files in the folder `.wozka/out/` of the worktree that the workflow names. No part of it SHALL become an argument of a program, a branch, an address or the name of a repo.

#### Scenario: Text that looks like a command
- **WHEN** the file for a commit message holds `$(touch /tmp/planted)`, backticks, quotes and a line that starts with `--amend`
- **THEN** no program is started by it, and the message holds it as text

#### Scenario: A link in the place of the file
- **WHEN** the file, or a folder on the way to it, is a link to a file of the developer
- **THEN** the step is refused, and nothing of that file is read or posted

#### Scenario: A file that blocks its reader
- **WHEN** an agent made a named pipe in the place of the file
- **THEN** the step is refused and does not wait

#### Scenario: The file is missing
- **WHEN** the agent did not write the file
- **THEN** the step fails and names it

### Requirement: Files for host steps are not part of the work
Files in `.wozka/out/` and in `.wozka/in/` SHALL NOT be committed. A file in `.wozka/out/` SHALL be deleted once its step has succeeded.

#### Scenario: A text for the pull request
- **WHEN** an agent wrote `.wozka/out/pull-request.md`, and a commit is made
- **THEN** the commit does not hold it, also when a `.gitignore` in the worktree asks for it

#### Scenario: The text of an earlier run
- **WHEN** a comment was posted, and a later run asks for a comment without the agent having written one
- **THEN** the step fails and does not post the old text

#### Scenario: Escape: a file in the factory's input
- **WHEN** an agent wrote `.wozka/in/notes.md` and changed `.wozka/in/ticket.json`, and a commit is made
- **THEN** the commit holds neither
- **AND** control: the same file written as `notes.md` in the root of the worktree is committed

### Requirement: Workflows can call the host steps
A step of a workflow that runs on the host SHALL be able to call each host step with the factory's own program. It SHALL fail when the host step fails, and SHALL get the result in a form for programs.

#### Scenario: From a workflow
- **WHEN** a workflow has an agent step, then a commit and then a push
- **THEN** the branch on GitHub has what the agent wrote

#### Scenario: A refused commit
- **WHEN** the commit is refused
- **THEN** the step of the workflow fails and shows why, and the push after it does not run

### Requirement: A pull request is recorded for its ticket
When the factory opens a pull request for a ticket, or finds the one that is open for its branch, it SHALL record it as a thread of that ticket before it returns, so that the poller follows its comments, reviews, merge and close.

#### Scenario: Opened
- **WHEN** a pull request is opened for issue 12
- **THEN** the state store has it as a thread of the ticket for issue 12

#### Scenario: Killed after opening
- **WHEN** the factory was killed after GitHub opened the pull request and before it was recorded, and the step is repeated
- **THEN** the open pull request is found and recorded, and no second one is opened

### Requirement: No comment that reads as an approval
The factory SHALL refuse to post a comment whose text, as it would be posted, is exactly `approved` apart from white space at its start and end, on an issue or on a pull request. Nothing SHALL be recorded or posted then.

#### Scenario: Escape: an agent writes approved
- **WHEN** an agent's file for a comment on the ticket's draft pull request holds `approved` and a line break
- **THEN** nothing is posted, the step fails and says why, and no approval event is recorded

#### Scenario: Control: the word in a sentence
- **WHEN** an agent's file holds "The spec is ready to be approved."
- **THEN** the comment is posted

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

### Requirement: The update writes the change for the review
After `update`, `.wozka/in/change.diff` SHALL hold the ticket's change against the base commit it was merged with, as the factory's own git computes it. On a conflict, `.wozka/in/conflict.json` SHALL list the conflicting files.

#### Scenario: A change of two files
- **WHEN** the ticket's branch changed `src/cart.ts` and `test/cart.test.ts`
- **THEN** after `update` the diff holds both, and none of the base branch's own new commits

#### Scenario: A conflict
- **WHEN** `update` meets a conflict in `src/cart.ts`
- **THEN** `.wozka/in/conflict.json` names `src/cart.ts`, and the step succeeds with `conflict`

### Requirement: A merge that waits is committed as a merge
While a merge left by `update` waits, `commit` SHALL make a commit whose parents are the branch's last commit and the base commit that was merged, also when no file differs from the branch. It SHALL refuse, and name the files, while a conflicting file still holds a line of a conflict marker.

#### Scenario: Resolved
- **WHEN** the agent resolved `src/cart.ts`, and `commit` is called
- **THEN** the branch's last commit has both parents, and a push after it needs no force

#### Scenario: A marker left
- **WHEN** `src/cart.ts` still holds a line that starts with `<<<<<<<`
- **THEN** `commit` fails, names `src/cart.ts`, and the merge still waits

#### Scenario: Escape: an agent's word about the conflict
- **WHEN** the agent deleted `.wozka/in/conflict.json`, or wrote one that lists no files, and `commit` is called
- **THEN** the commit is still a merge and still checks every file of the conflict, as the factory's own records hold them
- **AND** control: with the files resolved, the same commit succeeds

### Requirement: No push while a merge waits
`push` SHALL refuse while a merge left by `update` waits for its commit, and SHALL push nothing.

#### Scenario: Commit skipped
- **WHEN** a workflow calls `push` right after `update` reported `conflict`
- **THEN** the push fails and says that the merge has to be committed first

### Requirement: A merge does not bring unapproved content past the guard
When the merge of `update`, with or without a conflict, brings `.archon/` content into the worktree that the developer has not approved, the step SHALL fail with the refusal, and no step after it SHALL run.

#### Scenario: Escape: new content beside a conflict
- **WHEN** the base branch added `.archon/config.yaml`, which the developer has not approved, and changed `src/cart.ts` in a way that conflicts with the ticket's branch
- **THEN** `update` fails with the refusal and the command that approves, and the review step does not run
- **AND** control: once the developer approved that `.archon/` content, `update` reports the conflict in `src/cart.ts` and the run goes on

### Requirement: The reply step
A host step `reply` SHALL read `.wozka/out/replies.json` and post each reply in the thread of the review comment it names, on the ticket's open pull request, and the general answer, when there is one, as one comment on that pull request. For a ticket with several pull requests, each reply SHALL go to the one it names. It SHALL print the ids it posted and the review comments of the run that got no reply.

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

### Requirement: The step for the spec pull request
A host step SHALL open the ticket's spec pull request, with the text of an agent from a file in `.wozka/out/`, and SHALL take the workflow that its approval starts as an argument of the workflow, never from a file of the agent. It SHALL fail when the spec branch was not pushed.

#### Scenario: From a workflow
- **WHEN** `story` calls the step with `--then story-build`
- **THEN** a draft pull request from the spec branch is open, and `story-build` is recorded as the workflow its approval starts

#### Scenario: Not pushed
- **WHEN** the step runs before the spec branch was pushed
- **THEN** the step fails with what GitHub says, and no pull request is opened

### Requirement: The step that closes the spec pull request
A host step SHALL close the ticket's recorded spec pull request once the ticket's code pull request is recorded, with one comment that links the code pull request. It SHALL fail when no code pull request is recorded, and SHALL succeed with nothing when the ticket has no open spec pull request.

#### Scenario: No code pull request yet
- **WHEN** the step runs before the ticket's code pull request was opened
- **THEN** the step fails, and the spec pull request stays open

#### Scenario: A ticket without a spec
- **WHEN** a workflow of the developer's calls the step for a ticket routed to `bugfix`
- **THEN** the step succeeds with `nothing`

### Requirement: A commit with a fixed message
The step that commits SHALL take a message from the workflow instead of a file of the agent, when the workflow gives one, and SHALL follow the same rules as any commit.

#### Scenario: The setup of OpenSpec
- **WHEN** `story` commits the setup with `--message`
- **THEN** the commit has exactly that message, and a `commit.md` the agent left is not used

### Requirement: Replies on the spec pull request
The step `reply` SHALL post on the ticket's open spec pull request, with the same rules as on the code pull request, when the workflow asks for the spec. The ids it may answer SHALL be the vouched review comments of that spec pull request.

#### Scenario: Escape: a reply to a comment of the code pull request
- **WHEN** a `spec-fix` agent writes a reply to a review comment of another pull request of the ticket
- **THEN** the step posts nothing and fails
- **AND** control: a reply to a vouched review comment of the spec pull request is posted

### Requirement: The check whether OpenSpec is set up
A host step SHALL say whether the ticket's worktree has an `openspec/` folder, without following a link, as a result a workflow can test. A link or any other file in the place of the folder SHALL fail the step.

#### Scenario: Set up
- **WHEN** the worktree has the folder `openspec/`
- **THEN** the step answers that it is set up

#### Scenario: Escape: a link in its place
- **WHEN** an earlier agent step replaced `openspec` with a link to a folder of the developer's
- **THEN** the step fails and names the link, and nothing of the developer's folder is read
- **AND** control: a real folder answers that it is set up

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

### Requirement: The code pull request of a developer's spec
The step that opens the pull request SHALL, for a developer's spec, open it from the factory's own branch, ready for review, with the factory's mark and, for a spec pull request, the link to it, and SHALL add no closing words. It SHALL NOT take the spec pull request for the code pull request.

#### Scenario: Escape: the spec pull request found by its branch
- **WHEN** `story-build` of spec pull request 57 opens its pull request
- **THEN** a new pull request from `wozka/57-export-orders` is opened, and pull request 57 is not recorded as the code pull request
- **AND** control: a second call for the same ticket finds the code pull request it opened

### Requirement: The push of a developer's spec goes to the factory's branch
The step `push` SHALL push a developer's spec ticket only to the factory's own branch of its worktree, also when the spec pull request comes from a fork, and never to the spec's branch.

#### Scenario: Escape: a fork's spec
- **WHEN** `story-build` pushes for spec pull request 58 from a fork
- **THEN** GitHub has the factory's branch `wozka/58-<title>` in the repo, and nothing is sent to the fork
- **AND** control: a pull request ticket of piece 18 from a fork is still refused before the push connects

### Requirement: The spec pull request of a developer's spec is closed
The step that closes the spec pull request SHALL, for a developer's spec on GitHub, close that pull request once the code pull request is recorded, with one comment that links the code pull request, and SHALL leave its branch. For a terminal spec it SHALL succeed with nothing.

#### Scenario: Closed
- **WHEN** `story-build` of spec pull request 57 opened code pull request 61
- **THEN** pull request 57 is closed without a merge with one comment linking 61, and its branch `ana/export-orders` is on GitHub

#### Scenario: From the terminal
- **WHEN** `story-build` of `spec-export-orders` calls the step
- **THEN** it succeeds with `nothing`

### Requirement: Comments of a developer's spec go on its spec pull request
For a developer's spec on GitHub, the factory's notices SHALL go on the spec pull request until the code pull request exists, and on the code pull request after.

#### Scenario: A notice before the code
- **WHEN** a notice of the factory concerns spec pull request 57 before its code pull request exists
- **THEN** pull request 57 gets it

### Requirement: Comments on a Jira issue
A comment of the factory for a ticket that is a Jira issue SHALL go on that issue, by the rules for every comment: counted before it is sent, recorded before and after, posted once when a step is repeated, and withdrawn only when Jira clearly refused it. It SHALL go on no other issue. Comments on the ticket's pull requests SHALL stay on GitHub.

#### Scenario: Posted
- **WHEN** a workflow asks for a comment on the issue of `PLAT-7`
- **THEN** the comment is on `PLAT-7`, and the factory recognises it as its own by its id

#### Scenario: A repeated step posts once
- **WHEN** the factory is killed after Jira took a comment and before its id was recorded, and the step is repeated
- **THEN** no second comment is posted, and the step returns the id of the first

#### Scenario: A paused ticket
- **WHEN** the circuit breaker pauses `PLAT-7`
- **THEN** the notice of the pause is on `PLAT-7`

#### Scenario: A failed run
- **WHEN** a run of `bugfix` for `PLAT-7` fails
- **THEN** `PLAT-7` gets one comment that the work did not finish and how to start it again

### Requirement: A pull request is linked on the Jira issue
When the factory opened or found a pull request for a ticket with a Jira issue, it SHALL add it to the issue as a link, once per pull request. When Jira refuses the link, the step SHALL succeed and its result SHALL say so.

#### Scenario: Opened
- **WHEN** the code pull request of `PLAT-7` is opened
- **THEN** `PLAT-7` shows one link to it, also when the step is repeated

#### Scenario: Links switched off
- **WHEN** links between issues are switched off in Jira
- **THEN** the pull request is open and recorded, the step succeeds, and its result says that Jira did not take the link

### Requirement: The commits of a Jira ticket name it
Each commit the factory makes for a ticket with a Jira issue SHALL name the issue's key on a line of its own at the end of the message. Text of an agent SHALL NOT be able to leave it out.

#### Scenario: A commit
- **WHEN** the factory commits the work on `PLAT-7`
- **THEN** the last line of the message is `Ticket: PLAT-7`

#### Scenario: A GitHub issue
- **WHEN** the factory commits the work on issue 12
- **THEN** the message has no such line
