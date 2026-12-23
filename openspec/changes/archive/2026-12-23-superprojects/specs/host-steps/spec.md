# Spec Delta

## MODIFIED Requirements

### Requirement: Some changes are never committed
The factory SHALL refuse a commit, change nothing and name the files when the worktree has a change in `.github/workflows/`, a changed or deleted submodule that has no worktree of the ticket's, a changed `.gitmodules` file in a repo with submodules, a git repo in one of its folders that is no worktree of the ticket's own, or a Git LFS pointer to a file that is not there.

#### Scenario: A workflow of CI
- **WHEN** an agent changed `.github/workflows/test.yml` and other files
- **THEN** nothing is committed, and the refusal names that file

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
