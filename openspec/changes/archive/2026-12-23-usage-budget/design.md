# Design

## Context

See `proposal.md` for why and for the decisions, and the specs for what. What this design builds on:

| Part | What it does today |
|---|---|
| `src/sandbox/agent-step.ts`, `claude-talk.ts` | The factory's program in the place of Claude Code. It sees every message between Archon and the sandbox, and records tokens per ticket and model from the last `result` |
| `src/engine/archon-engine.ts` | Holds each run, looks in the state store every 2 seconds whether a cancel was asked, and ends Archon with SIGINT |
| `src/state/admission.ts` | The one transaction in which a run is admitted, with the circuit breaker and `parallel` |
| `src/state/runs.ts` | `waitingRuns` and `mayContinue`: which ended runs are continued, each once and from its first step |
| `src/dispatch/dispatch.ts` | Starts and continues runs after each pass of `wozka watch` |

Read in the source of the pinned Archon (3ff489a9):

| Fact | Where, under `packages/` |
|---|---|
| An error `rate_limit` after a `rate_limit_event` with `rejected` is an exhausted quota that opens at `resetsAt`. Without `rejected` it is a rate limit | `providers/src/claude/failure.ts` |
| Archon then pauses the run until that time, unless `workflows.autoResumeOnQuotaReset` is `false`. The default is `true` | `workflows/src/dag/run-terminal.ts`, `core/src/config/config-merge.ts` |
| The process in the foreground sleeps until then and goes on with the run. First only read; tried in task 3.4, and it is so | `cli/src/commands/workflow-run-owned.ts` |
| A paused run seems to keep its folder, so that a new run there would wait. The factory looks only for Archon's runs that are `running` or `pending`. First only read; tried in task 3.4: a new run there waits, or is refused with `--no-wait`. After SIGINT the waiting process ends, but its run stays `paused` and keeps the folder | `workflows/src/`, and `openRuns` in `archon-engine.ts` |

Tried on 23 December 2026 in a sandbox of the factory's, with the pinned Claude Code 2.1.351, a subscription and no model:

| Trial | Result |
|---|---|
| The control request `get_usage` with the variables of an agent step | An answer without figures: `rate_limits` is `null` |
| The same without `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` | `rate_limits.five_hour` and `rate_limits.seven_day`, each with `utilization` (0 to 100) and `resets_at` (an ISO time). No site had to be opened |
| The same with `DISABLE_TELEMETRY` and `DISABLE_ERROR_REPORTING` | The figures still come |
| Asked again in the same sandbox, with every site closed | The figures came all the same. Claude Code keeps its last answer in `~/.claude.json`, under `cachedUsageUtilization`, and gives it again. How long it does so was not measured |
| With an empty configuration folder of its own (`CLAUDE_CONFIG_DIR`) | No figures: it does not know that somebody is signed in |
| With a configuration folder that holds only `oauthAccount` from `~/.claude.json` and a link to the sandbox's `.credentials.json` | The figures come, and with every site closed none come. The usual configuration then keeps none |
| `src/sandbox/plan-usage.ts` as it is now, in a work and in a triage sandbox | Both figures with resets ahead. About 2 seconds for the first question after the sandbox started, and about 0.8 seconds for the next. No process stays |

Known from the types and documentation of Claude Code only, and not seen, because it takes a used-up plan: a step at a limit ends with a `result` that has `is_error: true`, after an assistant message with `error: "rate_limit"`. A `rate_limit_event` before it says `status: "rejected"`, `rateLimitType` and `resetsAt` in Unix seconds. The same error without `rejected` stands for throttling. `isUsingOverage` says that extra usage is used. `get_usage` is marked as experimental in the types.

## Goals / Non-Goals

**Goals:**

- One place, the admission, decides whether a run may start. The dispatcher only avoids work that would be refused.
- Waiting is the factory's, never Archon's: a waiting run is a row in the state store, and holds no process, sandbox, lock or place.
- When Claude Code changes what it says, the factory works as without a budget, apart from the cap on runs.

**Non-Goals:**

- Predicting what a run will use.
- Resuming inside a workflow.

## Decisions

### 1. The figures come from `get_usage`, asked by a process of its own

`src/sandbox/plan-usage.ts` starts Claude Code once more in the opened sandbox, before the step's own, with the talk arguments, in an empty folder outside the worktree and without `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`. It sends `initialize` and `get_usage` with `skip_behaviors: true`, takes `five_hour` and `seven_day`, and ends the process. After 15 seconds it gives up. The other variables of `claudeEnvironment` stay, so connectors and updates are off, and the sandbox's network rules are the same.

It asks only when no figure was read in the last 5 minutes on this machine. Two steps that ask at once do no harm.

Not chosen:
- **`rate_limit_event` as the source.** Its figures are optional, and come only after a model was used.
- **`get_usage` in the step's own talk.** That process has the variable set, and Archon would share its control requests.
- **Anthropic's address, called by the factory.** It is not documented, and the credential is in sbx, not with the factory.
- **Counting tokens.** A plan's limits are not given in tokens, and the developer's own use would be missing.

### 2. A table with one row per limit, that only rises

```sql
CREATE TABLE plan_limit (
  name TEXT PRIMARY KEY,        -- five_hour, weekly
  used INTEGER NOT NULL,        -- percent, rounded down, at most 100
  resets_at TEXT NOT NULL,
  read_at TEXT NOT NULL
) STRICT;
ALTER TABLE run ADD COLUMN waits_until TEXT;
ALTER TABLE usage ADD COLUMN run_id INTEGER REFERENCES run (id);
```

`src/state/plan.ts` writes it. While `resets_at` is ahead, a new figure replaces `used` only when it is higher, and never `resets_at`; `read_at` always moves. After it, the row counts for nothing and the next figure replaces it. A reset further ahead than the length of the limit (5 hours, 7 days) is cut to that length. A limit without a reset time is not recorded.

Real use only rises until a reset, so this loses nothing, and one sandbox cannot undo what another one found. When a limit is reset early or a larger plan is bought, `wozka resume --usage` empties the table and sets `waits_until` of waiting runs to now.

### 3. The admission refuses while the budget holds

`admitRun` gets the budget beside the limits and answers `why: 'held'` with `hold: { for: 'five_hour' | 'weekly' | 'runs' | 'run', until }`. It checks, after "handled" and "own" and before `parallel`:

1. the run that is continued: its `waits_until` is ahead;
2. a row of `plan_limit` whose reset is ahead and whose `used` is at the share or above;
3. the rows of `run` with `started_at` in the last 24 hours, against `runs`. `until` is when the oldest of them that has to leave is 24 hours old.

With several, the latest `until` is given. Nothing is written. The same function, `holdOf`, without a run, serves the dispatcher, the status and the watcher, so all say the same.

A run whose holder was killed after it met a limit ends as `left-behind` and keeps its `waits_until`, so rule 1 holds for it too.

### 4. Who stops a run, and how

The agent step stops the work, and the engine ends the run:

1. At the start of a step, after reading: at 100% the step stops. At the share it stops only when this is the run's first step, that is when no usage is recorded for the run.
2. During the step, `Talk` stops at a `rate_limit_event` with `isUsingOverage` or `overageInUse`, and at a `result` with `is_error` whose last assistant error was `rate_limit`. Neither message goes on to Archon.
3. The sandbox is stopped and checked, and the tokens are recorded, as for every step.
4. The step writes `waits_until` for its run, and for the five-hour and weekly limit 100% with the reset into `plan_limit`. For another limit it takes `resetsAt`, at most 7 days ahead, and without one 15 minutes.
5. It then says nothing more to Archon and waits for its signal to end.
6. The engine sees `waits_until` in the look it already takes every 2 seconds, and ends Archon as for a cancel, with the new `Ending` `usage-limit`. The run is recorded as `interrupted`, `usage-limit`.

When no signal comes within 60 seconds, as when the holder was killed, the step ends with code 1. If Archon tries it again, the step finds `waits_until` for its run and stops again before it opens the sandbox.

Why not let Archon fail by itself: it would retry a throttled step five times, and pause at a limit. Ending it from outside is the way every cancel already takes, and needs nothing of how Archon sorts errors.

**Second line.** The engine gives each run a file with `workflows: { autoResumeOnQuotaReset: false }` through `--config`. If Claude Code says it in a way that `Talk` does not know, Archon then fails the run at once in place of sleeping, and the ticket is told as for any failure.

A `billing_error`, an overload or a failed sign-in goes on to Archon as today.

### 5. Continuing

`mayContinue` also takes `interrupted` with `usage-limit`. The dispatcher skips a waiting run while its hold lasts, and every step that is a run while the machine is held, before it reads a pull request's CI. Merges, closes and notices go on. `workFailed` is false for the new reason, so neither the ticket nor its triage is told of a failure. This was checked in `workFailed`, `failedWorkRuns` and `triage()`.

### 6. Going on with work that is there

A continued run starts at its first step, and today no prompt says that something may be there already. That is so after Ctrl-C too, but a limit will be the more frequent case. `prepareWork` writes `.wozka/in/continued.json` (`{ "workflow": "story-build" }`) when the run is continued, whatever ended the earlier one. The folder is emptied before every run, so it never stays.

One shared part in the commands of the factory's workflows for work says: when the file is there, an earlier run was cut off; look at `git status`, `git log` and the files, keep what is right and finish the rest. Two commands say more:

- **`story-propose`**: go on with the change folder that is not on the base branch, and make no second one, because the push takes exactly one.
- **`story-apply`** and **`story-review`**: when the change is no longer in its folder but under `openspec/changes/archive/` with its name, it was built and archived. Apply then changes nothing and does not stop for the validation. The review checks the build against the archived change, and does not archive again.

Developers' own workflows can read the file too: `docs/workflows.md` says so.

### 7. What is shown

`factoryStatus` gets `plan`: per limit `used`, `resetsAt`, `readAt` and `budget`, then `runs: { last24Hours, budget }`, and `held` with `for` and `until`. `Waits.for` gets the value `limit`. The MCP server gives the same status; it holds percentages and times only. Times are printed like the others of `wozka status`.

`wozka watch` keeps the last hold it said, by `for` and `until`, and says a line when it changes.

## Risks / Trade-offs

- [`get_usage` is experimental and may change] → Claude Code is pinned. A test in the sandbox suite, without a model, fails when the figures are gone. Without them the factory goes on, and the status says that the use is not known.
- [What Claude Code says at a real limit was not seen] → Three nets: a figure of 100% before the next step, throttling as the reading of any other `rate_limit`, and Archon failing in place of waiting. `docs/usage.md` says that it was not tried.
- [An agent with root can hide its use or claim too much] → A false claim holds runs for at most 5 hours or 7 days, and `wozka resume --usage` ends that. Hidden use ends at the plan's own refusal, and the cap on runs is counted on the host.
- [Runs that are at work go past the share, with `parallel: 5` by quite a lot] → Documented, with the advice to lower the share or `parallel`.
- [Extra usage is noticed only once it began] → Figures at 100% stop the next step before it. What one step uses until Claude Code says so is paid. The sure way is to switch extra usage off in the account, which `docs/usage.md` says first.
- [Reading takes time at the start of a step] → At most every 5 minutes. Task 1.1 measures it.
- [Without the variable, that one process may try to send telemetry] → It has no other site than an agent's step. Task 1.1 tries whether `DISABLE_TELEMETRY` leaves the figures, and sets it if so.
- [A continued run repeats finished work] → The agents are told. A real model did the right thing in one trial, a small `story-build` that was stopped after the archive (task 4.3). With work cut off half done it was not tried.

## Migration Plan

The store gets one more step, after an update has ended, as with every change of its form. Going back to an older release needs the store from before the update, as `docs/state.md` describes. An older `config.yaml` means what it meant, with the budget's defaults.

## Decisions during implementation

Written during the unattended run that started on 2026-12-23. The choices of this change were taken as written when the unattended run started on 2026-12-23.

**D1. The process that asks for the figures has a configuration of its own (deviation).** Decision 1 of the design starts Claude Code in an empty folder, with its usual configuration. A trial in the real sandbox showed that Claude Code keeps its last answer in that configuration and gives it again, also when it can reach no site. An old figure would then count as a new one, and `wozka resume --usage` would not read anew. So the process now gets a new configuration folder each time, which holds only which account is signed in and a link to the sandbox's own sign-in. Not chosen: an empty configuration, because no figures come then; and to delete the kept answer from the usual configuration, because an agent's step uses that file too. Source: the spec ("unless it learned that within the last 5 minutes"). Likelihood: Always, at each second question in a sandbox. To undo: "revert D1", which brings back the usual configuration and the old figures.

**D2. The asking process sends no telemetry and loads no MCP servers.** The design left open whether `DISABLE_TELEMETRY` leaves the figures. The trial showed that it does. So the process has `DISABLE_TELEMETRY` and `DISABLE_ERROR_REPORTING` set, and it is started with `--strict-mcp-config`, which makes Claude Code ignore every MCP server that is configured. You notice nothing. Not chosen: to leave them out, because the process would try sites that are closed. Source: the design, "Risks". Likelihood: Always. To undo: "revert D2", which removes the two variables and the argument.

**D3. A message about a limit is held back until it is clear how the step ends.** Decision 4 names two messages that Archon must not get: the event for extra usage, and the final result. The spec says that Archon gets no message about the limit at all. Two more messages come before that result: the event that says "rejected", and the assistant message with the error. `Talk`, the part that passes messages on, now keeps these back. When the agent goes on with its work after all, Archon gets them then, in their order. Not chosen: to pass them on at once, because Archon could act on them before the run ends; and to drop them, because a step that goes on would lose messages. Source: the spec `agent-step`. Likelihood: Always, at a limit. To undo: "revert D3", which passes these two messages on at once.

**D4. A step that belongs to no run has no budget.** The smoke test of a new version runs an agent step, and no run is recorded for it. Nothing could continue such a step after a reset. So the factory does not ask for the figures there, does not stop it, and passes a limit on as before. Its tokens are still recorded for the ticket. Not chosen: to stop it at a limit, because no engine ends it, so the step would wait a minute and then fail, and the update with it. Source: task 2.3. Likelihood: Always, at an update. To undo: "revert D4", which lets these steps ask and stop too.

**D5. A mistake in `config.yaml` does not end a run that is at work.** Each first step of a run reads the budget again. When the file has a mistake at that moment, the step uses the defaults (80, 80 and 100) and says so. The author for the commit of D10 is read before the run is admitted, for the same reason. A new run is still refused for such a file, as before. Not chosen: to fail the step, because the run would then count as failed for a typing mistake. Source: the convention that a run at work keeps going. Likelihood: Rare (the file is changed, with a mistake, between the start of a run and its first step). To undo: "revert D5", which makes the step fail.

**D6. A limit whose reset nobody named holds one run for 15 minutes.** At a five-hour or weekly limit, the reset can come from the message or from a figure that is known already. The known one wins, because until a reset nothing may replace it. When neither is there, the table cannot hold the limit, and only this run waits, for 15 minutes. Then it asks again. Not chosen: to hold all runs for the full length of the limit, because that is a guess of up to 7 days. Source: the spec ("a limit without a reset time is not recorded") and its rule for throttling. Likelihood: Rare (Claude Code names the limit and not the time). To undo: "revert D6", which needs another rule for this case.

**D7. A limit counts for all runs, also when the check of the sandbox then fails.** After a step the factory checks that no agent changed the worktree's `.git` file. When that check fails, the run fails, as before, and does not wait. The five-hour or weekly limit is recorded all the same, so other runs wait. Not chosen: to forget the limit, because the next run would meet it again. Source: the design, decision 4. Likelihood: Rare (an agent changes the file with root, in the step that meets the limit). To undo: "revert D7", which records the limit only after a good check.

**D8. New test files in place of longer ones.** The tasks name `test/agent-step.test.ts`, `test/engine.test.ts` and `test/dispatch-events.test.ts` for the new tests. The second takes 220 of the 240 seconds that a test file may take, and the third takes 185. So the tests are in `test/usage-steps.test.ts`, `test/engine-limit.test.ts` and `test/dispatch-usage.test.ts`, with the set-up of the first in `test/plan-at.ts`. Not chosen: to add them to the named files, because the limit of four minutes would break. Source: `docs/testing.md`. Likelihood: Always. To undo: "revert D8", which moves the tests.

**D9. `budget` is set one part at a time, and has no upper limit for runs.** `wozka config` sets and removes `budget.five_hour`, `budget.weekly` and `budget.runs`, and not `budget` as a whole. The shares go from 1 to 100, and `runs` is any whole number from 1. An empty value is refused. Not chosen: to set the whole map in one command, because a part that is left out would silently go back to its default; and an upper limit for `runs`, because the spec names none. Source: the way `limits` works. Likelihood: Always. To undo: "revert D9", which lets `budget` be set as a whole.

**D10. What a cut-off fix run left is committed before the run goes on (deviation).** The workflows `review-fix` and `pr-fix` begin with the step `update`, which merges the base branch and refuses while there are changes without a commit. Decision 6 did not see this. When the first agent of such a run was cut off after it changed files, the continued run failed at `update`, before an agent could go on. This happened after Ctrl-C too. Now `wozka watch` first commits what is there, with the message "Keep what a run changed before it was cut off" and with all checks of a normal commit. You will see that commit on the pull request. `test/dispatch-cut-off.test.ts` shows both workflows, with the refusal as the control. Not chosen: a commit step before `update` in both workflows, because the specs `review-loop` and `default-workflows` fix the order of the steps; to let `update` accept such changes, because that makes a check weaker; and to throw the changes away, because the spec says that the agent goes on from them. Source: the specs "A run that met a limit goes on by itself" and "A continued run goes on with what is there". Likelihood: Common, for a limit during a review fix. To undo: "revert D10", after which such a run fails at `update` again.

**D11. Only a run that was cut off counts as continued.** Decision 6 says that `continued.json` is written "when the run is continued". In the code, the first run after a triage also continues a run, namely the triage. That one would be told of earlier work that does not exist. So the file is written only when the run before was a run for work. Not chosen: to write it always, because the scenario "A first run" forbids it. Source: the spec `default-workflows`. Likelihood: Always, at each first run after a triage. To undo: "revert D11", which tells these runs too.

**D12. The agents of a continued run get the earlier commits as a file, and always write a commit message.** Decision 6 tells the agent to look at `git log`. The git in the sandbox holds the branch as one commit, so `git log` shows nothing of the earlier run. A continued run therefore gets `.wozka/in/change.diff`, the change of the branch against its base, from its start. Its agents also write `.wozka/out/commit.md` when they change nothing, because the step `commit` fails when there are changes from before and no message. With nothing to commit, that step does nothing, as before. Not chosen: to give the sandbox the real history, because it is a larger change to the isolation. Source: the way the sandbox's git works. Likelihood: Always, for a continued run. To undo: "revert D12", which removes the file and the sentence.

**D13. The build of a story looks itself whether its change was archived.** The commands `story-apply` and `story-review` say what to do when the change is already in the archive. They say it without a look at `continued.json`, because a build that a comment starts again after a failure can find the same. When the change is in both places, because an archive did not finish, `story-apply` removes the new copy in the archive and what the archive changed in `openspec/specs/`, and goes on. No test and no model tried that last case. Not chosen: to tie the text to the file, because the second kind of run would then stop. Source: design, decision 6. Likelihood: Rare (a build is cut off between the archive and its commit). To undo: "revert D13", which ties the text to the file.

**D14. While runs are held, a person's commits on a spec branch are still taken.** The design says that merges, closes and notices go on. It does not name this step. It is no run, so it goes on. An approval that came before the commits is then answered at once, and not after a reset that can be days away. Not chosen: to let it wait, because the person would learn too late that they have to approve again. No test covers this step during a hold. Source: design, decision 5. Likelihood: Rare (somebody pushes to a spec branch during a hold). To undo: "revert D14", which lets the step wait.

**D15. A triggered pull request waits as a whole while runs are held.** The design says that its CI is not read. The factory reads the pull request, its CI and its notices in one go. So notices about a triggered pull request wait too, for example that a developer's spec did not pass its check. `docs/poller.md` says so. Not chosen: to take the read apart, because it is a larger change and saves only the wait for a notice. Source: the spec `ticket-dispatch`. Likelihood: Common, for a pull request that gets the label during a hold. To undo: "revert D15", which needs that larger change.

**D16. What the status shows when several things hold a ticket.** A paused ticket shows the pause first, because only you can end it, and then the limit. When several limits hold, the one that lasts longest is shown, as in the admission. The JSON of `wozka status` has one field more than the design names, `everRead`: it tells "never read" from "has reset since". For a few events the status can say that a ticket is held although it needs no run, such as an old approval on a spec. Not chosen: to list all of them on each ticket, because the line gets long. Source: design, decision 7. Likelihood: Common for several limits, Rare for the others. To undo: "revert D16", which removes the field and shows only the limit.

**D17. A run at a share "waits for" the limit, and each new end time of the cap is said.** The end line of a run says "it waits for the five-hour limit", and not "it met" it, because a run also stops at your share, before the limit itself. At the cap on runs, the end of the hold moves each time a run becomes 24 hours old. `wozka watch` then says "Runs start again." and a new line that no run starts, for each. Not chosen: to say the cap once a day, because the time in that line would then be wrong. Source: the spec `event-watch`. Likelihood: Common for the first, Rare for the second (100 runs in 24 hours). To undo: "revert D17", which changes the lines.

**D18. `wozka resume --usage` counts only runs that something will continue.** The command says how many runs no longer wait. The first version also counted the run of a ticket that has ended, which nothing continues. Now it counts only tickets that are still open. Not chosen: to leave it, because the message would claim too much. Source: the project's rule "Never claim more than is true". Likelihood: Rare (a ticket was closed while its run waited, and the command is used before the reset). To undo: "revert D18", which counts these runs too.

**D19. A run that stopped at your share follows the budget as it is now.** Decision 3 holds a run that is continued until its own `waits_until`, the time that the run recorded when it stopped. A code review found that a run stopped at 80% then waited for the reset, also when you raised the share to 95. The spec says that runs start at the next pass. Now a wait that is a limit of the whole plan is decided by that limit's row and the budget of the moment, and not by the run. A limit that is used up still holds the run. Not chosen: to store no time for such a run, because the spec wants the record to say until when it waits. Source: the spec `usage-budget`, "The share is raised". Likelihood: Common (you raise the share because runs wait). To undo: "revert D19", after which such a run waits for the reset.

**D20. A subagent's messages do not decide whether the step ended at a limit.** Claude Code can run helper agents beside the main agent, and their messages come in the same stream. A code review found that such a message could hide the limit of the main agent, so that the run counted as failed. Now only messages of the main agent count for this. A message in which a helper agent reports a limit is still held back from Archon until the main agent goes on or fails. Not chosen: to treat all messages alike, because of this fault. Source: the spec `agent-step`; the field `parent_tool_use_id` in the types of Claude Code. It was not seen at a real limit. Likelihood: Rare (a helper agent still writes when the main agent meets the limit). To undo: "revert D20", which counts all messages.
