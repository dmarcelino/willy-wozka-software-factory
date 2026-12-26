# The usage budget

The factory works on your own Claude plan. The budget keeps a part of that plan for your own work. When a limit of the plan is reached, the factory waits, and goes on by itself after the reset. Steps of Codex use your OpenAI account and are outside this budget: [below](#steps-of-codex).

**First, if your account allows paid extra usage: switch it off in the settings of your Claude account.** The factory stops a step when Claude Code says that it began to use extra usage. What the step used until then is paid. Only the switch in the account prevents that. The factory cannot see or change that switch.

## What it does

| | Default | What happens |
|---|---|---|
| `budget.five_hour`, `budget.weekly` | `80` | When that much of the limit is used, in percent, no new run starts for any ticket until the limit resets |
| `budget.runs` | `100` | When that many runs were started on this machine within 24 hours, none starts until the oldest of them is more than 24 hours old |

You change them with `wozka config`: [configuration.md](configuration.md#the-budget). Tests: `test/usage-budget.test.ts`, "a share of the plan is left to the developer" and "a cap on runs per machine".

**The defaults come from ten real tickets, measured on 26 December 2026: 80%, 80% and 100 runs.** Their 24 runs, on a repo of about 200 lines of Python, tests included:

| Workflow | Runs | Minutes | Output tokens | Tokens written to the cache | Tokens read from the cache |
|---|---|---|---|---|---|
| `triage` | 11 | 0.5 to 0.6 | 400 to 800 | 1,000 to 31,000 | 61,000 to 174,000 |
| `trivial` | 4 | 1.1 to 1.3 | 1,000 to 1,700 | 17,000 to 18,000 | 211,000 to 245,000 |
| `bugfix` | 5 | 1.2 | 1,600 to 2,100 | 18,000 to 19,000 | 215,000 to 251,000 |
| `review-fix` | 1 | 0.7 | 1,200 | 17,000 | 121,000 |
| `story` | 1 | 1.4 | 4,700 | 26,000 | 186,000 |
| `spec-fix` | 1 | 0.7 | 2,300 | 19,000 | 121,000 |
| `story-build` | 1 | 1.9 | 7,800 | 41,000 | 604,000 |

How the defaults follow from them:

- **The shares** leave room for the largest of these runs and 10% for you, and are never above 80%. Every run whose use was read was small enough for that cap. After `story-build`, the largest, it was not read.
- **The number of runs** is what one seventh of the weekly share allows at the average of these runs, and is never above 100. It would have been more.

This page does not name the plan that was measured, nor the share of its limits that the runs used: that is a private matter of the account. **Your figures will differ.** A larger repo uses more in each run, and a smaller plan holds fewer of them. Look at `wozka status` for some days, and then choose your own. No other workflow was measured, such as those for a pull request that you hand to the factory, so there is no figure for them.

When you raise a share, what it held starts at the next pass, also a run that had stopped at it (`test/dispatch-usage.test.ts`, "stopped at the share, which is then raised").

While runs are held:

- The events of the tickets wait. Nothing is lost, and nothing about it is posted on a ticket.
- Merges, closes and notices are handled as always.
- `wozka watch` says once that no run starts, for what and until when. It says so again when runs start.
- `wozka status` shows what is used, when it was read, when it resets, and what each ticket waits for.

Tests: `test/dispatch-usage.test.ts`, "while the budget holds runs"; `test/watch.test.ts`, "held during a pass"; `test/status-cli.test.ts`, "held: what is used, when it resets, the budget, and until when no run starts".

## How far running work can go past your share

The shares hold new runs only. A run that has begun its work goes on, up to the limit itself (`test/usage-steps.test.ts`, "over the share at the first step"). With `parallel: 5`, five runs can be at work when the share is reached, and they can use all that is left of the limit. To keep more for yourself, choose a lower share or a lower `parallel`.

The factory reads the figures only before an agent step, and at most every 5 minutes (`test/plan-usage.test.ts`, "asked a moment ago"). Between two steps it does not know what you or a run used. A new run can therefore still start above the share. Its first step then reads the figures and ends before it uses a model, unless they were read in the last 5 minutes.

## When a limit is reached

1. The agent step ends, and its sandbox is stopped and checked as after every step.
2. The run ends as `interrupted` with `usage-limit`. Nothing waits in the background: no process, no sandbox, and no place under `parallel`.
3. After the reset, `wozka watch` starts the same workflow for the ticket again, once, in the same worktree. It does so also when it was not running at the reset.

The run starts from its first step. Its agents are told that an earlier run was cut off, and to go on from what it left: [workflows.md](workflows.md). The ticket gets no comment, and the run does not count as failed. It does count for the [circuit breaker](poller.md#the-circuit-breaker) and for `budget.runs`. A merge or close meanwhile ends the ticket, and nothing goes on.

Tests: `test/engine-limit.test.ts`, "a run that met a limit of the plan"; `test/dispatch-usage.test.ts`, "a run that met a limit goes on by itself"; and with the real Archon and a script in the place of the model `e2e/usage-limit.test.ts`.

| Claude Code says | Who waits | Until |
|---|---|---|
| The five-hour or weekly limit is reached | All runs | Its reset, at most 5 hours or 7 days |
| It began to use paid extra usage | All runs, when it names one of these two limits. Else that run | The same |
| Another limit is reached, such as one for a single model | That run | The reset it names, at most 7 days |
| Requests are throttled, and no limit is named | That run | 15 minutes later |

Tests: `test/usage-steps.test.ts`, "a step that met a limit is not reported to Archon" and "what else ends a step at a limit".

Any other failure, such as a sign-in that has expired or an overload, fails the run as before ("another failure, as of the sign-in").

## When a limit was reset early, or you moved to a larger plan

```bash
wozka resume --usage
```

The factory then forgets the figures, and runs that met a limit no longer wait. The next run reads the figures before it uses a model. When the plan is still used up, that run ends there, and runs are held again. The command changes neither your budget nor the count of runs. An AI tool that uses the [MCP server](mcp.md) cannot do it. Tests: `test/resume-usage.test.ts`; `test/plan-usage.test.ts`, "after wozka resume --usage the next run asks at once"; `test/mcp-tools.test.ts`.

## What the figures are worth

- **Where they come from.** Before an agent step the factory asks Claude Code in the ticket's sandbox. It uses no model for this. The figures are those of the whole plan, so your own sessions and other machines count too. That is what Claude Code's answer stands for; the factory did not compare it with your account's page.
- **They come from a sandbox.** An agent has root there and could make figures up. A false figure holds runs for at most 5 hours or 7 days, and `wozka resume --usage` ends that. A lower figure does not end a hold before the reset. An agent that hides what it uses meets the plan's own limit, and `budget.runs` is counted outside the sandbox (`test/usage-budget.test.ts`, "figures from a sandbox are bounded").
- **They can be missing.** The question that the factory uses is marked as experimental in Claude Code, and may change. Without an answer after 15 seconds, or without figures, the factory works as if it had no shares. `budget.runs` still holds, and a limit that is reached still ends the run. `wozka status` then says that the use is not known (`test/plan-usage.test.ts`, "without figures the factory goes on").
- **What is kept.** Percentages, times, and the tokens of each run. Nothing else of your account (`test/state-store.test.ts`, "it holds percentages and times, and nothing else of the account").

## With an API key

An API key has no limits of a plan, so there are no figures, and the two shares do nothing. Only `budget.runs` holds. It counts runs and not money, so set a spending limit in the account of the key. Tried only with a stand-in that gives no figures, not with a real API key.

## Steps of Codex

A step of [Codex](codex.md) uses your ChatGPT plan or your OpenAI API key. **The budget is about the Claude plan only.** No share of your ChatGPT plan is kept free, and there is no cap in money for a key. Of the budget, this holds for Codex:

- **New runs are held as always**, whichever agents their workflow uses, and a run with steps of Codex counts for `budget.runs`. The check before a run does not look at the agents (`test/engine-limit.test.ts`, "a run with only steps for Codex…").
- **Before a step of Codex the factory does not ask** how much of the Claude plan is used, and the shares do not stop the step.
- **One side effect.** When the first step of a run is Codex's, a step of Claude Code after it belongs to a run that has begun its work. So your share does not stop it, only the limit itself (`test/codex-step.test.ts`, "over the developer's share of the Claude plan").

With the Claude plan used up, a step of Codex ran and asked nothing about the plan, and a step of Claude Code after it waited for the reset (`test/codex-step.test.ts`, "the Claude plan is used up: a step of Codex still runs…").

**A limit of OpenAI fails the step.** When the plan is used up, the credit is gone or requests are refused for another reason, the step fails, and with it the run. Nothing waits for the reset, no other run is held, and nothing goes on by itself: a comment starts the work again, as after every failed run ([workflows.md](workflows.md#when-a-run-fails)). `wozka watch` shows the reason in the factory's words, not OpenAI's own message. For a used up plan it says when the limit resets, if Codex reported that (`test/codex-step.test.ts`, "a used up plan: Archon gets the reason with the reset, and nothing waits" and "no credit left…"; with the real Archon `e2e/codex.test.ts`, "…the run fails and does not wait…"). A script played Codex in these tests. A limit of a real account was never reached.

**The tokens are recorded** per ticket, run and model, beside those of Claude's models, also when the step failed after Codex reported them. `wozka status 12` shows them. The model is the one Codex names for the conversation.

| What Codex reports | What is recorded |
|---|---|
| Input tokens, with those from a cache among them | What was read from a cache or written to it apart, as for Claude's models, and the rest as input |
| The total of a conversation that an earlier step began | Only what this step added |
| Conversations of subagents | Each counted on its own, all under the model of the step |
| A total that begins again, as after a long conversation was shortened | Both parts together |
| Figures that are no whole numbers from 0 | Nothing, and the step goes on |

Tests: `test/codex-talk.test.ts` and `test/codex-step.test.ts`, "the tokens of a step". The figures come from the sandbox, so an agent could make them up. What a step really cost is in your OpenAI account.

## What was not tried

- **A limit that was really reached.** What Claude Code says then is taken from its types and from how Archon reads it. If it says something else, a limit ends the run as a failure, and the ticket is told. A file that every run gets keeps Archon from sleeping until the reset (`e2e/usage-limit.test.ts`, the test of Archon itself).
- **Paid extra usage**, for the same reason.
- **A real model that goes on with work that was cut off**, except once: a small `story-build` that was stopped after the archive ([stories.md](stories.md#a-story-that-is-continued)). Not work that was cut off half done, nor any other workflow. The tests have a script in the place of the model.
- **An API key**, as above.
- **Codex with a real OpenAI account**: neither its tokens nor a limit was seen there ([codex.md](codex.md#what-was-not-tried)).
