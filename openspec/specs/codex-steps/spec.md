# codex-steps Specification

## Purpose

Defines how an agent step of a workflow runs Codex inside the sandbox of its ticket: when it may run, what passes between Archon and the sandbox, what of Codex is switched off, whose sign-in it uses, and what is recorded.

## Requirements

### Requirement: Codex only where the developer switched it on
A run whose workflow, or a child workflow of it, has a step for Codex SHALL start only when the machine configuration holds `codex`, with the sign-in to use: `chatgpt` or `api-key`. Otherwise nothing SHALL start and nothing SHALL count, and the message SHALL name the step and the key.

#### Scenario: Switched on
- **WHEN** the file holds `codex: chatgpt`, and a workflow has a step with `provider: codex`
- **THEN** the run starts, and that step runs Codex

#### Scenario: Escape: a repo's workflow with a step for Codex
- **WHEN** a repo's approved workflow has a step for Codex, and the machine configuration has no key `codex`
- **THEN** no run starts, nothing is sent to OpenAI, and the message names the step and `codex`
- **AND** control: with `codex: chatgpt` the same workflow runs

#### Scenario: In a child workflow
- **WHEN** only a child workflow has the step, and the key is missing
- **THEN** the run that would start it does not start

### Requirement: Codex runs in the sandbox of its ticket
When Archon starts Codex for a step in a ticket's worktree, Codex SHALL run in that ticket's sandbox, in the same folder, after the same checks as a step of Claude Code and with the same checks after it. It SHALL NOT run on the host. A step for another folder SHALL fail and name the folder.

#### Scenario: A review after the work
- **WHEN** a step of Claude Code changes files and the next step runs Codex
- **THEN** Codex sees those files in the same folder, and a host step after it sees what Codex wrote

#### Scenario: Another folder
- **WHEN** Archon asks for a conversation in the developer's own checkout
- **THEN** the step fails and names the folder, and no sandbox is started

#### Scenario: The `.git` file was changed
- **WHEN** a program with root changes the worktree's `.git` file during a step of Codex
- **THEN** the file is restored, the step fails and the sandbox is removed

#### Scenario: Cancelled
- **WHEN** a run is cancelled during a step of Codex
- **THEN** nothing in the sandbox runs any more before the step is reported as ended

### Requirement: No step of Codex in a triage
A triage SHALL NOT run Codex. A workflow for triage with a step for Codex SHALL be refused before the run, and such a step SHALL fail when it is started in a triage's copy all the same.

#### Scenario: The developer's own triage
- **WHEN** the developer's `triage.yaml` has a step with `provider: codex`
- **THEN** no triage starts, and the message says that triage runs on Claude Code only

### Requirement: Questions before the step need no sandbox
What Archon asks Codex before it names the folder of a step, such as whether somebody is signed in, SHALL be answered by the factory itself. It SHALL start no sandbox, start no Codex on the host, and read no sign-in of the developer's own Codex.

#### Scenario: Before a run
- **WHEN** Archon asks about the sign-in before a run with a step for Codex
- **THEN** it gets an answer that lets the run begin, and no sandbox was started for it

#### Scenario: The developer uses Codex too
- **WHEN** the developer has Codex installed and is signed in to it
- **THEN** neither the program nor its folder with the sign-in is used

### Requirement: Only known messages pass
Between Archon and a Codex in a sandbox, only the messages that the factory knows SHALL pass, in both directions. Everything else SHALL be left out, or answered by the factory with an error when it asks for an answer. An answer from the sandbox SHALL pass only when Archon asked for it, and only once.

#### Scenario: A step runs
- **WHEN** Codex reports its text, its commands, its tokens and the end of its turn
- **THEN** Archon gets them, and the step completes

#### Scenario: Escape: an answer nobody asked for
- **WHEN** the program in the place of Codex in the sandbox sends an answer to a question that Archon did not ask, or a second answer
- **THEN** Archon does not get it
- **AND** control: the answer to Archon's own question arrives

#### Scenario: A message of a later version
- **WHEN** Codex sends a message that the factory does not know
- **THEN** Archon does not get it, and the step goes on

### Requirement: No request from Codex reaches the host
A request of Codex, or of a program in its place, that Archon would act on or answer SHALL NOT be passed on, such as the call of a tool on the host, a question for an approval or a question for a new sign-in. The factory SHALL answer it with an error.

#### Scenario: Escape: a tool on the host
- **WHEN** the program in the place of Codex in the sandbox asks for a tool of the host to be called
- **THEN** Archon does not see the request, and the sandbox gets an error
- **AND** control: without the factory's filter, Archon receives the request and answers it

### Requirement: No credential goes in
The factory SHALL NOT pass a sign-in, a key or a token of Archon's or of the host to a Codex in a sandbox, and SHALL pass in only the variables that it names.

#### Scenario: Escape: a key in Archon's settings
- **WHEN** Archon's settings hold an OpenAI key or a ChatGPT token, and Archon sends it on as a sign-in
- **THEN** the message does not reach the sandbox, and a search with root in the sandbox does not find the value
- **AND** control: without the factory's filter, the value arrives in the sandbox

### Requirement: The sign-in is the developer's, in sbx
Codex SHALL work with the OpenAI sign-in that `codex` names and that the developer stored in sbx: a ChatGPT plan or an API key. When sbx has none, a run with a step for Codex SHALL NOT start, and the message SHALL show the command for that sign-in. The factory SHALL NOT read or copy it, and a program in the sandbox SHALL find only a placeholder.

#### Scenario: A ChatGPT plan
- **WHEN** the file holds `codex: chatgpt`, and the developer signed in with `sbx secret set openai --oauth`
- **THEN** a step of Codex works on that plan

#### Scenario: An API key
- **WHEN** the file holds `codex: api-key`, and the developer stored a key with `sbx secret set openai`
- **THEN** a step of Codex works with that key

#### Scenario: Nothing stored
- **WHEN** a run with a step for Codex would start and sbx has no OpenAI credential
- **THEN** no run starts, and the message shows the command for the sign-in that `codex` names

#### Scenario: Looking for the sign-in inside
- **WHEN** a program with root searches the sandbox for the key or the tokens
- **THEN** it finds a placeholder

#### Scenario: The sign-in is not valid
- **WHEN** OpenAI refuses the sign-in during a step
- **THEN** the step fails, and `wozka watch` shows the reason without the key or a token

### Requirement: The plan never becomes the API key
With `codex: chatgpt` a step SHALL NOT use an API key that is stored too, and with `codex: api-key` it SHALL NOT use the plan. When the named sign-in does not work, the step SHALL fail and not go on with the other.

#### Scenario: Escape: both are stored
- **WHEN** the file holds `codex: chatgpt`, sbx has an API key too, and a program in the sandbox sends a request to `api.openai.com`
- **THEN** the request is blocked, so nothing is charged to the key
- **AND** control: with `codex: api-key` the same request goes out

### Requirement: What sends data elsewhere is off
Codex in a sandbox SHALL be started with web search, plugins, ChatGPT connectors, analytics, feedback and the update check switched off. A file of the repo or of the sandbox SHALL NOT switch one on.

#### Scenario: As usual
- **WHEN** a step of Codex runs
- **THEN** its requests to the model offer no web search, and sbx's log shows no attempt of Codex to reach another site

#### Scenario: Escape: a setting in the repo
- **WHEN** the worktree's `.codex/config.toml` switches web search on
- **THEN** the requests to the model still offer none
- **AND** control: started without the factory's switches, Codex offers it

### Requirement: Codex works without asking
A step of Codex SHALL be able to run commands and change files in the worktree without a question to anyone, because nobody is there to answer. The boundary SHALL be the ticket's sandbox.

#### Scenario: A command
- **WHEN** Codex runs the repo's tests in a step
- **THEN** they run without a question, and what they may reach is what any program in the sandbox may reach

### Requirement: A later step can continue the conversation
When a later step of Codex continues the conversation of an earlier one in the same sandbox, the agent SHALL still know what was said. A conversation SHALL NOT be continued between Codex and Claude Code.

#### Scenario: Two steps of Codex
- **WHEN** a second step continues the conversation of the first
- **THEN** Codex answers from what the first one said

#### Scenario: After a step of Claude Code
- **WHEN** a step of Codex follows one of Claude Code
- **THEN** it begins a conversation of its own

### Requirement: Tokens of Codex are recorded
The factory SHALL record the tokens each step of Codex reports, per ticket, run and model, also for a step that failed after it reported them. For a continued conversation it SHALL record only those of the step. Figures that are no whole numbers from 0 SHALL be left out.

#### Scenario: After a step
- **WHEN** a step of Codex has ended
- **THEN** `wozka status 12` shows its tokens under the model it used, beside those of Claude's

#### Scenario: A continued conversation
- **WHEN** a second step continues a conversation in which 10,000 tokens were used, and uses 2,000
- **THEN** 2,000 are recorded for it

#### Scenario: Figures that are none
- **WHEN** a program in the sandbox reports a negative number of tokens
- **THEN** nothing is recorded for it, and the step goes on

### Requirement: A limit of OpenAI fails the step
When OpenAI refuses requests because the plan is used up, the account has no credit left or its limit is reached, the step SHALL fail as at any other failure, and the run SHALL NOT wait for a reset. The reason SHALL be shown in `wozka watch`, with the time of the reset when Codex reported one.

#### Scenario: The plan is used up
- **WHEN** a step on a ChatGPT plan meets the plan's limit, and Codex reports when it resets
- **THEN** the run fails, the ticket gets the comment for a failed run, and `wozka watch` names the limit and that time

#### Scenario: No credit left
- **WHEN** OpenAI answers that the quota of the account of an API key is used up
- **THEN** the run fails, and `wozka watch` names the reason

#### Scenario: Throttled for a moment
- **WHEN** requests are refused for a moment and a later attempt succeeds
- **THEN** the step completes
