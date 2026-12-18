# Tasks

Decisions are those in `design.md`. Every escape test has a control that shows that the planted file takes effect without the guard. Names and addresses in tests are made up.

## 1. Facts about Archon

- [x] 1.1 Turn the tables "What takes effect" and "What Archon takes for the folder" into `e2e/repo-guard.test.ts` with the real Archon, without a guard yet: these are the controls of group 4, and the files the design relies on as harmless (decision 9). Done when each row marked "Run" that a test can show on a Mac has one, and the row about the program for Claude Code is tried with the provider in place, with its result in the table
- [x] 1.2 When a result contradicts the design, stop and ask the maintainer. Done when `design.md` and the specs hold nothing a test has shown to be wrong, and `openspec validate repo-guard --strict` passes

## 2. The record

- [x] 2.1 Add the step with the table of decision 3, and the kind to `approve` and `isApproved` in `src/state/approvals.ts` and their callers. Done when tests cover every scenario of "An approval is for exactly one content", a store of the previous form among them, and the existing tests of the store pass
- [x] 2.2 Add `approvalsOf` and `revoke`. Done when tests show the order by date, that another spelling of the repo's name in upper and lower case finds the same rows, and that other repos keep theirs
- [x] 2.3 Bring `docs/state.md` up to date: the kinds, taking back, and that approvals are not signed and why. Done when the doc and the code name the same kinds and calls

## 3. The content

- [x] 3.1 Write `src/guard/content.ts` for a folder on disk (decision 2). Done when tests cover every scenario of "Every file in the folder counts", "Some content is never approved" and "Checking does not lead outside the worktree" that is about reading, each with the file in the root of `.archon/` and deeper, and when a link to a file outside is shown not to be opened
- [x] 3.2 Read the base branch with the same function, with the path for `fetchLfs` in `src/worktree/clone.ts`. Done when tests cover every scenario of "One approval for the same files", an LFS file, an `ident` rule, a submodule and a second spelling in the commit, and show that no filter of the repo runs and the scratch folder is gone afterwards, also after a failure
- [x] 3.3 Keep content as a tree under `refs/wozka/approved/` and compare two of them (decision 7). Done when tests show that the tree has the exact bytes on disk despite filters in the repo, that it survives `git gc --prune=now`, that a fetch works beside it, that a `.gitattributes` file with `-diff` hides nothing, and that the ref is gone after taking the approval back

## 4. The guard

- [x] 4.1 Write `src/guard/guard.ts` with `NotApproved`, and one function that makes text from a repo safe to show, in a file of its own (decisions 4 and 6). Done when tests cover every scenario of "A refusal says what to do", and the function with control characters, each character that changes direction, invisible ones, and ordinary text in several scripts that stays as it is
- [x] 4.2 Call it in `openTicket` and `openTriage`, and name the command in the error of `needsFor`. Done when tests with the stand-in cover every scenario of "No run without approval" and of "Only what the developer approved", and show that no sandbox was started in any refusal
- [x] 4.3 Call it after each step and after a merge. Done when tests cover every scenario of "Checked again during a run", that the sandbox and the agent's files stay, and that a step that failed for another reason shows both reasons
- [x] 4.4 Add `duringRun` and the lock `active`, and let `wozka shell` look at it (decision 5). Done when tests with several processes cover every scenario of "A run has the worktree to itself" and "A run goes first", also when a run begins in the moment between the shell's check and its start, and that the agent steps of a run are not held up by it
- [x] 4.5 Add the guard's half of the escape tests to `e2e/repo-guard.test.ts`, with `duringRun` and the script in the place of Claude Code: settings on the base branch, settings an agent wrote, an ignored file, a link, another spelling, and settings written by an agent step before a child workflow. Done when each is refused before the planted file takes effect, each control still shows that it would, and the tests in `e2e/agent-step.test.ts` pass with their workflows approved
- [x] 4.6 Describe the check in `docs/sandboxes.md` and `docs/worktrees.md`: what is covered, when, what is refused for good, and what a caller has to do. Update the sentence about shells between steps. Done when the docs and the specs agree, and the example with the calls runs as written in a test

## 5. The commands

- [x] 5.1 Write what `wozka approve` shows, as a function from kept content to text (decision 6). Done when tests cover every scenario of "The change is shown", "What is shown cannot mislead" and "The risk comes first", a deleted file, a file that only became executable, and content that is the same in both places
- [x] 5.2 Write `src/cli/approve.ts` for a repo, with `--base`. Done when tests with a terminal cover every scenario of "The developer approves what they were shown" and "Only at a terminal", with Ctrl-C, the end of the input, and files that change while the question is open
- [x] 5.3 Add tickets to it. Done when tests cover every scenario of "A repo or a ticket", a ticket in Jira and one on GitHub with the same key, and that an active run or shell goes on
- [x] 5.4 Write `src/cli/approvals.ts` and `src/cli/revoke.ts`. Done when tests cover every scenario of "Approvals can be looked up" and "Approvals can be taken back", `--json` with and without approvals, a factory that does not exist, for which none is made, and a name that is no repo
- [x] 5.5 Describe the three commands in the README and `docs/sandboxes.md`, with what an approval allows, that a program running as the developer can approve too, and the example under "When a repo needs more". Done when the help of each command and the docs agree, and the example runs as written in a test

## 6. Integration check

- [x] 6.1 Run the type check, the unit tests, the end-to-end tests and the sandbox suite on a compiled build. Done when all pass, or when the summary says what did not run and why
  - Ran on 18 December 2026, on a build that holds this change and the later `github-poller`: type check passes; unit tests 1,506 pass; end-to-end tests 56 pass, `e2e/repo-guard.test.ts` among them; sandbox suite 40 pass and 2 skipped by its own conditions.
- [x] 6.2 Try it by hand with a compiled build and a small public repo made for it: a refusal, `wozka approve`, a change on the base branch, the diff, and `wozka revoke`. Done when each step did what the docs say
- [x] 6.3 Check each row under "Requirements and findings covered" in `proposal.md`. Done when every row names its test, or says what is not covered
- [x] 6.4 Add to `docs/testing.md` what to look for in Archon's changes when it is pinned again (the risk about new files in `design.md`). Done when the list there names each file of decision 1 and its test
- [x] 6.5 Record the decisions and results in `docs/factory/`: `requirements.md` sections 6, 10 and 13, `configuration.md` sections 1, 5 and 6 (runs in place do not read the base branch), `red-team-review.md` findings 7 and 11, and `build-plan.md`. Done when no passage there contradicts what was built. These files are not in the public repo, so they are not part of a commit
