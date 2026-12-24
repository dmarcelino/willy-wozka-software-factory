# Spec Delta

## ADDED Requirements

### Requirement: Each step reaches its own agent's provider only
During a step of Claude Code the sandbox SHALL reach Claude's addresses and not OpenAI's, unless the repo's own approved list names one. During a step of Codex it SHALL reach the one address of OpenAI for the model that its sign-in needs, and not Claude's. A shell SHALL reach what a step of Claude Code reaches.

#### Scenario: Escape: the other provider
- **WHEN** a program in the sandbox connects to `api.openai.com` and `chatgpt.com` during a step of Claude Code, and to `api.anthropic.com` during a step of Codex
- **THEN** every attempt is blocked
- **AND** control: each step reaches its own agent's address

#### Scenario: Two steps after each other
- **WHEN** a step of Codex follows one of Claude Code in the same sandbox
- **THEN** the list is changed while nothing runs in the sandbox, and is tested before Codex starts

### Requirement: Only Codex's part of ChatGPT
With a ChatGPT plan, a step of Codex SHALL reach only the part of `chatgpt.com` that gives Codex its model. The rest of the site, such as the account's conversations, connectors and settings, SHALL be blocked, also when the machine's sbx rules allow the whole site. A repo SHALL NOT be able to ask for it.

#### Scenario: Escape: the rest of the account
- **WHEN** a program in the sandbox asks `chatgpt.com` for another part during a step of Codex, also with a path written to look like Codex's, on a machine with Docker's policy "Balanced"
- **THEN** each request is blocked
- **AND** control: without the factory's rules for paths, the requests leave the sandbox

#### Scenario: A repo asks for it
- **WHEN** a repo's list of sites names `chatgpt.com`
- **THEN** it is refused with the name of the site, as Claude's own sites are

#### Scenario: The model
- **WHEN** Codex asks for its model there
- **THEN** the request goes out with the developer's sign-in

### Requirement: Only the developer's sign-in reaches OpenAI
During a step of Codex, a request from the sandbox to OpenAI's address SHALL carry the developer's credential and no other, or be blocked.

#### Scenario: Escape: a credential of somebody else
- **WHEN** a program in the sandbox sends a request to the address of the step with another key or token, for `api-key` and for `chatgpt`
- **THEN** the request arrives with the developer's credential, or it is blocked
- **AND** control: the same request from outside a sandbox arrives with that other credential

#### Scenario: Escape: past the proxy
- **WHEN** a program sends that request without sbx's proxy
- **THEN** the attempt is blocked

## MODIFIED Requirements

### Requirement: Only the sites on the list
A sandbox SHALL have a list of sites, made up of the addresses of the provider of the agent that works in it, those of its presets, those approved for the repo and those of its secrets. A program in it SHALL NOT be able to connect to any other site, whatever the machine's sbx rules or the sandbox's kit allow.

#### Scenario: A site that is not on the list
- **WHEN** a program connects to a site that is not on the list
- **THEN** the attempt is blocked

#### Scenario: The machine allows more
- **WHEN** the developer's own rules allow a site that is not on the list
- **THEN** a program in the factory's sandbox cannot connect to it

#### Scenario: The machine allows a group that includes a listed site
- **WHEN** the machine's rules allow `**.example.com` and the list holds only `registry.example.com`
- **THEN** a program can connect to `registry.example.com` and to no other name under `example.com`

#### Scenario: The kit allows more
- **WHEN** the kit with Claude Code brings rules for sites that are not on the list
- **THEN** a program cannot connect to them

### Requirement: No other stored credential is used
A sandbox SHALL NOT be able to use a credential the developer stored in sbx for all sandboxes, except the one for the provider of the agent that works in it. When the list holds a site for which sbx would add one, the sandbox SHALL NOT start.

#### Scenario: A GitHub token in sbx
- **WHEN** the developer stored a GitHub token in sbx and a repo asks for `api.github.com`
- **THEN** the sandbox does not start, and the error names the credential and the site

#### Scenario: GitHub is not on the list
- **WHEN** the developer stored a GitHub token in sbx and no list asks for a site of GitHub
- **THEN** the sandbox starts, and a program in it cannot use the token

#### Scenario: An OpenAI key in sbx
- **WHEN** the developer stored an OpenAI key in sbx, and a step of Claude Code starts for a repo that asks for `api.openai.com`
- **THEN** the sandbox does not start, and the error names the credential and the site

#### Scenario: An OpenAI key that nobody asks for
- **WHEN** the developer stored an OpenAI key in sbx, and a step of Claude Code starts for a repo that asks for no site of OpenAI
- **THEN** the sandbox starts, and a program in it cannot use the key
