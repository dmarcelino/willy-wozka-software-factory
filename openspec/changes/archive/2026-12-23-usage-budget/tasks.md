# Tasks

Decisions are those in `proposal.md` and `design.md`. Every escape test has a control that shows the danger without the protection. When a trial shows that the design is wrong, fix it within the specs and record the deviation in `design.md`; ask only when a spec must change. No percentage, plan or other detail of a real account goes into the repo.

## 1. Reading the plan's use

- [x] 1.1 Write `src/sandbox/plan-usage.ts` (decision 1). Try in the real sandbox how long it takes, whether `DISABLE_TELEMETRY` leaves the figures, and that it works in a triage sandbox. Done when `sandbox/agent-step.test.ts` reads two figures with their resets "without a model" and prints none of them, and `design.md` holds the results. The test accepts an answer without figures only when sbx is signed in with an API key.
- [x] 1.2 Teach `test/stand-in-claude.py` `get_usage` with figures that a test sets, no answer, another form, and a hook at the start of a session. Done when `test/plan-usage.test.ts` covers "The factory asks how much is used" but for the end of a run, "Without figures the factory goes on", and "Asking for the figures gives the sandbox nothing new" with its escape and control.

## 2. The state and the configuration

- [x] 2.1 Add the table and the two columns to `src/state/store.ts`, and write `src/state/plan.ts` (decision 2). Done when `test/state-store.test.ts` covers the delta of `state-store`, including a store with usage from before, and `test/usage-budget.test.ts` covers "Figures from a sandbox are bounded" with its three escapes and controls. `docs/state.md` describes them.
- [x] 2.2 Add `budget` to `src/config/machine.ts`, `keys.ts` and `src/control/settings.ts`, and to `readRunSettings`. Done when `test/machine-config.test.ts` covers the delta of `machine-configuration`, `test/config-change.test.ts` sets and removes a share, and `test/mcp-tools.test.ts` covers the escape "a session raises the budget" with its control. `docs/configuration.md` describes the key, and the tests that read the docs pass.
- [x] 2.3 Record the run with each measurement of tokens, from the ticket's active run. Done when `test/agent-step.test.ts` covers "Two runs of a ticket", and a measurement without a run, as in the smoke test, is still taken.

## 3. Holding and stopping

- [x] 3.1 Add the reason `usage-limit`, `waits_until`, `holdOf` and the refusal `held` (decision 3). Done when `test/usage-budget.test.ts` covers "A share of the plan is left to the developer" and "A cap on runs per machine" with its escape and control, and the tests of the admission cover the delta of `run-admission`, with two processes for the last run under the cap.
- [x] 3.2 Stop a step at a limit, in `Talk` and `runAgentStep` (decision 4, points 1 to 5). Done when `test/agent-step.test.ts` covers "A step that met a limit is not reported to Archon", the first and a later step over the share, 100% between two steps, extra usage, a limit for one model, throttling, a step that is tried again, and that a failed sign-in still reaches Archon.
- [x] 3.3 End the run in the engine, and give Archon the file that switches its own waiting off (decision 4, point 6 and the second line). Done when `test/engine.test.ts` covers the delta of `engine-runs`, and that a cancel that came first keeps its outcome. Update `docs/engine.md` and `docs/sandboxes.md`.
- [x] 3.4 Write `e2e/usage-limit.test.ts` on the real Archon with the stand-in for Claude Code: a limit in the second agent step of a `bugfix` ends the run within a minute, no run of Archon's is left `paused`, `running` or `pending`, and the continued run starts in the same worktree. A second test lets the message through to Archon and shows that the run fails and does not sleep; its control, without the file of 3.3, shows Archon waiting. Done when it passes on the maintainer's Mac.

## 4. Going on

- [x] 4.1 Let the dispatcher hold and continue (decision 5). Done when `test/dispatch-events.test.ts` covers the delta of `ticket-dispatch` and "A run that met a limit goes on by itself", with a triage, a close meanwhile, a start after the reset, no comment on the ticket and no read of CI while held. Update `docs/poller.md`.
- [x] 4.2 Write `.wozka/in/continued.json` and extend the commands (decision 6). Done when `test/default-workflows.test.ts` covers the delta of `default-workflows`, `test/ticket-work.test.ts` shows that the file is there only for a continued run, and `e2e/story.test.ts` continues a `story-build` that was cut off after the archive up to its pull request, with a script in the place of the model. Update `docs/workflows.md` and `docs/stories.md`.
- [x] 4.3 Ask the maintainer once whether a trial with a real model on their plan is allowed: a `story-build` continued after the archive, on the smallest model. Without a yes, go on: the summary and `docs/usage.md` say that it was not tried.
  Result (23 December 2026): allowed, and run once with the real sbx, the real Archon and a stand-in for GitHub, on made-up files. The part up to the cut-off was scripted. The continued run built nothing again, did not archive again, and opened the pull request. It ran on the model that Claude Code uses when none is named, **not on the smallest**: the trial set `model` for the whole workflow, and Archon does not pass that on to a step with its own `provider` when the workflow has none.

## 5. Showing it

- [x] 5.1 Extend `src/control/status.ts` and `src/cli/status.ts` (decision 7). Done when `test/status-cli.test.ts` covers the delta of `factory-status`, also with `--json`, and `test/mcp-tools.test.ts` shows that the server's answer holds the same and nothing else of the account.
- [x] 5.2 Add the lines of `wozka watch`. Done when `test/watch.test.ts` covers the delta of `event-watch`.
- [x] 5.3 Add `--usage` to `wozka resume`, with the ticket optional. Done when tests cover "The developer can make the factory look again", also that neither or both of ticket and `--usage` end with code 2, and that the MCP server has no tool for it.
- [x] 5.4 Write `docs/usage.md`: what the budget does, the defaults and that they are a guess, how far running work can go past the share, extra usage and how to switch it off in the account, an API key, what the figures are worth, `wozka resume --usage`, and what was not tried. Link it from the README. Done when each claim names its test or says that it was not tried.

## 6. Integration

- [x] 6.1 Run `bun run typecheck`, `bun run test`, `bun run test:timings`, `bun run test:e2e`, `bun run test:sandbox` and `openspec validate usage-budget --strict`. Done when all pass, or the summary names each test that fails without this change too, and no test file takes longer than four minutes. When sbx is not ready, the summary says that the sandbox suite did not run.
- [x] 6.2 Update piece 25 and the experiment "Usage per ticket on the subscription" in the build plan, section 7 of `docs/factory/requirements.md`, section 3 of `docs/factory/configuration.md`, finding 17 of `docs/factory/red-team-review.md`, and `docs/testing.md`. Done when each names the change and claims no more than the tests show.

## Workflow follow-up

- Archive the change with `openspec archive usage-budget` once the maintainer has reviewed it.
