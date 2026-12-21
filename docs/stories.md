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
| `story` | `check` (host step `openspec-check`); `setup` (agent, `openspec-setup`), only when the check printed `missing`; `commit-setup` (host step `commit --message`, with the workflow's fixed message); `propose` (agent, `story-propose`), after a setup or a skipped one, never after one that failed; `commit`; `push --spec`; `pull-request --spec --then story-build` |
| `spec-fix` | `fix` (agent, `spec-fix`); `commit`; `push --spec`; `reply --spec` |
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

## The spec branch

The spec goes to its own branch, the ticket's branch with `-spec` after it, such as `wozka/12-export-orders-spec`. The ticket's own branch is not pushed until the build. Every `push --spec`:

- computes the change from the factory's own git: the folders the ticket's commits add directly under `openspec/changes/`, against where they branched from the latest base branch, `archive` left out. It has to be exactly one, with a plain name, or nothing is pushed;
- pushes without force, with the checks and LFS uploads of every push. When GitHub has that branch with commits the worktree does not have, nothing is pushed, and the factory records that the branch is not its own;
- records the commit GitHub accepted, and the change, in the spec record.

The factory deletes the spec branch at the end of the ticket, and when it starts over, only when its own first push made it (`test/commit-push.test.ts`, "the spec branch"; `test/ticket-close.test.ts`, "a story at the end and at a start over").

## The spec pull request

`pull-request --spec` opens a draft from the spec branch to the base branch, with the agent's text and the factory's footer:

> For #12. This pull request holds only the spec. To start the build, add the label `approved` or comment `approved`. To ask for changes, comment here. The factory closes it without a merge once the code pull request is open.

"For" is no closing word: merging the spec pull request closes no issue. The label is `labels.approved` of the machine configuration. The step records the pull request and the workflow its approval starts, and moves the ticket from `spec` to `spec-approval`, in one transaction. A repeated step finds the one it opened. The code pull request links the spec pull request below `Closes #12` (`test/host-steps.test.ts`, "the spec pull request").

## How to approve

Add the label `approved` to the spec pull request, or comment `approved` on it. An approval starts the build only when:

- it comes from someone who can start work ([poller.md](poller.md#who-can-start-work)). A label or comment of anyone else is not an approval;
- it is on the ticket's spec pull request;
- GitHub's head of the spec pull request, when the poller read the approval, is the commit the factory pushed last. A commit someone else pushed to the spec branch makes it another version;
- GitHub's time of the approval is later than GitHub's time that the factory asked for right after that push. The poller learns the head only when it reads the approval, which can be after a revision was pushed: an approval made before the push is for the version before, even when the head is the new commit by then. An approval in the same second as the push counts as before it, so approve again if you are told so;
- the ticket's branch in the factory's clone is still at that commit. A revision that committed and whose push failed leaves it ahead: then nothing starts, the approval is done, and `wozka watch` says why. A comment starts the revision again.

An approving review of a colleague is a review, not an approval: it is answered by a revision, like a comment. Taking an approving review as an approval is left for later.

When approvals and comments wait together, the newest, by GitHub's time, decides. An approval after a comment starts the build, and the comment is done; a comment after an approval starts a revision, and the approval is done (`test/spec-approval.test.ts`).

## A revision

While the spec waits, a review on the spec pull request, or a comment on it or on the issue from someone who can start work, starts `spec-fix` for the newest of them. Comments written while `story` ran start the first revision once the spec pull request is open. The agent revises only the ticket's change, validates it, and answers each comment, also when it changes nothing; then nothing is committed or pushed, and an approval of the commit pushed before still starts the build.

When a revision fails or reaches its time limit, the spec pull request gets one comment:

> The changes to the spec did not finish. A review or a comment from someone who can start work starts them again.

Nothing is tried again by itself (`test/dispatch.test.ts`, "a story").

## An approval for another version

An approval of a commit before the one the factory pushed last, such as `approved` written before a revision was pushed, starts nothing, also when the poller read it only after the push. The spec pull request gets one comment for it:

> This approval was for an earlier version of the spec. Approve the current version to start the build.

`wozka watch` says so too. Approve again to start the build.

## A rejected spec

Close the spec pull request without merging it to reject the spec. The ticket starts over, as a code pull request closed without a merge does ([review.md](review.md#a-pull-request-closed-without-a-merge)): the issue gets the comment with the link to the spec pull request, the spec branch is deleted, the worktree and sandbox are removed, and your next comment is triaged again.

Merging the spec pull request does nothing: it closes no issue, the ticket stays in `spec-approval`, and `wozka watch` says that the spec still waits for an approval. Marking it ready for review does nothing either.

Do not merge it. GitHub merges no draft, so a merge needs someone to mark it ready first. After a merge the factory cannot revise the spec: with a merge commit the spec branch adds no change to the base branch any more, so its push is refused, and after a squash there is no open pull request to answer on. Every revision then ends in the notice that the changes did not finish. An approval still starts the build. To reject the spec, close it without a merge.

## After the build

`close-spec` runs after the code pull request is open. It posts one comment on the spec pull request, closes it without a merge, and marks the spec record closed:

> The build is in https://github.com/acme/webshop/pull/41. This spec pull request is closed without a merge, as the factory does with every spec it has built.

The spec's files reach the base branch with the code pull request, already archived. A spec pull request that is still open when the ticket ends, because `close-spec` failed, is closed then with a comment of its own ([review.md](review.md#the-end-of-a-ticket)).

A `story-build` that fails before it moved the ticket to `build` leaves it in `spec-approval`: a comment starts `story-build` again, not a revision. One that fails later is started again by a comment like any work ([workflows.md](workflows.md#when-a-run-fails)).

## The OpenSpec CLI's version

Every sandbox for work has the OpenSpec CLI, `@fission-ai/openspec` in the version of `tools.openspec` in `pins.json` (2.4.1), installed with `npm install --global` while the npm registry is open, and run with the repo's own Node where its stack names one, otherwise the factory's pinned Node. `OPENSPEC_TELEMETRY=0` is set for the agents. A new version comes with a new release of the factory, and makes the work sandboxes again ([sandboxes.md](sandboxes.md#the-openspec-cli)).
