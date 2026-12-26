# Superprojects

A superproject is a repo that has other repos as git submodules. When you list those repos, a ticket of the superproject works on all of them.

For example, ticket 12 of `platform` asks for an export of orders. The agent changes the API in `libs/api` and the page in `services/app`, runs the tests of both, and you get one pull request in each of those repos.

**The rules in short**

- Make tickets in the superproject, never in a submodule's repo.
- Agents work on the latest base commit of each submodule, not on the commit that the superproject points to.
- The factory never changes those pointers. You move them once the pull requests in the submodules are merged.
- A pull request that you hand over in a superproject, such as one from Dependabot, is looked at alone, without the submodules' code.

## Which submodules count

List them in `~/.wozka/config.yaml`, beside the superproject's `repo`:

```yaml
projects:
  - repo: github.com/acme/platform
    submodules:
      - github.com/acme/platform-api
      - github.com/acme/platform-app
    people: [rui-acme]
```

- **Only listed submodules are used.** The superproject's `.gitmodules` says where each belongs, but not which count: a commit there could otherwise bring any repo you have a token for into a sandbox.
- **The people of the project count for all its repos.** A repo in the list has no project of its own, and is in one project only. The factory refuses the file otherwise, and names both projects.
- **The list goes with `repo`.** Beside `repos` it is refused, because it would not be clear which repo has the submodules.
- **It is a security setting.** A change through `wozka config` or a session needs your confirmation ([configuration.md](configuration.md#changing-it-with-wozka-config)).

Tests: `test/machine-config.test.ts`, "submodules"; `test/config-change.test.ts`, "escape: a session adds a repo to the submodules".

## Which submodules can change

Before each run the factory checks the token of every repo of the ticket, and who can see the repo. Nothing is started, and no run is counted, when one check fails.

| Superproject | Submodule | Then |
|---|---|---|
| private | private, with a token | Agents can change it |
| private | public | It is only read. Private work never goes into a public repo |
| public | public, with a token | Agents can change it |
| public | private | Refused: its code could end up in a public issue or pull request |
| any | public, without a token | It is only read |
| any | private, without a token | Refused, with the command that adds the token |
| any | one that agents can change, with a token of another GitHub account | Refused: `wozka watch` works for one account, and would not see the pull request there |

- **What was decided for a ticket stays.** A submodule that is only read stays so until the ticket ends. When one that can change becomes public later, the next run, push or pull request is refused.
- **A submodule that you take off the list** stops the tickets that work on it: their next run is refused until you list it again.
- **Submodules that are not listed** have an empty folder, which has to stay empty. `wozka watch` names them when a ticket starts.
- **A submodule's place comes from `.gitmodules`** on the base branch. The factory refuses a place that leads out of the folder, is used twice, or has a part with a meaning of its own, such as `.git` or `.github`, also in another spelling.

Tests: `test/superproject-start.test.ts`, with "private code in a public ticket"; `test/gitmodules.test.ts`.

## The ticket's folder

```
~/.wozka/worktrees/github.com/acme/platform/12     platform
├── libs/api                                       platform-api, a git repo of its own
└── services/app                                   platform-app, a git repo of its own
```

Each repo is on the ticket's branch name. How the folders are made, updated and removed is in [worktrees.md](worktrees.md#a-ticket-with-several-repos).

## The sandbox

A ticket has one [sandbox](sandboxes.md) for all its repos. It holds the ticket's folder and nothing else of your machine.

**A git per repo.** In the folder of each repo, `git status` and `git diff` show the changes of that repo alone. The changes of a submodule do not show in the superproject.

**What agents can change.** The `.git` file of each repo is hidden. In the superproject's folder only a program with root gets past that. In a submodule's folder any program can: it moves the folder away and makes another in its place. So before each start, after each step and after each shell, the factory stops the sandbox and looks at every repo, before any git on your machine does:

| It finds | It does |
|---|---|
| A `.git` file that is not its own | Restores it. When that was during a step, the step fails and the sandbox is removed |
| A link or a file where a folder of a submodule's path was, or no folder | Reads and writes nothing behind it. The step fails and the sandbox is removed. The next run makes the folder again from the ticket's branch, so work there that was not committed is lost |

**Tools and sites.** The sandbox has the tools and registries that the base branch of each repo calls for, and what each `.wozka/sandbox.yaml` asks for. You approve each file for its own repo, and a refusal names every repo that waits, with its command. The `.archon/` folder of a submodule has no effect.

> **A site with `access: full` is open to the code of all repos.** You approve it for one repo, but the ticket has one sandbox: an agent can send the code of the superproject and of every listed submodule there.

**One version of each tool:**

1. The version that the superproject names, in its approved `.wozka/sandbox.yaml` or in a version file in its root. That also works for a tool that only a submodule uses.
2. Otherwise the version that the submodules name. `20` and `20.11.1` agree, and the longer one counts.
3. Otherwise the factory's default.

When the submodules do not agree, no sandbox is made. The error names each version with its repo and file. Name the version to use in the superproject. A range in `engines` that the factory's default fits counts as naming no version, so the sandbox can then have a version outside that range, when another repo names one.

A change in the list of submodules' folders makes a new sandbox.

**Instructions.** The [`WOZKA.md`](wozka-md.md) files of the superproject and of each submodule that the ticket may change are given to the agents, each with its folder. Those of a submodule that is only read are not: it can be a stranger's repo (`test/instructions-file.test.ts`, "submodules count as folders").

**How long it takes.** The first opening of a ticket took 15 to 16 seconds with three repos, and 14 to 15 with one. After a stop it took 4 seconds. Measured twice on 22 December 2026 on one Mac with Apple silicon, with sbx 0.56.0 and its image there already. The repos were tiny and on the same Mac, each with a `package.json` that names no version of Node. The time to clone real repos comes on top.

The code: `src/sandbox/ticket-sandbox.ts` and `src/sandbox/needs.ts`. Tests: `test/superproject-sandbox.test.ts` and `test/sandbox-needs.test.ts` with the stand-in for sbx, `sandbox/superproject.test.ts` with the real one.

## Triage

[Triage](triage.md) reads a copy of the superproject with the latest base commit of each listed submodule in its folder. The folders of the others are empty. Its input names the repos under `superproject`. It is not asked which of them a ticket is about, and an answer that names one is refused. Of the approvals it needs only that of the superproject's `.archon/`. It is given the same `WOZKA.md` files as the agents that work on the ticket.

Tests: `test/superproject-triage.test.ts`.

## Commits and pull requests

The workflows are the same as for one repo. The steps do each repo:

- **Commit.** One per changed repo, with one message. When one repo has something that is never committed, such as a changed workflow of CI, no repo gets a commit.
- **Push.** Every repo is checked for secrets, and for commits of others on the branch, before the first is pushed.
- **Pull request.** One per changed repo, the submodules first and the superproject last, with one title and text. Each names the ticket as `Part of acme/platform#12`, and links those opened before it. None closes the issue by itself.
- **The text of all goes on each.** The agent writes one text, so a pull request in one repo also names files of the others.
- **No order is enforced.** GitHub cannot keep you from merging the superproject's first. The links show what belongs together.
- **CI of the superproject's pull request** sees the commits that the superproject points to, and not the new work in the submodules. It can fail until you move the pointers.

**A story** has its spec in the superproject only. The push of the spec is refused when a submodule has a change. The build then changes each repo it needs. For a spec of your own, use `wozka spec start` with the superproject: its folder has the submodules' code to read, and a handoff is refused when a submodule has a change. After a failed build, what the build left in the submodules stays for the next one, as its files in the superproject do.

Tests: `test/superproject-host-steps.test.ts`; `test/spec-approval.test.ts`, "the spec is in the superproject"; `test/spec-cli.test.ts`, "in a superproject"; `test/pull-request-tickets.test.ts`, "in a superproject".

## Reviews and comments in the submodules' repos

A ticket has a pull request in each repo it changed. `wozka watch` reads all of them, and a review or comment on any of them belongs to the one ticket. How it reads them is in [poller.md](poller.md#the-repos-of-submodules).

- **Make tickets in the superproject.** The trigger label on an issue or pull request of a submodule's repo starts nothing. `wozka watch` says so once and names the superproject.
- **The people of the project can start work in every repo of the list.** They need no rights in a submodule's repo for their comments to count.
- **A review counts by the rights in its own repo.** A colleague who can write to the superproject, but not to the submodule's repo, is not listened to on the pull request there.
- **A submodule without a token is not read**, nor is a public one while the superproject is private: tickets only read its code. `wozka watch` says so at its start. After you add a token, start `wozka watch` again.
- **One fix run answers all.** What waits on several pull requests starts one run. Each reply goes to the pull request of its comment, and the general answer to each one where somebody asked.
- **A pull request in a submodule's repo cannot be handed over.** One from Dependabot there starts nothing. Hand it over in a project of its own, or merge it yourself.
- **One record for all.** What an agent reads names the repo of each review and comment, so pull request 7 of one repo is never taken for pull request 7 of another.

Tests: `test/superproject-poller.test.ts`; `test/superproject-review.test.ts`; `test/vouched-thread.test.ts`, "each item names its repo"; `test/jira-thread.test.ts`, "the submodules of its repo belong to it".

## When a pull request is merged or closed

Each pull request of a ticket is merged or closed on its own. What follows depends on whether another one is still open. A spec pull request does not count here; a draft does.

| What happens | Another is open | It was the last |
|---|---|---|
| Merged | Its branch is deleted on GitHub, and that repo's worktree goes back to the latest base branch. A run that is active goes on; this waits until it ended. | The ticket ends, unless another repo still waits for its pull request: see below. |
| Closed without a merge | A run that is active is cancelled. Then the branch is deleted, and what the ticket changed in that repo is gone. | One was merged: the ticket ends. None was: it starts over, with one comment on the issue that links all. |

- **A cancelled run does not start again by itself.** A review or a comment starts the fix again, and `wozka watch` says so.
- **Commits that were not merged are kept.** When the ticket's branch has later commits, here or on GitHub, both the branch and the worktree stay for the next pull request. They also stay when GitHub refuses to delete the branch.
- **After a close, that repo can get another pull request.** A later fix run that changes it again opens one. When GitHub refused to delete the closed branch, the other repos go on, but a new change in that repo cannot be pushed over the old one: the step says that the branch moved, and pushes nothing in any repo. Delete the branch on GitHub then.
- **At the end, everything goes.** The ticket's branches in all repos are deleted on GitHub. A refusal in one repo does not keep the others, and `wozka watch` says which branch stays.
- **The issue is closed when every pull request was merged.** When some were closed without a merge, the issue stays open and gets one comment that links each with how it ended. When GitHub refuses to close it, the ticket still ends, and `wozka watch` says why. An issue in Jira is not moved.
- **A pull request that ended before the factory recorded how does not count as merged.** The comment says that it is not known.
- **A merge before all pull requests are open does not end the ticket.** A run can fail after it opened the first one. While the ticket is in `build` and another repo has a change that never got a pull request, a merge ends nothing. `wozka watch` names that repo, and a comment starts the work again; for a spec from the terminal, hand it over again. To end the ticket without that change, close its issue. A close without a merge of the last open one is not held up by this.
- **A change without a pull request after a fix run.** The factory's own `review-fix` opens one in each repo that got a change. A workflow of your own needs the step `pull-request --missing` for that, after `push`. Without it, `wozka watch` names the repo once. When the ticket ends, that change is lost.
- **A failed fix run is said on one pull request**: the one whose review or comment started it, or else the oldest open one.

Tests, all in `test/`: `superproject-merge.test.ts` and `superproject-merge-kept.test.ts` for a merge of one; `superproject-close.test.ts` for a close of one; `superproject-end.test.ts`, `superproject-end-refused.test.ts` and `superproject-end-unmerged.test.ts` for the end; `superproject-end-others.test.ts` for what does not count and for fix runs; `superproject-unopened.test.ts` for a merge before all are open; `github-api.test.ts`, "an issue is closed as completed".
