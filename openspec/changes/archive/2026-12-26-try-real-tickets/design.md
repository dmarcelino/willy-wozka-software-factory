# Design

## Context

- The suites that use real parts exist one by one: `sandbox/` (sbx, a model on request), `github/` (GitHub), `e2e/` (the real Archon, with scripts as agents). `docs/stories.md` tells of one build of a small story with a real model, started by hand.
- `sandbox/release.test.ts` installs the files of a release into a folder of its own with `WOZKA_HOME` and `WOZKA_RELEASE_URL`, and keeps the real `HOME`, where sbx has its service and sign-in.
- `github/place.ts` finds the token of the repo for tests, acts as the developer, and has helpers to clean up.
- On macOS the credentials are in the keychain and not in the factory's folder.
- `wozka status <ticket> --json` gives the runs of a ticket with their tokens. The shares of the plan are read from Claude before and after runs.
- `DEFAULT_BUDGET` is 80, 80 and 100. A run may take four hours (`TIME_LIMIT_MS`).

## Goals / Non-Goals

**Goals:**
- Figures good enough to replace a guess, and a list of what broke.
- A check that one person can start with one command before a release.

**Non-Goals:**
- Statistics. Ten tickets show the size of the numbers and no more.
- A judgement of how good the code of the agents is, beyond whether the maintainer merged it.

## Decisions

### 1. The ten tickets

| Number | Kind | What it has to show |
|---|---|---|
| 1 to 4 | Trivial: a typo, a setting, a dependency, a text in two files | The shortest way, and the spread of its cost |
| 5 to 8 | Bugfix, with a test that fails first | Agents that run tests in the sandbox |
| 9 | Bugfix, where the maintainer asks for a change in the review | The fix run, the replies, the second push |
| 10 | Story, with an approval of the spec | `story` and `story-build`, two pull requests |

One of the ten gets a text so short that triage has to ask. No label chooses the workflow, so triage chooses in all ten.

The repo for tests needs a small program with tests and with faults to repair. The maintainer owns it. The faults are put there on purpose, one commit each. Its name stays out of this repo.

### 2. What is written down

One row per run in `design.md`, under "What the trial showed": the kind of ticket, the workflow, the result, minutes, tokens, the points of the five-hour and the weekly limit it used, and what a person had to do. Raw output stays in `.scratch/`. Names, addresses, issue texts and anything of the maintainer's machine stay out.

The shares are whole points, and a small run may show as 0. So they are also read before the first and after the last run of a day on which the plan was used for nothing else, and divided by the runs.

### 3. From the figures to the defaults

- `five_hour`: 100, less the points of the largest run, less 10 for the developer, rounded down to a multiple of 5, at most 80 and at least 50.
- `weekly`: the same with the weekly points.
- `runs`: as many runs as use one seventh of the weekly share at the average of the trial, rounded down to a multiple of 10, at most 100 and at least 20.
- The time limit of a run stays at four hours unless a run of the trial took more than two. Then it is written down for the maintainer, because it is not part of this decision.

Several runs at the same time can go past the share together. The docs say so, as they do today. If the shares could not be read, the shares stay at 80 and the docs say that they were not measured.

Rejected: choosing the numbers by eye after the trial. The apply run could then not go on without the maintainer.

### 4. The automated run

`real/ticket.test.ts`, started with `bun run test:real`:

```bash
WOZKA_TEST_GITHUB=github.com/acme/factory-tests WOZKA_TEST_MODEL=1 WOZKA_SANDBOX_RELEASE="$HOME/Downloads/draft" bun run test:real
```

The three variables exist already and mean the same as in the other suites. The command fails without one of them.

1. Look at everything it needs, and name all that is missing at once: the variables, the files of the release, sbx and its sign-ins, the token, and that the developer's own configuration does not name the repo.
2. Install the release into a folder of its own, and write a configuration with the one repo, a trigger label made for this run, and a budget of 10 runs.
3. Start `wozka watch` from the installed program, wait until it says that it watches, then make the issue, label it and assign it to the holder of the token.
4. Ask `wozka status --json` every 15 seconds, for at most 60 minutes, until the ticket is in `review`. It fails at once when a run failed or triage asks a question.
5. Compare the files of the pull request with what the issue asked for: the line is there, and no other file changed.
6. Close the issue, wait until the ticket ended, and look that the pull request, the branch, the worktree and the sandbox are gone.
7. Stop the watcher and clean up what is left, always.

A label of its own keeps a factory of somebody else on the same repo from taking the ticket.

The issue asks for one new file with one line, which holds a random word. It names the file, so there is nothing to ask.

Rejected:
- **A part of the sandbox suite.** That one is run often and without a model.
- **Checking only that a pull request is open.** An empty or wrong change would pass.
- **Trying again by itself after a failure.** It would hide that something fails one time in three.

### 5. The marks

The sentence is the same in the README and on the page of each part: "**Experimental:** not tried yet with …". A list in a test holds the three parts and their pages, and compares both places. Removing a mark means removing the entry from the list, in the same commit as the dated line.

The status in the README becomes what is true on that day: the factory works on tickets in its tests, no release was published, and how many real tickets it has worked on. After the trial the number is changed.

## Risks / Trade-offs

- **A model does not do the same twice**, so the automated run can fail without a fault → The ticket is as small as it can be, the message names the last run and its log, and the instructions say what to do.
- **The trial uses up the plan** → It starts with the four trivial tickets. After them their cost is told to the maintainer, before the rest is started. The budget holds runs as for any user.
- **The trial shows a fault that stops it** → It is fixed first when the specs ask for the right behaviour, and the ticket is repeated. The table keeps the failed run.
- **The first figures come from one plan, one repo and one machine** → The docs say which kind of plan.
- **Text of the repo for tests in this public repo** → Only the table goes in, and task 2.5 looks through it.

## Decisions during implementation

What was undecided in the proposal is taken as written when the unattended run started on 2026-12-26.

**D1. The run reads the repo once before it makes the issue.** The design says to start `wozka watch` and wait until it says that it watches. `wozka watch` prints no such line, and its first pass only sets from where it reads. A label that is added before the end of that pass starts nothing, so a good ticket would wait for 60 minutes and fail. The run therefore calls `wozka watch --once` first, which does that first pass and ends. Then it starts `wozka watch` and waits until `wozka status --json` says `watching: true`. Rejected: a new line in `wozka watch`, because it changes what every user sees for the sake of one test; a wait for a fixed time, because it fails on a slow machine. This is a deviation from step 3 of the design. The problem would happen **Always** when the label comes early. To undo: "revert D1", which makes the run start `wozka watch` alone.

**D2. The issue is closed only after the last run has ended.** The design waits until the ticket is in `review`. The workflow moves the ticket to `review` in its last step, so its run still goes on for a moment. When the issue is closed in that moment, the factory cancels the run, and the test would report a good ticket with a cancelled run. This was seen with the stand-ins. The run now waits until the ticket is in `review` and each of its runs has succeeded. Rejected: a fixed wait, because nobody knows how long is enough. This is a deviation from step 4 of the design. The problem is **Common**. To undo: "revert D2", which closes the issue at the first `review`.

**D3. The trigger label is removed from the repo afterwards.** The design makes a label for each run and does not say what happens with it. GitHub keeps a label in the list of the repo after the issue is closed, so each run would leave one more. The run deletes it, because the spec says that what the run made is gone afterwards, except for the closed issue and pull request. Rejected: one fixed label for all runs, because then the factory of another person on the same repo could take the ticket. The problem would happen **Always**. To undo: "revert D3", which leaves the label in the repo.

**D4. A ticket that waits for something nobody will give fails at once.** The design names a failed run and a question of triage. Other states also never end by themselves: a paused ticket, a ticket that ended early, and a story that waits for an approval. The run fails on these too, and says what the ticket waits for. A state that can be true for a moment has to be seen twice. A limit of the Claude plan is different: the factory continues that run after the reset, so the test waits when the reset comes within its time limit, and fails when it does not. Rejected: waiting for the 60 minutes in each case, because that gives no better answer and costs an hour. The specs ask that the test fails without a pull request, so this only makes it earlier. The problem is **Rare**: it needs a limit, or a triage that chooses `story` for one line. To undo: "revert D4", which waits for the time limit in these cases.

**D5. The run also refuses a repo whose CI gives secrets to code that nobody read.** The design's list of what is needed does not name this. The change `gate-ci-secrets` makes the factory start no run in such a repo, so the test would make an issue and then wait in vain. The run now makes the same check as the factory before it makes anything, and names the problem with the others. Rejected: finding it only in the time limit. The problem is **Common** for a repo that already has CI. To undo: "revert D5", which leaves out that check.

**D6. The logs stay in a folder after a failure.** The spec wants the error to name where the log of the last run is. The factory removes Archon's logs with the ticket, and the run removes its factory folder. So it first copies the logs of `wozka watch` and of Archon into a temporary folder and names that folder. The person who runs it removes the folder. Rejected: leaving the whole factory folder, because the spec wants it gone; printing the logs, because they can hold text of the model and names of the machine. This happens after each failure, which is **Rare** to **Common**: nobody has measured it. To undo: "revert D6", which names no log.

**D7. The docs give no figure for any workflow.** The trial needs the maintainer, so there are no figures yet. Task 3.3 says what to do then. `docs/usage.md` and `docs/configuration.md` now say that on 26 December 2026 the defaults were still a guess, with the numbers of the code, and that no workflow was measured. A test compares the numbers with the code. Rejected: an estimate from the tokens of the tests, because scripts take the place of the model there. The numbers themselves did not change. To undo: "revert D7", which brings back the old sentence.

**D8. The run repeats a call to GitHub that failed for a moment.** The design says that nothing is tried again after a failure, because that hides a fault. That is about the ticket: a second ticket could pass where the first failed. One lost answer of GitHub is no fault of the factory, and it would throw away a ticket that already used the plan. The run now repeats a call up to three times when GitHub gave no answer or had an error of its own. When GitHub asks to wait, it waits for up to 5 minutes, and fails when GitHub asks for more. It never repeats the call that makes the issue. When the answer to that one is lost, it looks for the issue by its title, and names it when it cannot be found. Rejected: failing at once, because an independent review showed that one short error makes a good ticket fail; repeating the ticket, because the design rejects it. This is a deviation from decision 4 of the design. The problem is **Rare**: it needs a short fault of GitHub. To undo: "revert D8", which fails at the first error.

**D9. The installation has as much time as the factory gives its own checks.** The design gives no limit. The sandbox suite uses 9 minutes, and the factory allows its checks 60 minutes, because sbx can download an image first. With 9 minutes, the test would end the installer, while its check goes on in a sandbox that nobody names. The limit is now 65 minutes. When an installation fails and a new sandbox of a check is there, the error names it. The run does not remove that sandbox, because another check of the developer has the same kind of name. Rejected: 9 minutes, as above. The problem is **Rare**: it needs a first download on a slow network. To undo: "revert D9", which sets the limit to 9 minutes.

**D10. The token can be in a file of the run's own folder.** The run needs the token of the repo, and the new factory finds it in the same keychain or keyring as the developer's own. On Linux without a keyring, the token is in a file of the developer's factory, where the new one does not look. The run then writes it to a private file in its own folder, and removes it with that folder. When the test is killed, that file stays, and `docs/testing.md` says to delete the folder. It never writes to the keyring. Rejected: storing it as `wozka credential set` does, because that can put it in the developer's keyring and leave it there. The problem is **Rare**: only on Linux, when the token is in a file. To undo: "revert D10", after which the run fails there with a message about a missing token.

**D11. The run ends the programs that a killed watcher leaves.** Archon runs in a process group of its own, so it goes on when `wozka watch` crashes. The design only says to stop the watcher and clean up what is left. The run now looks for programs that were started from its own factory folder, asks them to end, and ends them at once after 30 seconds. The error names each one that is still there. The name of that folder is new for each run, so no program of the developer's own factory is ended. Rejected: only naming them, because Archon could go on to use the plan until the person reads the error. The problem is **Rare**: it needs a crash of `wozka watch`, or one that does not end in 3 minutes. To undo: "revert D11", which leaves such a program running without a word.

## What the maintainer gave

Task 2.1, answered on 2026-12-26: the use of their Claude plan for the ten tickets and for two runs of `test:real`; a private repo made for tests, without secrets in its CI, with a token for it; sbx signed in; their reviews, merges and the approval of the spec. The issues are opened under their account, and the prepared answer to the question of triage is posted for them. For the test of `gate-ci-secrets`, that repo had a workflow and a made-up secret for some minutes before the trial. Both were removed before the first ticket.

## The automated run

Task 4.4, on 2026-12-26, with the release of task 2.2, twice in a row. Triage chose `trivial` in both.

| Run | Result | Time, installation included | Triage | `trivial` | Tokens: output, written to the cache, read from it |
|---|---|---|---|---|---|
| 1 | passed | 262 seconds | 0.5 minutes | 1.1 minutes | 1,433, 30,460, 292,697 |
| 2 | passed | 261 seconds | 0.5 minutes | 1.0 minutes | 1,324, 30,276, 292,471 |

Afterwards only the closed issues and pull requests were left: no branch, label, sandbox, folder or program of the runs.

## What the trial showed

Ten tickets on 2026-12-26, with the release of task 2.2 on a Mac. 24 runs, and none failed. The runs used the model `claude-sonnet-5-5`. Triage chose the workflow of each ticket, and it was the kind that decision 1 expects. All ten pull requests with code were merged by the maintainer. The spec pull request of ticket 10 was closed by the factory, as it should be. Afterwards no branch, worktree or sandbox of a ticket was left.

| Ticket | Kind | Workflow | Result | Minutes | Output tokens | Written to the cache | Read from the cache | What a person did |
|---|---|---|---|---|---|---|---|---|
| 1 | Trivial: a typo | `triage` | succeeded | 0.5 | 384 | 31,128 | 61,449 |  |
| 1 |  | `trivial` | succeeded | 1.1 | 1,096 | 16,815 | 244,649 | merged |
| 2 | Trivial: a setting | `triage` | succeeded | 0.5 | 648 | 14,264 | 141,952 |  |
| 2 |  | `trivial` | succeeded | 1.1 | 1,155 | 17,311 | 212,022 | merged |
| 3 | Trivial: a dependency | `triage` | succeeded | 0.5 | 440 | 13,653 | 110,231 |  |
| 3 |  | `trivial` | succeeded | 1.3 | 1,675 | 17,512 | 244,549 | merged |
| 4 | Trivial: a text in two files | `triage` | succeeded | 0.6 | 420 | 13,662 | 110,229 |  |
| 4 |  | `trivial` | succeeded | 1.1 | 1,048 | 17,060 | 211,144 | merged |
| 5 | Bugfix | `triage` | succeeded | 0.5 | 594 | 14,199 | 110,336 |  |
| 5 |  | `bugfix` | succeeded | 1.2 | 2,133 | 19,355 | 250,870 | merged |
| 6 | Bugfix | `triage` | succeeded | 0.6 | 571 | 13,965 | 141,590 |  |
| 6 |  | `bugfix` | succeeded | 1.2 | 1,555 | 18,191 | 214,681 | merged |
| 7 | Bugfix | `triage` | succeeded | 0.6 | 691 | 14,429 | 173,968 |  |
| 7 |  | `bugfix` | succeeded | 1.2 | 1,571 | 18,777 | 216,479 | merged |
| 8 | Bugfix, with a text too short to start | `triage` | succeeded | 0.6 | 758 | 14,266 | 141,881 |  |
| 8 |  | `triage` | succeeded | 0.5 | 445 | 1,326 | 92,487 |  |
| 8 |  | `bugfix` | succeeded | 1.2 | 2,029 | 18,987 | 216,722 | answered a question, merged |
| 9 | Bugfix, with a change asked for in the review | `triage` | succeeded | 0.5 | 530 | 13,987 | 110,430 |  |
| 9 |  | `bugfix` | succeeded | 1.2 | 1,629 | 18,007 | 248,795 |  |
| 9 |  | `review-fix` | succeeded | 0.7 | 1,186 | 17,373 | 120,960 | commented on a line, merged |
| 10 | Story | `triage` | succeeded | 0.6 | 634 | 14,627 | 111,234 |  |
| 10 |  | `story` | succeeded | 1.4 | 4,703 | 26,071 | 185,855 |  |
| 10 |  | `spec-fix` | succeeded | 0.7 | 2,330 | 19,361 | 120,725 |  |
| 10 |  | `story-build` | succeeded | 1.9 | 7,845 | 41,238 | 604,348 | answered the open questions of the spec, approved it, merged |

What the runs used of the plan's limits was read too, and is not here: decision D12.

- **Each bugfix has a test that fails without the fix.** This was checked by hand for all five, on the code before the fix.
- **Two changes that were right alone were wrong together.** The new test of ticket 9 expected the price that ticket 2 changed. No conflict in git showed it. The fix run merged the base branch and repaired it after the maintainer's comment.
- **The review of the story found a mistake that came from the merge.** Ticket 6 changed how a helper rounds, and the voucher would then have rounded the wrong way. The agent adapted the code and says so in the pull request.

## The defaults

Task 3.1, by the rule of decision 3.

- `five_hour`: 100, less the largest run, less 10, is above 80 for every run measured, so it is the cap: **80**.
- `weekly`: the same: **80**.
- `runs`: one seventh of the weekly share is enough for more than 100 runs at the average of the trial, also when the whole points of the limits are rounded in the least favourable way. So it is the cap: **100**.
- The time limit of a run stays. The longest run took 1.9 minutes.

The numbers are those of before, so `machine-configuration` does not change. The use was read before agent steps only, so none was read after `story-build`. Of each kind of token it used 2 to 8 times as many as the other runs that change code. The result is the same when it used 8 times as much of the limits as the average run.

The program of the trial has about 200 lines, tests included. A real repo is larger, and its runs use more.

## Left for other changes

- A `bugfix` run is told to see its new test fail before it repairs the code. In ticket 7 the agent did not, and said so. Nothing in the factory checks it.
- A repo whose only sign of Python is `requirements-dev.txt` does not get the registries of Python, as `docs/sandboxes.md` says. So the agent of ticket 3 could not install the version it was asked for, and said so.
- GitHub can list the jobs of a workflow run some seconds after it says that the run ended (seen in the test of `gate-ci-secrets`). `src/github/ci.ts` reads jobs in the place of check runs when the token has no right for those. In that moment a failed run has no job, and `ciStateOf` calls the CI green. Found by reading the code, and not seen in a ticket.

## Decision after the trial

**D12. The docs name tokens and time, and not the plan or the share of its limits.** The maintainer decided on 2026-12-26 that their kind of plan is no public matter. The share of a limit together with the tokens would show it, so both stay out of this repo, and are in the maintainer's own notes. This changes the spec of this change, "The defaults come from measured runs", decision 2, which has the points in the table, and the risk "The docs say which kind of plan". Rejected: the shares without the plan, for the reason above. To undo: "revert D12", which needs the maintainer.
