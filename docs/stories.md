# Stories

A story is a ticket that gets a spec before its code. The factory writes the spec as one [OpenSpec](https://github.com/Fission-AI/OpenSpec) change, opens it as a draft pull request of its own, and builds the code only after someone who can start work approves it. Triage chooses `story` for a new feature or a change of behaviour, and takes it when nothing else fits and the project sets no other default ([triage.md](triage.md)).

The workflows and their commands are compiled into the program, in `src/engine/built-in.ts`, beside `bugfix` and `trivial` ([workflows.md](workflows.md)). The spec record is in `src/spec/records.ts` ([state.md](state.md)), what the agents read about it in `src/spec/input.ts`, and the approval in `src/spec/approval.ts` and `src/dispatch/dispatch.ts`.

## The runs

A story takes at least two runs, with a wait for a person between them.

| Workflow | Started by | What it does |
|---|---|---|
| `story` | triage, like any workflow tagged `ticket` | Sets OpenSpec up when the repo has no `openspec/` folder, writes the spec, and opens the spec pull request. The ticket moves from `spec` to `spec-approval` |
| `spec-fix` | a review or comment on the spec, while the ticket is in `spec-approval` | Revises the spec, pushes it, and answers each comment on the spec pull request. Not tagged `ticket`, so triage never chooses it |
| `story-build` | a valid approval of the spec | Builds the change, reviews it, archives the OpenSpec change, opens the code pull request, and closes the spec pull request. The ticket moves to `build`, then to `review` |

Its steps, each after the one before:

| Workflow | Steps |
|---|---|
| `story` | `check` (host step `openspec-check`); `setup` (agent, `openspec-setup`), only when the check printed `missing`; `commit-setup` (host step `commit --spec --message`, with the workflow's fixed message); `propose` (agent, `story-propose`), after a setup or a skipped one, never after one that failed; `commit --spec`; `push --spec`; `pull-request --spec --then story-build` |
| `spec-fix` | `fix` (agent, `spec-fix`); `commit --spec`; `push --spec`; `reply --spec` |
| `story-build` | `started` (`status --to started`); `apply` (agent, `story-apply`); `commit`; `update`; `review` (agent, `story-review`); `commit-review`; `push`; `pull-request`; `close-spec`; `in-review` (`status --to review`) |

The host steps are those of [sandboxes.md](sandboxes.md#steps-for-github). Tests: `test/default-workflows.test.ts`, "a story", and `test/workflow-source.test.ts`, "a story".

**The setup is its own commit.** In a repo without `openspec/`, the setup agent runs `openspec init --tools none`, which writes only `openspec/config.yaml` and two empty `.gitkeep` files, and nothing in the sandbox's home. The workflow commits it with its own message, before the spec, so the spec pull request shows the setup apart. A repo that has `openspec/` skips both steps. A link or a file named `openspec` fails the check.

**What each agent does.** `story-propose` makes one change with `openspec new change`, writes its proposal, specs, design and tasks as `openspec instructions` says, and runs `openspec validate --strict` until it passes; it changes nothing outside the change's folder. `story-apply` does the change's tasks and marks them done. `story-review` resolves a conflict of the merged base branch first, reviews the code against the ticket and the specs, runs the tests on the merged files, and only then runs `openspec archive -y`, which moves the change to `openspec/changes/archive/` and merges its specs into `openspec/specs/`. Its pull request text adds to that of `review-change` a check against each requirement and, when components interact differently, a Mermaid diagram.

## What the agents read

`spec-fix` and `story-build` read `.wozka/in/spec.json` beside `ticket.json`, written while the sandbox is stopped, from the factory's spec record and never from a file in the worktree:

```json
{ "pullRequest": 40, "change": "add-order-export", "commit": "…", "folder": "openspec/changes/add-order-export" }
```

`commit` is the commit the factory last pushed to the spec branch. The workflow named with `--then` gets it too, so a build of your own reads the same. A run of one of them for a ticket without an open spec record, or before its spec pull request was opened, fails before Archon starts. `spec-fix` also reads `review.json`, as `review-fix` does, with the reviews and comments of the spec pull request ([workflows.md](workflows.md#the-fix-run)). The file is written without following a link: a link that an agent put in its place is removed, and what it pointed at stays as it was (`test/ticket-work.test.ts`, "the agent reads which spec it works on").

## A story that is continued

A run that was cut off is continued from its first step, and its agents find `.wozka/in/continued.json` ([workflows.md](workflows.md#a-run-that-is-continued)). The commands of a story then ask for this:

- **`story-propose`** finishes the change that the earlier run made, under the name it has, and makes no second one. `push --spec` takes exactly one.
- **`story-apply`**, when the change is no longer in its folder but under `openspec/changes/archive/` with a date before its name: an earlier run built and archived it. It does not validate the change, builds nothing, and only writes the message for what has no commit yet.
- **`story-review`** then reviews the build against the archived change, does not archive it again, and writes the pull request.
- When the change is in both places, the archive did not finish, or a merge that waited was undone after it. `story-apply` then removes the new copy in the archive and what the archive changed in `openspec/specs/`, and builds on.

No host step stops such a build. `e2e/story.test.ts`, "a build that was cut off after the archive", stops one twice, before and after the archive has its commit, and continues it up to its pull request. A script that does what the commands ask for takes the place of the model there. A real model did it in one trial by hand, on 23 December 2026, with the real Archon and the real sbx: a small build, stopped once, before the archive had its commit. It built nothing again and did not archive again, and its pull request was opened. A change in both places was not tried.

**A spec commit holds only the spec.** A spec pull request says that it holds only the spec, and CI runs for its branch before anybody read it. So `commit --spec` refuses the commit when anything outside `openspec/` was added, changed or deleted, or when a submodule of the ticket has a change. It names the files, commits nothing, and leaves the worktree as it was; the run fails, and a comment on the ticket starts the workflow again. The names count in git's spelling: `OpenSpec/` is another folder (`test/commit-push.test.ts`, "a spec commit holds only the spec"; `test/dispatch-stories.test.ts`, "escape: the proposing agent writes code beside the spec").

## The spec branch

The spec goes to its own branch, the ticket's branch with `-spec` after it, such as `wozka/12-export-orders-spec`. The ticket's own branch is not pushed until the build. Every `push --spec`:

- computes the change from the factory's own git: the folders the ticket's commits add directly under `openspec/changes/`, against where they branched from the latest base branch, `archive` left out. It has to be exactly one, with a plain name, or nothing is pushed;
- looks at each commit that the push would add to GitHub. One that changes a file outside `openspec/` refuses the push and is named with the file, also when a later commit takes the change back, and also when it is a merge that brings the file. So a workflow of your own that commits without `--spec` is held to the same rule. To go on, take the commit itself out of the ticket's branch. Commits that GitHub has already, such as a person's that the factory took, are not looked at again (`test/commit-push.test.ts`, "the spec branch");
- pushes without force, with the checks and LFS uploads of every push. When GitHub has that branch with commits the worktree does not have, nothing is pushed, and the factory records that the branch is not its own;
- records the commit GitHub accepted, and the change, in the spec record.

The factory deletes the spec branch at the end of the ticket, and when it starts over, only when its own first push made it, and only while its head is a commit the factory pushed or took (`test/commit-push.test.ts`, "the spec branch"; `test/ticket-close-story.test.ts`, "a story at the end and at a start over" and "a spec branch with commits of others is kept").

## The spec pull request

`pull-request --spec` opens a draft from the spec branch to the base branch, with the agent's text and the factory's footer:

> For #12. This pull request holds only the spec. To start the build, add the label `approved` or comment `approved`. To ask for changes, comment here. The factory closes it without a merge once the code pull request is open.

With [a GitHub App of your own](github-app.md#spec-pull-requests) and `spec_pull_requests: true`, the app opens this pull request, and the footer names one more way to approve:

> To start the build, approve this pull request in a review, add the label `approved` or comment `approved`. The text of an approving review is not read. To ask for changes, comment here or request changes.

The code pull request is opened under your account in both cases (`test/host-steps-app.test.ts`, "who opens the spec pull request").

"For" is no closing word: merging the spec pull request closes no issue. The label is `labels.approved` of the machine configuration. The step records the pull request and the workflow its approval starts, and moves the ticket from `spec` to `spec-approval`, in one transaction. A repeated step finds the one it opened. The code pull request links the spec pull request below `Closes #12` (`test/host-steps-pull-request.test.ts`, "the spec pull request").

## How to approve

Add the label `approved` to the spec pull request, comment `approved` on it, or approve it in a review. GitHub offers the review only to somebody other than the one who opened the pull request: to you when [the app opens it](github-app.md#spec-pull-requests), and otherwise to the other people on the project's list. An approval starts the build only when:

- it comes from someone who can start work ([poller.md](poller.md#who-can-start-work)). A label, comment or review of anyone else is not an approval;
- it is on the ticket's spec pull request;
- GitHub's head of the spec pull request, when the poller read the approval, is the commit the factory pushed last, or the commit of a person's that it took last ([Pushing to the spec branch](#pushing-to-the-spec-branch)). Any other commit on the spec branch makes it another version. For a review it is the commit that GitHub names as the one reviewed;
- GitHub's time of the approval is later than GitHub's time that the factory asked for right after that push, or, for a commit it took, when it first read that commit. The poller learns the head only when it reads the approval, which can be after a revision was pushed: an approval made before the push is for the version before, even when the head is the new commit by then. An approval in the same second as the push counts as before it, so approve again if you are told so;
- the ticket's branch in the factory's clone is still at that commit. A revision that committed and whose push failed leaves it ahead: then nothing starts, the approval is done, and `wozka watch` says why. A comment starts the revision again.

**An approving review** of someone who can start work is an approval of the commit they reviewed. Of a colleague who cannot, it is a review: it is answered by a revision, like a comment. So is a review that requests changes or only comments, whoever wrote it.

**The build does not read the text of an approving review**, nor the comments on lines that come with it. When it has a text, `wozka watch` says so, without the text. To have something changed first, comment or request changes. The tests: `test/spec-approval-review.test.ts`, "an approving review, when the app opened the spec pull request".

**Where a repo requires a review before a merge**, your approval on a spec pull request that the app opened counts for GitHub as that of a second person. The factory closes that pull request without a merge, but does not keep a person from merging it: [github-app.md](github-app.md#spec-pull-requests).

When approvals and comments wait together, the newest, by GitHub's time, decides. An approval after a comment starts the build, and the comment is done; a comment after an approval starts a revision, and the approval is done (`test/spec-approval.test.ts`).

## A revision

While the spec waits, a review on the spec pull request, or a comment on it or on the issue from someone who can start work, starts `spec-fix` for the newest of them. Comments written while `story` ran start the first revision once the spec pull request is open. The agent revises only the ticket's change, validates it, and answers each comment, also when it changes nothing; then nothing is committed or pushed, and an approval of the commit pushed before still starts the build.

When a revision fails or reaches its time limit, the spec pull request gets one comment:

> The changes to the spec did not finish. A review or a comment from someone who can start work starts them again.

Nothing is tried again by itself (`test/dispatch-stories.test.ts`, "a story").

## An approval for another version

An approval of a commit before the one the factory pushed last, such as `approved` written before a revision was pushed, starts nothing, also when the poller read it only after the push. The spec pull request gets one comment for it:

> This approval was for an earlier version of the spec. Approve the current version to start the build.

`wozka watch` says so too. Approve again to start the build.

## Pushing to the spec branch

You can edit the spec yourself while it waits for an approval: push commits to the factory's spec branch, such as `wozka/12-export-orders-spec`, on top of the commit it pushed last. The factory takes them, or tells you why not. It decides from its own git, never from a text.

**When.** Before it judges an approval or starts `spec-fix`, at a pass of `wozka watch` with an approval, review or comment for a ticket in `spec-approval` and no run active or waiting, the factory reads the spec branch on GitHub. When the head is the commit it pushed or took last, nothing happens.

**What is taken.** Commits added on top of that commit, which together change only files in the ticket's change folder, `openspec/changes/<change>/`, with no link or submodule among the files they change. Then, with the sandbox stopped, the factory checks that the ticket's branch is at its own last commit and has nothing that is not committed, fast-forwards the worktree to the head, and records the head with GitHub's time when it first read it. `wozka watch` says that it took them. The next revision is pushed on top of your commits, without force, and an approval of the head starts the build.

**An approval needs to come after the factory read your commit.** An approval given on GitHub before the factory first read the head is for an earlier version, even when it names the head: the spec pull request gets the comment that the current version needs approving. So after a push, a first approval is usually answered with that comment, because the approval is what makes the factory read the branch; approve again. A comment after your push also gets it read, and starts a revision.

**What is refused.** Nothing is taken when:

- the branch was rewritten, so that the factory's last commit is no longer in it, such as after a force push;
- the added commits together change a file outside the change folder, such as `src/orders.ts`;
- they add or change a link or a submodule, also inside the change folder.

The spec pull request then gets one comment per head, which says why and names the files with plain names; other names are only counted. `wozka watch` says it once. Approvals, reviews and comments for the ticket are done and start nothing, neither the build nor a revision, until the head changes.

**How to go on.** Push the branch back to the factory's last commit, which the comment names, with or without your commits of the change folder on top of it; or close the spec pull request to start over. A commit that undoes the changes outside the change folder also works, since only what the commits change together counts.

**At the end.** The spec branch is deleted at the end of the ticket or at a start over only while its head is a commit the factory pushed or took. With commits it did not take, the branch stays on GitHub, and `wozka watch` says that it holds commits the factory did not take.

Tests: `test/spec-approval.test.ts`, "a person's commits on the spec branch are taken" (a person edits the spec, taken once, the approval of a taken commit, and the escape of an approval given before the factory read the commit) and "commits that cannot be taken are told" (the escapes of a commit outside the change and of a rewritten branch, and a link inside the change folder); `test/ticket-close-story.test.ts`, "a spec branch with commits of others is kept". The code is in `src/spec/take.ts`.

## A rejected spec

Close the spec pull request without merging it to reject the spec. The ticket starts over, as a code pull request closed without a merge does ([review.md](review.md#a-pull-request-closed-without-a-merge)): the issue gets the comment with the link to the spec pull request, the spec branch is deleted, the worktree and sandbox are removed, and your next comment is triaged again.

Merging the spec pull request does nothing: it closes no issue, the ticket stays in `spec-approval`, and `wozka watch` says that the spec still waits for an approval. Marking it ready for review does nothing either.

Do not merge it. GitHub merges no draft, so a merge needs someone to mark it ready first. After a merge the factory cannot revise the spec: with a merge commit the spec branch adds no change to the base branch any more, so its push is refused, and after a squash there is no open pull request to answer on. Every revision then ends in the notice that the changes did not finish. An approval still starts the build. To reject the spec, close it without a merge.

## After the build

`close-spec` runs after the code pull request is open. It posts one comment on the spec pull request, closes it without a merge, and marks the spec record closed:

> The build is in https://github.com/acme/webshop/pull/41. This spec pull request is closed without a merge, as the factory does with every spec it has built.

The spec's files reach the base branch with the code pull request, already archived. A spec pull request that is still open when the ticket ends, because `close-spec` failed, is closed then with a comment of its own ([review.md](review.md#the-end-of-a-ticket)).

A `story-build` that fails before it moved the ticket to `build` leaves it in `spec-approval`: a comment starts `story-build` again, not a revision. One that fails later is started again by a comment like any work ([workflows.md](workflows.md#when-a-run-fails)).

## A spec you wrote yourself

You can write the spec yourself, for example with `/openspec-explore`, and hand it over. The factory then skips triage, the spec run and the approval: you wrote the spec, so it builds it with `story-build`. There are two routes. Both end in a code pull request on a branch of the factory's own.

**What a spec is.** One OpenSpec change: exactly one folder under `openspec/changes/`, with a plain name, a `proposal.md`, and a `tasks.md` with at least one open task (`- [ ]`). It holds only plain files, no link and no submodule, and at most 1 MB. It changes no other change. In a repo whose base branch has no `openspec/` yet, a spec may also add the rest of `openspec/`, such as `openspec/config.yaml`. In a repo that has it, a change to `openspec/config.yaml` or `openspec/specs/` makes the pull request a handed-over pull request, not a spec ([pull-requests.md](pull-requests.md)). The factory decides all of this from its own git, never from a text (`src/spec/developer.ts`).

### From GitHub: a spec pull request

1. Push a branch, such as `ana/export-orders`, whose commits add only the change under `openspec/changes/`.
2. Open a draft pull request for it, and trigger the factory on it, as for an issue.

**The light check.** At the next pass the factory checks the spec at the commit it builds. When something is missing, the spec pull request gets one comment that lists it, and nothing starts:

> This spec cannot be built yet:
>
> - The change has no open task: `tasks.md` has no line `- [ ]`.
>
> Push the missing parts to this branch, then comment on this pull request: the factory checks it again as it is then.

A comment from someone who can start work checks it again. A push alone does not.

**Which commit is built.** The commit that was vouched for: for the trigger, the head that the poller read and recorded with it; for a comment, the head when the factory reads it at that pass. A push after the trigger, by anyone, is not built unless a comment of someone who can start work comes after it. When GitHub no longer has the trigger's commit, as after a force push, the factory checks the pull request as it is now, and its comment says so. The tests: `test/developer-spec.test.ts`, "The spec built is the vouched commit": the escape "a push after the trigger is not taken", with its control.

**The build.** When the check passes, the spec pull request gets one comment:

> The factory builds the change `export-orders` at commit `3f2a9c1d0e4b`.
>
> - Later pushes to this branch are not taken.
> - Changes go through the code pull request that the factory opens.
> - This pull request will be closed once the code pull request exists. Its branch stays.

`story-build` runs in a worktree on the factory's own branch, such as `wozka/57-export-orders`, which starts at that commit; your branch is never pushed to. The code pull request holds your spec's commits, the code and the archived change. It is ready for review, links the spec with `Spec: #57`, and closes nothing. Then `close-spec` closes the spec pull request without a merge, with one comment, and leaves its branch. From there on it is the review loop of any story: ask for changes on the code pull request ([review.md](review.md)).

A build that fails is told on the spec pull request, once; a comment there starts it again, in the same worktree. The ends of a developer's spec start nothing over: [review.md](review.md#a-developers-spec).

In a project that [requires tickets](jira.md#required-tickets), the factory creates an issue in Jira before the first build, and links it.

The tests: `test/developer-spec.test.ts` (the check, the vouched commit, the start comment once, no approval), `test/pull-request-tickets.test.ts`, "a developer's spec", and `test/dispatch-work.test.ts`, "a developer's spec".

### From the terminal

Three commands, each with `--json` for a script:

```sh
wozka spec start github.com/acme/webshop export-orders
wozka spec hand-off export-orders
wozka spec drop export-orders
```

- **`wozka spec start <repo> <name>`** makes a worktree on `wozka/spec-export-orders`, from the latest base branch, with its sandbox, and prints its folder. The ticket is `spec-export-orders`. A name is plain, at most 40 characters, and is never used again in that repo, also not in other upper and lower case. Write the change there with your own tools, or in its sandbox with `wozka shell spec-export-orders` ([sandboxes.md](sandboxes.md)).

  With `--ticket PLAT-7` the work is linked to that issue, in a project whose tickets are in Jira: its commits and pull request name it, and its status moves. A key that Jira does not show you, or of another Jira project, is refused before anything is made. Without `--ticket`, in a project that [requires tickets](jira.md#required-tickets), the factory creates an issue first and prints its key. When Jira gave no answer to that, run the same command again: it looks for the issue before it creates one.
- **`wozka spec hand-off <name>`** commits what changed under `openspec/`, with the author of the machine configuration, checks the spec as above, and hands it over: `wozka watch` builds it at its next pass, and opens the code pull request. Only plain files under `openspec/` are taken: a file outside it, a link, or a changed `.git` file is named and refused, and nothing is committed or handed over. When the check fails, the commit stays and nothing is handed over: fix the spec and hand it over again. After a failed build, the same command starts the build again: it commits only what changed under `openspec/` and checks the spec again, except that every task may be done, and says which files the failed build left outside it, which stay in the worktree for the next build.
- **`wozka spec drop <name>`** ends a spec whose code pull request does not exist yet: it removes the worktree, the sandbox and the local branch, and deletes the branch on GitHub if a run pushed it.

An AI tool can do this too, through the factory's [MCP server](mcp.md): `start_spec` and `hand_off_spec` do what `start` and `hand-off` do, and `request_spec_drop` asks you to drop a spec. The spec is dropped only after you confirm that in a terminal.

`hand-off` and `drop` refuse while a run, a step or a shell holds the spec's sandbox, and once the code pull request is open; from then on, ask for changes with a comment there. Nothing reads a ticket for such a spec: the spec is the whole request. It has no thread on GitHub before its code pull request, so a failed build is said only in `wozka watch`, with the command that starts it again. A comment on an issue in Jira that it is linked to starts nothing.

The tests: `test/spec-cli.test.ts`, `test/cli.test.ts`, "wozka spec", `test/dispatch-work.test.ts`, "a spec from the terminal", and `test/review-loop.test.ts`, "The code pull request is the record of a terminal spec". In the real sbx: `sandbox/spec.test.ts`. A test checks that every `wozka spec` command shown here exists with that usage (`test/spec-cli.test.ts`, "the commands in docs/stories.md").

## The OpenSpec CLI's version

Every sandbox for work has the OpenSpec CLI, `@fission-ai/openspec` in the version of `tools.openspec` in `pins.json` (2.4.1), installed with `npm install --global` while the npm registry is open, and run with the repo's own Node where its stack names one, otherwise the factory's pinned Node. `OPENSPEC_TELEMETRY=0` is set for the agents. A new version comes with a new release of the factory, and makes the work sandboxes again ([sandboxes.md](sandboxes.md#the-openspec-cli)).
