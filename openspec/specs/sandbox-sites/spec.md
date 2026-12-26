# sandbox-sites Specification

## Purpose

Defines which sites a program in a sandbox of the factory can connect to and what it can do there, so that code, data and secrets have no automatic way out.

## Requirements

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

### Requirement: A rule that cannot be narrowed stops the sandbox
When a rule of the machine allows a listed site in a form the factory cannot narrow to the list, the factory SHALL NOT start the sandbox, and SHALL name the rule and the site. The rules of Docker's "Balanced" policy SHALL NOT have this effect for any preset.

#### Scenario: A pattern of an unknown form
- **WHEN** a machine rule allows `reg?stry.*.example.com` and the list holds `registry.eu.example.com`
- **THEN** the sandbox does not start, and the error names both

#### Scenario: Balanced
- **WHEN** the machine uses Docker's "Balanced" policy
- **THEN** a sandbox with any of the presets starts

### Requirement: Package registries are for reading
A program in a sandbox SHALL be able to read from the package registries on its list. Every other HTTP method that sbx can block SHALL be blocked for them, also when the machine's rules allow the registry without a limit. Two ways to carry data to a registry stay open and SHALL be documented: what a request for reading holds, and, where the machine's own rules allow the registry, a method sbx has no name for.

#### Scenario: Installing a package
- **WHEN** a program installs a public package with npm, pnpm, Yarn, Bun, pip, uv, Maven or Gradle
- **THEN** that works

#### Scenario: Publishing a package
- **WHEN** a program sends a package to a registry on the list, with a token of its own
- **THEN** the request is blocked

#### Scenario: A method sbx has no name for
- **WHEN** the machine's rules do not allow a registry on the list, and a program sends it a request with a method sbx has no name for
- **THEN** the request is blocked

#### Scenario: Past the proxy
- **WHEN** a program connects to a registry without sbx's proxy
- **THEN** the attempt is blocked

### Requirement: Only the developer's credential reaches Claude
A request from a sandbox to Claude's addresses SHALL carry the developer's credential and no other.

#### Scenario: An agent has a key of somebody else
- **WHEN** a program sends a request to Claude's API with another key
- **THEN** the request arrives with the developer's credential, or it is blocked

#### Scenario: Another key past the proxy
- **WHEN** a program sends that request without sbx's proxy
- **THEN** the attempt is blocked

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

### Requirement: The host stays out of reach
The list SHALL NOT be able to open the loopback address, a name for the host or an address of the host's own. The other private networks SHALL stay closed unless an approved site is marked as internal.

#### Scenario: A site points to the host
- **WHEN** the name of a listed site leads to the loopback address or to an address of the host
- **THEN** a service on the host receives no request

#### Scenario: An internal registry
- **WHEN** an approved site marked as internal has an address in a private network
- **THEN** a program can connect to it, and to no other address in that network

### Requirement: Tested at every start
Before an agent or a shell gets a sandbox, the factory SHALL confirm that the rules in force are the ones it set, and SHALL try from inside the sandbox to reach a site that is not on the list, the claude.ai connectors and a service on the host. When one is not shown to be blocked, nothing SHALL run and the sandbox SHALL be stopped. The factory SHALL say that a site could be reached only when an answer came or sbx's log shows the attempt as allowed.

#### Scenario: Everything is blocked
- **WHEN** all attempts are shown to be blocked
- **THEN** the step runs

#### Scenario: The developer added a rule
- **WHEN** the developer allowed another site for all sandboxes since the last start
- **THEN** the factory closes it for this sandbox before anything runs

#### Scenario: A default stopped working
- **WHEN** one of the attempts gets through
- **THEN** the step fails and names what could be reached

#### Scenario: The attempt was not made
- **WHEN** sbx's log does not show an attempt
- **THEN** the step fails, as when it got through

#### Scenario: No answer in time
- **WHEN** an attempt through sbx's proxy ends without any answer
- **THEN** it is made again, and when it never gets an answer, the step fails and says that this was not tested

#### Scenario: Escape: allowed, but slow
- **WHEN** an attempt ends without an answer and sbx's log shows it as allowed
- **THEN** the step fails at once and names what could be reached
- **AND** control: with the log showing it as blocked, it is made again

### Requirement: Closed until the list is in force
From its creation until its list is complete and confirmed, a sandbox SHALL have the block for every site, and no agent SHALL run in it.

#### Scenario: Interrupted while setting the list
- **WHEN** the factory is stopped while it sets the rules
- **THEN** the sandbox can reach no more than the list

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
