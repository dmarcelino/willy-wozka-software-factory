# Design

## Context

See `proposal.md` for the motivation and the decisions. What existed before this change:

| Part | State |
|---|---|
| `src/check-sandbox.ts` | Makes one plain sandbox for the smoke test, with `--skills off` and no rules of its own |
| `src/archon.ts` | Starts Archon with an environment built from nothing. Its telemetry is off. `HOST` is not set |
| `src/commands.ts` | Warns about the sbx version after installing and updating |
| Sandboxes for tickets | None. Piece 7 builds them |

Facts that shape the approach. "Source" is Archon at the pinned commit, read and not run. "Help" is what `sbx 0.56.0` says about itself. "Docs" is Docker's or Anthropic's documentation, read on 16 December 2026. "Run" was tried on that day with sbx 0.56.0 and throwaway sandboxes, on one Mac.

### Archon

| Fact | Basis |
|---|---|
| Its server listens on `HOST`, or on `0.0.0.0` when that is not set. `/api` sends CORS headers for any site unless `WEB_UI_ORIGIN` is set | Source |
| Its sign-in works only with a Postgres database. The factory uses SQLite, so **there is no key to switch on** | Source |
| `archon serve` downloads the server from a GitHub release of its own version. Our version has no such release, and our package leaves the server out, so **the packaged Archon cannot start its API** | Source |
| `.env` in Archon's data folder wins over the environment Archon is started with | Source |

### Network

| Fact | Basis |
|---|---|
| The base network policy and the rules of the developer apply to every sandbox on the machine | Docs |
| A block for one sandbox wins from a rule that allows a site, or every site, for the whole machine | Run |
| `--deny-network '**'` closes one sandbox for every site and address, also when the machine, the sandbox's own rules or its kit allow them | Run |
| The same goes for rules by HTTP method, which are a type of their own (`http`). They open name lookups as well | Run |
| A kit's network rules apply without asking the developer | Run |
| With every site allowed for one sandbox, a server on the host's loopback address answers through `host.docker.internal`, and through the proxy also through `localhost`, `127.0.0.1`, `0.0.0.0` and `[::]`. A server that listens on all addresses also answers on the host's own address in the local network | Run |
| With `--deny-network '**'` none of these answer, nor do 20 other spellings that were tried | Run |
| Blocking the host piece by piece takes `localhost`, `host.docker.internal`, `127.0.0.0/8`, `::1/128`, `0.0.0.0/8`, `::/128` and the private and link-local ranges | Run |
| **A block does not stop name lookups.** A name that any rule allows is looked up, also when the sandbox is blocked. With `*.example.com` allowed that goes for made-up names too, which can carry data to whoever runs the name server. Rules for one exact name let only that name out. Rules for addresses let none out | Run, and Docs |
| Without a matching rule, lookups are refused and logged. A name server on the internet cannot be reached directly | Run |
| Docker's default allowed sites include broad wildcards. Which ones "Balanced" has was not looked up | Docs |
| Under an organization's policy, local rules that allow become inactive, and local blocks keep working | Docs |

### The rest

| Fact | Basis |
|---|---|
| SSH agent forwarding is on by default, for the whole machine. The agent comes from the `SSH_AUTH_SOCK` of whoever makes the sandbox | Docs |
| Only a sandbox whose kit asks for `ssh-agent@1` gets the agent. The `shell` kit does not get one | Run |
| With a kit that asks, a sandbox made with `SSH_AUTH_SOCK` could list a throwaway key, also in later calls without it. A sandbox made without it never could: not in later calls with it, not after a stop, and not when the service was started with it | Run |
| `ssh.agentSocketPath` gives every sandbox a fixed agent | Docs |
| By default an agent can find and add MCP servers through sbx (`mcp-find`, `mcp-add`). With `--static-mcp none` two tools are left, `code-mode` and `mcp-exec`, which work only with servers that are there. sbx's MCP gateway stays reachable when the network is blocked | Run |
| Connectors go through `mcp-proxy.anthropic.com`. `ENABLE_CLAUDEAI_MCP_SERVERS=false` keeps Claude Code from loading them | Docs |
| `SBX_NO_TELEMETRY=1` opts out for a call. The service keeps its own setting, and needs a restart after a change | Docs |
| Restarting the service stops running sandboxes | Run |
| `GH_TOKEN` in a sandbox is a placeholder, which sbx's proxy is there to replace | Run for the placeholder, its name says the rest |
| A sandbox with 200 blocks took 3 seconds to make, about as long as one without | Run |

The calls the factory needs, with the fields it reads:

| Call | Fields |
|---|---|
| `sbx policy ls [sandbox] --json` | `rules[]` with `resource_type` (`network` or `http`), `decision`, `resources[]`, `scope` (`global` or `sandbox:<name>`), `status` (`active`) and `actions[]` (`net:connect:tcp`, `net:connect:udp`). The order changes between calls |
| `sbx settings ls --json` | A list of `key` and `value` |
| `sbx policy log <sandbox> --json` | `allowed[]` and `blocked[]` with `host` (`example.com:443`). The host's loopback address shows as `localhost:<port>` |

## Goals / Non-Goals

**Goals:**

- Piece 7 gets a sandbox with the defaults by asking for one, and cannot forget one of them.
- A default that stops working is noticed at the next installation or update.

**Non-Goals:**

- Protection against the developer. Someone who opens their own shell with `sbx exec` can pass things into a factory sandbox.
- The list of sites a sandbox may reach. Piece 7 adds it together with its first sites.

## Decisions

### 1. One module decides how a sandbox is made

`src/sandbox-defaults.ts` holds the options for `sbx create`: `--skills off`, `--static-mcp none` and `--deny-network '**'`. It also reads the machine's rules and settings, changes nothing, and returns what stands in the way of the defaults: for each default that does not hold, why and the command that solves it, and the warnings.

The sandbox of the smoke test is made with these options from now on, also when a default does not hold, so that the checks still run. Piece 7 has to refuse in that case.

- **Alternative: a kit that carries the defaults.** Kits are experimental in this version, and a kit cannot take back what the machine allows.

### 2. One block for everything

`--deny-network '**'` closes the internet, the host and the connectors at once, and also what the developer or a kit allows later. After making a sandbox, the factory reads its rules once and requires its own block to be there, active, for TCP and UDP. Other rules make no difference, also when the factory does not know their form.

- **Alternative: block each site the machine allows.** That was the first plan. It needs a comparison of patterns and leaves gaps when rules change. Nothing uses a list yet. Piece 7 cannot keep this one block once a site has to be reachable, because a block wins from every rule that allows. It needs the list of addresses above.

### 3. Name lookups

| The machine allows | What happens |
|---|---|
| Every site (`**`, with or without a port) | The default does not hold. No sandbox for a ticket may start |
| Other names with a wildcard | A warning, and the docs name the gap |
| Exact names and addresses | Nothing |

Chosen by the maintainer: a machine with Docker's "Balanced" policy has to be good enough, so the factory never asks for stricter network rules than that. The warning names the gap and no command, because nothing has to be changed.

### 4. SSH agent

The factory calls sbx without `SSH_AUTH_SOCK`. When `ssh.agentSocketPath` is set while forwarding is on, sbx has an agent without it. Then the default does not hold.

### 5. Telemetry of sbx

`SBX_NO_TELEMETRY=1` goes into the environment of every call to sbx, including reading its version. For the service, `telemetry.disabled` has to be `true`. If it is not, the default does not hold, and the factory shows `sbx settings set telemetry.disabled true` and `sbx daemon restart`. The message says that the restart stops running sandboxes.

sbx shows the saved value of a setting, also while its service still uses the old one, and nothing in sbx 0.56.0 shows that a restart is missing. The factory then takes the default to hold when it may not. The warning and the README say so.

- **Alternative: compare when the service started with when the settings changed.** Not chosen by the maintainer: sbx gives neither time, and a change to another setting would stop the sandboxes for tickets without a reason.

### 6. Connectors

The block closes `mcp-proxy.anthropic.com`. The second layer, `ENABLE_CLAUDEAI_MCP_SERVERS=false`, belongs where Claude Code is started, so piece 7 brings it. A program inside can change it, so it never counts as protection.

### 7. Archon

`HOST=127.0.0.1` joins the fixed environment. Before starting Archon, and before an installation or update begins, the factory reads the names of the variables in `.env` in Archon's data folder. It refuses when one of them is a name the factory sets, which now also protects the telemetry switch and `PATH`.

The smoke test cannot show that the server keeps to this machine, because the package does not contain it. The end-to-end tests can: the build leaves the server program in its work folder.

- **Alternative: refuse any `.env` there.** Stricter, but it would also stop a developer who sets something harmless, such as a log level.

### 8. The checks

| Check | Attempt from the sandbox | What has to be true |
|---|---|---|
| `sandbox network` | A site by name, through the proxy and directly, and an address | sbx's log shows the site and the address as blocked and neither as allowed |
| `sandbox host access` | A server the check starts on the host's loopback address, through each name and address that led to the host | The server saw no request, and the log shows the attempt as blocked |
| `sandbox connectors` | `mcp-proxy.anthropic.com` | As for the network |
| `sandbox SSH agent` | Asking for the keys of the agent | The program that asks ran, and found no agent |

The log is the evidence that the attempt was made, so a check in which nothing ran does not pass. The site is `example.com`, which is reserved for such use. A check passes without an internet connection too, because the block comes first.

In a plain sandbox the last check can only notice that sbx starts to forward the agent to every sandbox. The sandbox suite goes further: it makes a sandbox from a kit that asks for the agent, in a shell with a throwaway one. That says something only on a machine where forwarding is on, so the suite first shows that a sandbox made without the factory does get the key. Otherwise it reports the test as skipped.

### 9. Where the developer sees it

The warnings after installing and updating (`warnAboutSbx`) get more: that no sandbox for a ticket will start, with each reason and command, and the warning about wildcards. They appear only when sbx is ready, because reading its settings would otherwise start the service.

## Risks / Trade-offs

- **[Data can leave through name lookups]** → Accepted by the maintainer for wildcards other than "every site". It takes a name server an attacker can read, under a name the developer allowed. The README says so.
- **[A wildcard rule added while a sandbox runs opens lookups in it]** → Piece 7 repeats the reading at every start. During a run the gap stays. Connections stay blocked.
- **[A missing restart after changing a setting is not noticed]** → Accepted by the maintainer, see decision 5. It concerns the telemetry of the service and a fixed SSH agent.
- **[Rules go by name]** → sbx's help names three cases in which a blocked name can still be reached when it shares an address with an allowed one. With everything blocked there is no allowed one. Piece 7 has to weigh this for each site it adds.
- **[Developers see the warnings at every update]** → Accepted: they are true.
- **[Tried on one Mac with one version of sbx]** → The checks repeat the main attempts on every machine where sbx is ready.
- **[Passing the checks does not prove that nothing can leave]** → They test a few attempts each, and no name lookups. The docs must not claim more.

## For piece 7

- A site on the list means replacing the one block by separate ones: the host's names and addresses above, `mcp-proxy.anthropic.com`, and whatever the machine and the kit allow beyond the list.
- A kit can open sites without asking, and can ask for the SSH agent and credentials. Read the rules of a sandbox after making it and before anything runs in it.
- `GH_TOKEN` is set to a placeholder in a plain sandbox. Find out when sbx's proxy replaces it by the developer's own token, before `github.com` goes on a list.
- The MCP gateway of sbx stays reachable from inside.
