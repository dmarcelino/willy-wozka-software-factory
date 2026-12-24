# Proposal

## Why

Every agent of the factory is Claude Code. A review by the same model that wrote the change shares its blind spots. Section 6 of `docs/factory/requirements.md` asks for a second agent: a story's steps name a "review by another agent (for example Codex)", and "Claude Code and Codex are both to be supported. Codex is **(unverified)**." This is piece 26 of `docs/factory/build-plan.md`: "**Codex.** A second wrapper and its sign-in. Untested, so it starts with a short experiment."

## What Changes

- **A workflow can give a step to Codex** with `provider: codex`, beside steps of Claude Code in the same workflow. The step runs in the ticket's sandbox, in the same worktree, with the same checks before and after it.
- **A second wrapper.** Archon gets the factory's program in the place of Codex, as it does for Claude Code. Codex never runs on the developer's Mac, also when it is installed there.
- **A sign-in with a ChatGPT plan or an OpenAI API key**, which the developer stores in sbx (`sbx secret set openai --oauth`, or without `--oauth` for a key). sbx adds it to requests on their way out. It never enters the sandbox.
- **Off unless the developer switches it on** with `codex: chatgpt` or `codex: api-key` in `config.yaml`. Without it, a workflow with a step for Codex starts nothing.
- **Each agent step reaches its own model provider only.** A step of Codex reaches Codex's part of `chatgpt.com` with a plan, or `api.openai.com` with a key, and not `api.anthropic.com`, and a step of Claude Code the other way round.
- **Codex in a pinned version**, installed from the npm registry and compared with a checksum of the release, only in the sandboxes of tickets whose workflow uses it.
- **Archon's Codex provider** goes into the release, built from the same commit as Archon.
- **On pull requests the factory did not open**, `.codex/`, `.agents/` and `AGENTS.override.md` hold the base branch's files during an agent step, as `AGENTS.md` does today. This also closes a gap for Claude Code: a link in `.claude/skills/` that leads into `.agents/` showed the branch's text.
- **It starts with an experiment**, because nothing of this was tried in a sandbox.

The proposal was asked for with `-y`, so no questions were put to the maintainer. The first version had an API key only. The maintainer decided on 23 December 2026 that a ChatGPT plan has to work too. The others are decisions of the proposal, and the apply run takes them as written:

| Decision | Why |
|---|---|
| Both sign-ins, a ChatGPT plan and an API key. The plan comes first in the docs. The developer names one, and the factory never changes to the other by itself | The maintainer's decision. The design review records "by token or subscription" for both agents. A silent change to the key would cost money |
| The factory's own workflows stay on Claude Code. `docs/codex.md` has a `story-build` with a review by Codex to copy | Piece 26 is the wrapper and the sign-in. A default that needs a second paid account would fail for whoever has none |
| Claude's sign-in stays required, and triage stays with Claude Code | The sandbox is made from Docker's image with Claude Code. The triage sandbox has no tools and reaches one site, and that should stay so |
| One sandbox with both agents, not a second one | "1 ticket → 1 worktree → 1 sandbox" (section 7) |
| Codex is installed from npm by the factory, not with Docker's kit for Codex | The kit opens more sites, among them GitHub's, writes its own settings with a program to run, and combining kits is marked experimental in sbx 0.56.0 |
| The version is the one Archon's provider was built against, 0.175.0, unless the experiment shows that it does not do. Then 0.179.0 | The protocol between them is not declared stable. The same version on both sides is the least that can differ |
| Codex's own sandbox and its questions are off | The ticket's sandbox is the boundary, as it is for Claude Code, and nobody is there to answer. OpenAI documents this for containers |
| Web search, plugins, ChatGPT connectors, analytics, feedback and the update check are off | They send data to more places than the model. Web search runs at OpenAI, so a blocked site does not stop it |
| A step for Codex with `allowed_tools`, `denied_tools`, `fallbackModel` or `maxBudgetUsd` is refused | Archon ignores the first three for Codex with a warning, so a reviewer that was meant only to read could write. It refuses the last one itself, later |
| A step of Codex that meets a limit fails like any other failure | A key has no reset to wait for. A plan has one, but nothing of it was seen yet, so waiting is left to a later change. Archon tries throttled requests again by itself |

What a ChatGPT plan brings with it:

| Point | What the change does | Source |
|---|---|---|
| `chatgpt.com` serves the model, the connectors and the account's own data | Only Codex's path is open. sbx has rules for paths, and a block for one sandbox wins over what the machine allows. Whether the rest can be closed that way is the first question of the experiment. If not, the run stops and asks the maintainer, because opening the whole site to a sandbox is a security decision | `sbx policy allow network --help`, not tried |
| sbx keeps the plan and an API key under one name, `openai`, and uses the key when both are there | Each sign-in has its own site, and only that one is open. So a step on the plan is never charged to the key | Docker's kit for Codex, not tried |
| How much of the plan is used cannot be asked for before a step with the sign-in sbx gives. Codex is told with each answer of the model | A used-up plan fails the step and names the reset. No share of the plan is kept free. A plan with credits can go on with those | Codex 0.179.0 against a server of our own, source of Codex, OpenAI's pricing page |
| An organization's rules for Codex do not reach the sandbox, with either sign-in | `docs/codex.md` says so, and to ask whoever manages a company's plan first | Source of Codex, not tried |
| OpenAI recommends an API key for automation. Its guide warns against its way of using a plan in CI for public repos, where the runner holds the file with the tokens | The tokens stay in sbx, outside the sandbox. Nothing was found that allows or forbids unattended use of a personal plan, and `docs/codex.md` says so | OpenAI's guide on authentication in CI, its terms |

Not built:

| What | Why |
|---|---|
| A budget for the ChatGPT plan, and waiting for its reset | The usage is only known from the steps themselves. The cap on runs in 24 hours holds. To add once the experiment shows what Codex reports |
| A cap in money for the API key | The factory knows tokens, not prices. The cap on runs in 24 hours holds. `docs/codex.md` advises a key of a project of its own, so that its use can be watched and the key withdrawn alone |
| A factory without Claude Code | See above |
| A fresh sandbox for an independent review | Red team finding 12. What an earlier agent left in the sandbox is still there when Codex reviews, and `docs/codex.md` says so |

### Requirements and findings covered

| Source | What this change implements | Tests | Not covered |
|---|---|---|---|
| Build plan, piece 26 | The wrapper and the sign-in, after the experiment | All of the below | A budget for the ChatGPT plan |
| Requirements, section 6, Agents and Workers | A step can name Codex as its agent | `test/codex-step.test.ts`, `e2e/codex.test.ts` | Required skills of a step, which Archon refuses for Codex |
| Requirements, section 10, no answer from a sandbox runs on the host | Only known messages pass, in both directions. A request from the sandbox never reaches Archon | Escapes, each with its control: a tool call, an answer nobody asked for, a sign-in on its way in | Text of an agent, which reaches Archon's log as Claude's does |
| Requirements, section 10, ways out are closed | One provider per step, and only the developer's sign-in | Escapes, each with its control, with the real sbx: the other provider's site, the rest of `chatgpt.com`, a credential of somebody else, past the proxy | What the provider itself fetches for a request, for either agent |
| Requirements, section 10, workers hold no more than they need | Codex and its site only where a workflow uses them | `test/ticket-sandbox.test.ts` | |
| Red team finding 6 | The switches above, and a site of its own | `test/codex-step.test.ts`, `sandbox/codex.test.ts` | |

## Capabilities

### New Capabilities

- `codex-steps`: how an agent step runs Codex in the sandbox of its ticket: when it may, what passes between Archon and the sandbox, what is switched off, the sign-in, and the tokens.

### Modified Capabilities

- `sandbox-sites`: a step reaches only its own agent's provider, with the developer's credential for it.
- `sandbox-toolchain`: Codex in a pinned version, only where it is used.
- `engine-environment`: Archon gets the factory's Codex too.
- `workflow-source`: only the two agents, and no option that Codex ignores.
- `machine-configuration`: the key `codex`.
- `pull-request-tickets`: the instruction files of Codex are the base branch's too.
- `usage-budget`: a step of Codex is outside the Claude plan.
- `state-store`: whether a ticket's sandbox has Codex.
- `factory-release`: the package carries both providers.
- `factory-update`: the smoke test covers both providers.
- `test-harness`: a test that uses the developer's ChatGPT plan or OpenAI key runs only on request.

## Impact

- **Code.** New: `src/sandbox/codex-talk.ts`, `src/sandbox/codex-step.ts`. Changed: `src/sandbox/agent-step.ts`, `ticket-sandbox.ts`, `sites.ts`, `credentials.ts`, `sbx-driver.ts`, `driver.ts`, `toolchain.ts` and `install-tool.py`, `src/archon.ts`, `src/layout.ts`, `src/cli/agent-step.ts`, `src/engine/workflows.ts` and `archon-engine.ts`, `src/config/`, `src/state/sandboxes.ts` and `store.ts`, `src/pull/instructions.ts`, `src/smoke-test.ts`, `scripts/build-archon.ts` and `archon-receipt.ts`, `pins.json`, and a stand-in for Codex.
- **Behaviour without the key `codex`.** Steps run as before, with two differences: `.codex/`, `.agents/` and `AGENTS.override.md` are swapped on pull request tickets, and a `provider` other than `claude` and `codex` is refused before the run and not within it.
- **State store.** One column. An older release refuses the store after that, as with every change of its form.
- **Size.** The Archon package grows from about 78 MB to about 116 MB (compressed). Codex takes about 410 MB unpacked in each sandbox that has it.
- **Cost.** Each step of Codex uses the developer's ChatGPT plan, or is paid by the token with an API key.
- **Relies on** the protocol of `codex app-server`, which its help marks as experimental. The version is pinned.
- **Dependencies.** Codex (`@openai/codex`, Apache 2.0), downloaded into sandboxes and not shipped.
- **Docs.** New: `docs/codex.md`. Changed: `docs/sandboxes.md`, `docs/engine.md`, `docs/workflows.md`, `docs/configuration.md`, `docs/usage.md`, `docs/state.md`, `docs/testing.md`, the README, and the factory's design docs.
