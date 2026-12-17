# Design

## Context

See `proposal.md` for the motivation and the scope. What exists today:

| Part | State |
|---|---|
| `src/sandbox-defaults.ts` | The options every sandbox is made with, the check of the machine's rules and settings, and the check that the block is in force |
| `src/check-sandbox.ts` | Throwaway sandboxes for the smoke test and the suites, named `wozka-check-...` |
| `src/sbx.ts`, `src/exec.ts` | Start sbx with a clean environment. Output comes only at the end, and there is no input |
| `src/worktree/` | A worktree per ticket. Its callers have to stop the sandbox before an update and remove it before a removal |
| `src/state/` | Tickets, worktrees, usage, and approvals by SHA-256 of the content |
| `src/archon.ts` | Starts Archon with an environment built from nothing. It names no Claude Code yet |

Facts that shape the approach. "Run" was tried on 17 December 2026 on one Mac with sbx 0.56.0, in throwaway sandboxes. "Source" was read in Archon at the pinned commit. "Help" is what sbx says about itself.

**The `.git` file**

| Fact | Basis |
|---|---|
| sbx can mount a single file over the worktree's `.git`. Without root, a program can then not write, move or remove it | Run |
| **With root, which agents have, the real file can be read and changed on the host**: by mounting the worktree a second time, or by unmounting the file | Run |
| A folder that sbx mounts read-only stays so for root. Mounting it again for writing seems to work, but writing still fails | Run |
| A git repo of the sandbox's own, outside the worktree, works behind the mounted file. The host's git sees nothing of it | Run |
| `sbx stop` takes 0.2 seconds and ends background programs. Files stay. The next start takes about 1.2 seconds | Run |
| Ending the `sbx exec` on the host leaves the program in the sandbox running | Run |
| Stopping a sandbox ends an open `sbx exec` on the host, with exit code 143 | Run |

**The network**

| Fact | Basis |
|---|---|
| The kit with Claude Code allows more than Claude needs, the connectors and two sites for packages among them. Those rules cannot be edited, but a block for the sandbox wins from them | Run |
| With `**` blocked, no exception is possible: a block always wins. The block can be removed from a sandbox that exists, also while it is stopped. Rules stay after a stop | Run |
| Without the `**` block, a site that no rule allows is still blocked. sbx keeps a request that the developer could approve | Run |
| `allow ... --method GET,HEAD` lets reading from a registry through and blocks `PUT` and `POST`. A machine rule that allows the same site for everything opens them again, unless the methods are also blocked | Run |
| A rule with a method on a site blocks every connection to it that skips sbx's proxy | Run, for two sites |
| sbx's proxy replaces a false key for Claude by the developer's credential. **Past the proxy, the false key reached Claude's server.** A rule that blocks only the method `TRACE` there closed that way | Run |
| A block for `127.0.0.0/8` also holds for an allowed name that leads to that address | Run |
| A block for a private range also holds for an allowed name that leads into it, through the proxy and past it. sbx logs both attempts as blocked | Run, group 1 |
| With the range split around one address, that address can be reached by the allowed name, and another address in the range cannot | Run, group 1 |
| **Addresses are checked only when sbx's proxy opens a connection.** It keeps connections open and uses them again, also after a block for the address was added. Names and methods are checked for every request | Run, group 1: the same trial gave opposite answers until the server closed each connection |
| sbx knows the methods `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`, `CONNECT` and `TRACE`, and `ANY`. It refuses a rule with another one | Run, group 1 |
| **Where a site is allowed for everything, a method sbx does not know gets through**, also with all others blocked: `PROPFIND` and `MKCOL` reached the npm registry. Where only `GET` and `HEAD` are allowed, they are blocked. A block for `ANY` also blocks `GET` | Run, group 1 |
| A `GET` with a body gets through a rule for reading | Run, group 1 |
| A block for `OPTIONS` hinders nothing: pip installed a package with it. The other package managers worked with only `GET` and `HEAD` allowed, which blocks it too | Run, group 1 |
| A pattern can leave letters out, as `[^w]*`. `**.` in front also stands for nothing, so `**.example.org` covers `example.org`. Upper case and a dot at the end make no difference. A port is one number or `*`, never a range | Run, group 1 |
| **sbx turns a block for `::ffff:0:0/96` into one for `0.0.0.0/0`**, which closes everything | Run, group 1 |
| "Balanced" allows `registry.npmjs.org`, `pypi.org`, `files.pythonhosted.org`, `repo.maven.apache.org`, `**.gradle.org` and `**.yarnpkg.com` for everything | Read in the sbx program, group 1 |
| For `**.example.org`, seven patterns block every other name and leave `www.example.org` open | Run |
| Docker's "Balanced" policy allows `**.yarnpkg.com` and `**.gradle.org`, among others. Docker does not publish the list | Read in the sbx program |
| `GH_TOKEN` in a sandbox is a placeholder, also when no GitHub token is stored. With a made-up one stored for one sandbox, its value was not in the sandbox, and with no GitHub site listed every attempt to reach GitHub was blocked | Run, group 1. Not tried with a real token, or one stored for all sandboxes |
| **sbx adds a stored GitHub token to a request that did not ask for one**: without any header, `api.github.com` refused the made-up token | Run, group 1 |
| The sites for which sbx adds a stored credential are in its documentation, under "Built-in services". `copilot` and `devin` can be stored too and are not in that table | https://docs.docker.com/ai/sandboxes/security/credentials/, read on 17 December 2026, and Help |

**Claude Code, tools and the rest**

| Fact | Basis |
|---|---|
| In a sandbox, Claude Code works with `--permission-mode auto`. With the bypass mode it falls back to asking when an organization forbids that mode | Run |
| With `ENABLE_CLAUDEAI_MCP_SERVERS=false` it reports no MCP servers of the account. It still reports `mcp-gateway`, which is sbx's own and has no connectors | Run, group 1 |
| Archon starts the program in `CLAUDE_BIN_PATH`, speaks with it over standard input and output, always asks for the bypass mode, and reads until the output ends | Source |
| Before some steps Archon starts the same program for a list of plugins | Source |
| Before a run Archon starts it once or twice more, to ask who is signed in. The real Claude Code answers that from a sandbox | Run, group 1 |
| **When the answer names an `apiKeyHelper`, Archon asks for the settings and runs that command on the host.** The answer comes from the sandbox, and a `.claude/settings.json` in the worktree can hold that setting | Run, group 1, with a script in the place of Claude Code, and Source |
| Archon starts the next host step only when the output has ended, also when another process than the one it started holds it open | Run, group 1 |
| Two seconds after the input ends Archon's SDK sends `SIGTERM`, and about five seconds later `SIGKILL`. If nothing else holds the output, the host step then starts at once | Run, group 1 |
| Archon gives up on a step that shows no output for 60 seconds. `ARCHON_CLAUDE_FIRST_EVENT_TIMEOUT_MS` changes that. The list of plugins has a fixed limit of 60 seconds | Source |
| In a continued conversation the use in a `result` event includes the earlier steps. Claude Code reads that total from the last `cost-state` line in the transcript, which it writes when it ends by itself | Run, group 1 |
| Archon continues a conversation under a new id each time, and takes the same `cost-state` line as its starting point | Source |
| A conversation that was stopped right after its result can be continued and knows what was said | Run, group 1 |
| Claude Code works with only `api.anthropic.com` open | Run, group 1 |
| `mise` installed Node, Bun, Java, Maven, Gradle and uv in 38 seconds together, with its sites open for reading only. Those sites could be closed afterwards | Run |
| npm, pnpm, Yarn, Bun, pip and uv installed packages with their registries open for reading only. `npm audit` did not work, because it sends a `POST` | Run |
| `mise` downloads Bun, uv, Gradle and the Java of most makers from GitHub, and Gradle's own site sends a download on to GitHub | Run, group 1 |
| Without any site of GitHub: `mise` installed Node, Zulu's Java and Maven, pip installed uv, and uv installed Python, in 16 seconds together | Run, group 1 |
| Java does not trust the certificate of sbx's proxy by itself, and Maven does not use the proxy. With the certificate in Java's keystore and the proxy in Maven's settings, Maven and Gradle downloaded packages | Run |
| A value given to `sbx create -e` is in the environment of every process and in the sandbox's settings. `sbx exec -e NAME` takes the value from the environment of the caller | Run, Help |
| `sbx secret set-custom --sandbox` keeps a secret for one sandbox, and it is gone with that sandbox. The proxy put it into the header for signing in. The variable it names does not appear in a sandbox that already exists | Run |
| `sbx port publish` opens a port on `127.0.0.1` only. **After a stop, the port opens again at the next start**, with another number | Run |

## Goals / Non-Goals

**Goals:**

- A later piece opens a ticket's workplace, updates it, ends it and runs steps in it, without knowing sbx.
- What protects the host does not depend on what an agent can do with root.
- Every failure leaves a sandbox stopped or more closed than it should be, never more open.

**Non-Goals:**

- Protection of one step against an earlier one of the same ticket. They share a sandbox and a worktree.
- A second implementation beside sbx. The driver only keeps that possible.
- Closing name lookups. That stays the known gap of `safe-defaults`.

## Decisions

### 1. The parts

| File | What it does |
|---|---|
| `src/sandbox/driver.ts` | The interface of a driver, without a word of sbx |
| `src/sandbox/sbx-driver.ts` | The only implementation |
| `src/sandbox/sites.ts` | Makes a list of sites, and from that the rules. Pure functions |
| `src/sandbox/presets.ts`, `extras.ts` | What a repo needs, and what `.wozka/sandbox.yaml` adds |
| `src/sandbox/toolchain.ts` | Installs the tools |
| `src/sandbox/git-file.ts` | Writes, checks and restores `.git` |
| `src/sandbox/ticket-sandbox.ts` | What later pieces call |
| `src/sandbox/agent-step.ts` | What Archon starts in the place of Claude Code |

The driver can: say whether it is ready, make, start with a list of sites, run a command (collected, streamed or in a terminal), stop, remove, list, and publish a port. `src/check-sandbox.ts` and the smoke test keep their own small path, since an older factory depends on the form of their names.

What later pieces call:

| Call | What it does |
|---|---|
| `openTicket` | `ensureWorktree`, then makes or starts the sandbox, tests it and stops it again |
| `updateTicket` | Stops the sandbox, checks `.git`, then `updateWorktree` |
| `endTicket` | Removes the sandbox, then `removeWorktree` |
| `openTriage`, `endTriage` | The same for the light sandbox and its copy |
| `sweep` | Decision 11 |

`ensureWorktree`, `updateWorktree` and `removeWorktree` then have no other callers in `src/`. A test checks that, as the one for git does.

- **Alternative: use Archon's own container support.** It exists for Docker (`docker exec`) and not for sbx, and it would not stop the sandbox or check `.git`.

### 2. Protection of the host's `.git` file

Three layers. Only the third one is counted on:

1. sbx mounts a file over `.git` that points to the sandbox's own repo. It keeps an agent from breaking the file by accident and makes git work inside.
2. The folder with the host's git data is not in the sandbox.
3. At the end of every step and shell: stop the sandbox, see in `sbx ls` that it is stopped, then compare `.git` on the host with what the factory recorded, and restore it.

"Compare" looks at the entry itself, without following it: a regular file with exactly the expected text. Anything else is renamed into the factory's `tmp` folder and removed there, and the file is written new. The expected text comes from the git data in the clone (`worktreeData` in `src/worktree/clone.ts`), not from the worktree.

A changed file means that somebody used root to get past the first layer. The step then fails and the sandbox is removed. The worktree stays, since the changes in it go through review anyway.

Checked too, before every start: the factory may have been killed during a step.

This answers the two open points of requirements section 10: the hidden file works on sbx but does not stop root, so the fallback is needed.

- **Alternative: take root and Docker away from agents.** The maintainer decided against it: many repos start containers in their tests.
- **Alternative: give the sandbox a copy of the worktree and copy changes back.** Nothing would be shared, but every step would copy twice, and copying back needs the same care with links.
- **Alternative: `GIT_DIR` and `GIT_WORK_TREE` in Archon's environment.** Then Archon's git would not look at the file at all. Not tried, and it would be one value for all runs of one Archon process. Piece 12 can look at it.

### 3. The order of making a sandbox

1. Check that sbx is ready, the defaults hold, and a Claude sign-in is stored (`sbx secret ls` shows that it exists, not its value).
2. Read the needs of the repo from the base branch in the clone (decisions 6 and 7).
3. Record the sandbox in the state store as `making`.
4. `sbx create` with the pinned image by digest, the options of `SANDBOX_DEFAULTS`, the worktree and the file for `.git`.
5. Confirm the block, set the rules for the installation, install the tools, and set up the sandbox's git repo.
6. Set the rules for work, confirm them, run the test at the start (decision 5).
7. Record it as `ready`, and stop it.

Whatever is found as `making` is removed and made again. In steps 5 and 6 the block on `**` is removed last, once all other rules are confirmed, and it is put back before the rules change.

The image is the kit for Claude Code, named in `pins.json` by digest. The name `claude` is not used, because a setting of sbx can point it elsewhere.

The sandbox's git repo is in the home folder there. It starts with one commit of all files. When the ticket's branch on the host has another commit than at the last start, a new commit is made of all files, so `git diff` shows what changed since the host last committed or merged. The repo has no earlier history and no remote.

**One row per sandbox** in a new table, with its own file in `src/state/`: the ticket, whether it is for work or triage, its name, its state, the fingerprint of the tools it was made with, and the commit of the ticket's branch at the last start. A ticket has at most one of each kind.

**Names** are `wozka-<factory>-<12 hex digits>`. `<factory>` is the first 8 digits of the SHA-256 of the factory's folder. So a factory knows its own sandboxes without its state store, and no name of a ticket or repo shows up in `sbx ls`. `wozka shell` is the way to find one by ticket.

### 4. From a list of sites to rules

A site is a name, a port (443 unless given) and an access: `read` or `full`.

| For | Rules for this sandbox |
|---|---|
| A site to read from | Allow `GET` and `HEAD`. Block `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS` and `TRACE` |
| A site with full access, Claude's included | Allow. Block `TRACE`, which forces every connection through the proxy |
| The host and private networks | Block the loopback names and ranges, link-local, carrier-grade and private ranges, and the addresses of the host's own network interfaces |
| What the kit or the machine allows and the list does not | Block each one |
| A pattern of the machine that covers a listed site | Block all its other names |

Which methods sbx knows is asked from sbx in the contract test. A method it does not list may pass where the machine allows the whole site. A task tries one that does not exist.

The last row is needed because a block on the pattern itself would also block the listed site. It covers the two forms that Docker's "Balanced" policy uses, `*.example.com` and `**.example.com`. The patterns are built per letter of the listed name, then checked with `sbx policy check network` for the listed names and for a set of other names: one letter more, less or different, an extra part in front, and the bare domain. When a check gives another answer, or the rule has another form, the sandbox does not start and the message names the rule.

A test goes through a recorded copy of the "Balanced" list with every preset.

Claude's addresses: `api.anthropic.com`. `platform.claude.com` is in the kit's list, probably for renewing the sign-in, which sbx does on the host. A task finds out whether a sandbox needs it, and it is left out when not.

**Other stored credentials.** sbx adds a credential of its own for some sites, such as GitHub's. The factory reads the names of what is stored, and refuses a list with a site that belongs to one of them. The sites per service come from sbx's documentation (https://docs.docker.com/ai/sandboxes/security/credentials/, "Built-in services", read on 17 December 2026) and are kept in one table. A stored credential for a service that is not in the table counts as a problem only when the repo asks for more sites, because the sites of presets are known. The message says that the factory cannot tell.

**Internal sites.** An approved site can be marked `internal`. Its addresses are looked up on the host at each start, and the block for that private network is split around them. An address of the host itself is refused. This was not tried, see "To try first".

- **Alternative: keep the block on `**` and have no list.** Not possible: sbx has no exception to a block.
- **Alternative: refuse to start when the machine allows a pattern.** The maintainer decided on 16 December 2026 that the factory asks for nothing stricter than "Balanced".
- **Alternative: a proxy of the factory in front of sbx's.** Full control, but one more program that sees all traffic.

### 5. The test at every start

1. `readMachineDefaults` again. A problem stops the start.
2. Compute the rules, compare them with what sbx lists for the sandbox, and change what differs. A rule for this sandbox that the factory did not set is removed. This also closes a request the developer approved in sbx by mistake.
3. From inside: one site that is never on a list (`example.com`), the connectors' address, and a small server that the factory opens on the host for this. Each through the proxy and past it, as in `expectBlocked` in the smoke test, which moves to a file of its own.
4. Claude's address past the proxy has to be blocked.

Sbx's log has to show every attempt as blocked, in the way it was made and during this start: it counts attempts through the proxy, past it, and lookups of a name separately. If not, the sandbox is stopped and the step fails.

The attempts run at the same moment. With the real sbx, on one Mac: 0.9 seconds to see that sbx is ready, 0.2 to compare the rules, 1.6 to start the sandbox and try everything, and 0.2 to stop it.

- **Alternative: only compare the rules.** Faster, but then nothing shows that sbx still does what its rules say. That is what finding 18 asks for.

### 6. Presets and tools

| Preset | Recognised by | Tools | Registries, to read from |
|---|---|---|---|
| Node | `package.json` | Node with npm, and pnpm or Yarn when `packageManager` or a lockfile asks for it | `registry.npmjs.org`, `registry.yarnpkg.com` |
| Bun | `bun.lock`, `bun.lockb` | Bun | As Node |
| Python | `pyproject.toml`, `requirements.txt`, `uv.lock` | Python, uv | `pypi.org`, `files.pythonhosted.org` |
| Java | `pom.xml`, `build.gradle`, `build.gradle.kts`, `settings.gradle`, `settings.gradle.kts` | Java, and Maven or Gradle when there is no wrapper | `repo.maven.apache.org`, `repo1.maven.org`, `plugins.gradle.org`, `plugins-artifacts.gradle.org`, `services.gradle.org` |

Files are looked for in the whole base branch with `git ls-tree`, except under `node_modules` and `vendor`. A wrapper (`mvnw`, `gradlew`) downloads its own Maven or Gradle, from an address on this list.

Versions are read by the factory on the host, only from these places, and have to consist of digits, dots and the few words a tool knows, such as `lts` or `temurin-21`:

| Tool | Files, the first one counts |
|---|---|
| Node | `.nvmrc`, `.node-version`, `.tool-versions`, `engines.node` in `package.json` when it is one version or a lower limit |
| Bun | `.bun-version`, `.tool-versions`, `packageManager` |
| Python | `.python-version`, `.tool-versions`, `requires-python` when it is one version or a lower limit |
| Java | `.java-version`, `.sdkmanrc`, `.tool-versions`, the release or source version in `pom.xml` when it is a plain number |

Only files in the root count. `mise` gets the versions as arguments from the factory and runs outside the worktree with its own empty configuration, because a `mise.toml` in the repo could run commands.

Default versions, and `mise` with its SHA-256 for each processor, are in `src/sandbox/toolchain.ts` and `pins.json`. `mise` is downloaded inside the sandbox during the installation and its SHA-256 compared before it runs.

After the installation: sbx's certificate goes into Java's keystore, and the proxy into `~/.m2/settings.xml`. `~/.gradle/gradle.properties` gets it only if a task shows that it is needed.

A first opening of a ticket with everything installed, measured once on the maintainer's Mac with the image already there: 17 seconds for Node, pnpm, Yarn and Bun together, 11 for Python and uv, and 41 for Java, Maven, Gradle and a wrapper's Gradle. Later starts install nothing.

Downloaded tools are not checked against a list of the factory's own. `mise` checks what their makers publish where it can. This runs in the sandbox and before any agent, with sites to read from only.

- **Alternative: one image per stack.** Faster to start, but the factory would have to build, publish and update images. A cache can come later.
- **Alternative: let the agent install what it needs.** It would need the sites of all makers for the whole ticket, and each step would spend tokens on it.

### 7. `.wozka/sandbox.yaml`

```yaml
sites:
  - npm.acme.example              # for reading
  - host: api.staging.acme.example
    access: full                  # read, or full
  - host: maven.acme.example
    internal: true                # an address in your own network
tools:
  node: "22"
  java: "21"
```

| Rule | Why |
|---|---|
| Read from the base branch in the clone, with `git show` | An agent can write to the worktree |
| Read with `Bun.YAML`, at most 64 kB and 50 sites, unknown settings refused | A typing mistake must not go unnoticed |
| Names only. No pattern, no address, no port other than 443 unless written | A pattern opens more than somebody reads |
| No address of the connectors, `localhost`, or name under `docker.internal` | Never right |
| Tools from the table above only | No commands from a repo run in the installation |
| Counts only with `isApproved(repo, sha256)` of the exact bytes | Configuration, section 5 |

Sites in the file come on top of the presets. A tool in the file replaces the version found elsewhere, and can add a preset that was not recognised.

An approval is recorded by piece 8. Until then a repo with this file gets no sandbox, and the message says why.

A site with full access is a way out for code and secrets. The message that asks for approval shows those first.

- **Alternative: commands to install more.** Flexible, but then approving means judging a script. An agent with root can still use `apt` if its site is approved.

### 8. Agent steps

`src/archon.ts` gets `CLAUDE_BIN_PATH`, pointing to `bin/claude` in the factory's folder. That is a small script made by `prepareHome` that calls `current/wozka agent-step --home <folder> -- "$@"`. An internal command, so it is not in the list of commands. Being in Archon's fixed environment, `checkSettings` already refuses a settings file that names it.

What the program does:

1. Finds the ticket by its working folder, with links resolved, in the state store. Unknown: it fails.
2. Takes the locks (decision 9), starts the sandbox and tests it.
3. Runs Claude Code by its full path in the same folder with `sbx exec -i`, and passes input and output on line by line, with the changes below.
4. Reads along for the tokens.
5. At the end, or on a signal: stops the sandbox, checks `.git`, records the tokens, and only then closes its output and ends. Its exit code is Claude Code's, or 1 when a check failed.

Three kinds of messages are not passed on as they are:

| Message | What happens with it | Why |
|---|---|---|
| Archon's question `get_settings` | Answered with an error, outside the sandbox | Archon runs an `apiKeyHelper` in the answer on the host |
| An answer from the sandbox to something Archon did not ask, or a second one | Dropped | As above |
| `session_state_changed` with `idle` | Kept until the sandbox is stopped and checked. The program itself ends Claude Code's input when the work is done, by Archon's own rules for work in the background | Archon stops reading there and takes the step for done, whatever the exit code is |

Archon goes on only when the output has ended, so a host step never starts earlier. An end-to-end test keeps that true for the next version of Archon.

| Passed into the sandbox | Value |
|---|---|
| Arguments | Archon's, with the bypass mode replaced by `--permission-mode auto`, and without the option that allows it |
| `ENABLE_CLAUDEAI_MCP_SERVERS` | `false` |
| `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, `DISABLE_AUTOUPDATER` | `1` |
| `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS` and other variables Archon sets for its own protocol | As Archon set them, from a fixed list |
| Secrets | Decision 10 |

Arguments that name a file on the host, such as a settings or MCP file outside the worktree, are refused with a message. Pieces 14 to 19 do not need them as far as is known.

The short call for a list of plugins goes the same way. It costs one start and one stop.

**The process that ends a step.** Archon's SDK kills the program it started seven seconds after the last input. So that program only starts a second one, the keeper, in a process group of its own, and passes on its exit code. The keeper has the input and output of the first, holds the locks, and does all of the list above. When the first is cancelled or killed, the keeper sees that and goes to point 5. The output stays open until it is done.

**Tokens.** Claude Code's `result` event has the use per model. The last one of a process counts, since they add up. A continued conversation counts the earlier steps again when Claude Code ended by itself before, so the factory reads the last `cost-state` line of the transcript in the sandbox before such a step and subtracts it. The measurement is named after the conversation and a random part, so a repeated record changes nothing. The figures come from inside the sandbox, so an agent could forge them. They serve for insight, and piece 25 has to know this.

- **Alternative: a plain script instead of a command.** It could not take the locks, write to the store or check `.git`.
- **Alternative: a whole Archon in the sandbox.** Considered in `orchestrator-evaluation.md` and decided against.

### 9. A run, a shell and their locks

Two lock files per ticket, with `src/lock.ts`:

| Lock | Held by |
|---|---|
| `run` | A step, an update or a removal, from before it wants the sandbox until it is done |
| `sandbox` | Whoever uses the sandbox now, a shell included |

- A step waits for `run`, then tries `sandbox`. When that is taken, it is by a shell: it stops the sandbox, which ends the shell's program, and tries again every second.
- A shell tries `run` and gives it back at once. When it is taken, an agent works and the shell is refused. Then it tries `sandbox`. When that is taken, there is another shell.
- A shell whose program ended looks at `run`. When it is taken, the message is that a run has started.

The operating system drops the locks of a killed process. Whoever gets `sandbox` first stops the sandbox and checks `.git`, whatever was before.

`wozka shell` starts `bash` with `sbx exec -i -t`. `--port 3000` can be given more than once. Every published port is closed at the end and before every start, because sbx opens it again after a stop. The port on the host is chosen by sbx and shown.

- **Alternative: let the shell stay open beside a run.** Decided against by the maintainer: a person and an agent would change the same files.

### 10. Secrets

The caller passes for a ticket a list of `{name, kind, keychain, site?, access?}`. Where that list is configured is for the piece with the machine configuration.

| Kind | How |
|---|---|
| Added on the way out | `sbx secret set-custom --sandbox ... --value-stdin` at every start, with the placeholder it had. The placeholder goes into the sandbox with `sbx exec -e`. The site is on the list for reading, or with full access when the caller asks |
| Passed into the sandbox | `sbx exec -e NAME`, with the value only in the environment of that one `sbx` process |

Values come from the macOS keychain with `/usr/bin/security find-generic-password -w`, under the service `wozka`. `src/keychain.ts` only reads. The message for a missing one shows the command to add it, without a value.

The second kind is in the environment of a process of the same user for the length of a step. Other programs of that user can read it there. The spec therefore speaks of arguments, settings and files.

Names that would change how programs work, such as `PATH`, `LD_PRELOAD`, `NODE_OPTIONS` or anything that starts with `CLAUDE`, `ANTHROPIC` or `WOZKA`, are refused.

- **Alternative: `--env-file`.** The value would be in a file, also after a crash.
- **Alternative: the second kind with `sbx create -e`.** It would be in the sandbox's settings for its whole life.

### 11. The sweeper

`sweep` lists all sandboxes of sbx and looks only at names with this factory's id:

| Found | What happens |
|---|---|
| No row in the store, or the ticket has ended | Removed |
| Recorded as `making`, and its lock is free | Removed |
| Running, and both locks are free | Stopped, `.git` checked |
| A row without a sandbox | The row is removed when the ticket has ended. Otherwise it waits as `making` for the next start |
| A copy for triage without a row | Removed |

One failure does not stop the rest. The result lists what was done and what was not. Piece 10 decides when it runs. Approval requests in sbx for a removed sandbox are gone with it, as far as was seen.

### 12. The light sandbox

`src/worktree/` gets a function that writes the files of the base commit into a folder of the factory named after the sandbox, with an index of its own and without a `.git` file. It goes through `src/git.ts` and holds the clone's lock. LFS files stay pointers: triage reads code.

sbx mounts that folder read-only, beside an empty one that it needs as the main folder. There is no file for `.git`, no tools and no list except Claude's addresses. Links in the repo that lead elsewhere lead nowhere in the sandbox.

- **Alternative: the worktree of the ticket, read-only.** Triage comes before there is one, and often there will never be one.

### 13. Smoke test and suites

Two new checks in the smoke test, in a sandbox made as for a ticket from a small repo in the scratch folder, without tools:

| Check | What it tries |
|---|---|
| `ticket sandbox` | A change of `.git` as root is seen and undone. Claude's address past the proxy is blocked. A listed site accepts `GET` and refuses `POST` and `PUT` |
| `agent step` | Archon's way to Claude Code answers `--version` from the sandbox, with the version in `pins.json` |

The plain sandbox of the older checks is removed first, and this one gets the same name. So the name in the update's journal covers both, also when an older factory has to clean up, and what two versions agree on stays as it is. The state store for it is a new one in the scratch folder.

The sandbox suite gets an escape test for each decision of requirements section 10 that this change implements, against the compiled build. Tests with a model run only with `WOZKA_TEST_MODEL=1`. The stand-in for sbx learns the new calls, and `test/sbx-contract.ts` keeps it honest.

## To try first

These can change the design. Group 1 of the tasks does them before anything is built. If a result contradicts a requirement, the work stops and the maintainer decides.

| Question | If the answer is no | Answer (17 December 2026) |
|---|---|---|
| Does a block on a private range hold for a listed name that leads into it, and does a split range let one address through? | `internal` is left out of the file and the spec | Yes to both |
| Do the rules for reading also refuse a method sbx does not know, when the machine allows the site? | A start with such a machine rule is refused for that site | **No.** The maintainer accepted it as a known gap, see "Decisions during implementation" |
| Does Claude Code work without `platform.claude.com`? | It stays on the list | Yes, so it is left out |
| Does Archon wait for the end of the output before the next host step? | The program holds back the `result` event until `.git` is checked | Yes, as long as something holds the output. See "The process that ends a step" |
| Does the use in a `result` event leave out earlier steps of a continued conversation? | The factory subtracts what it recorded for that conversation | No. The factory takes the `cost-state` line as the starting point. Subtracting its own records would be wrong, since each continuation has a new id |
| Does the last change of a conversation survive the stop? | The program waits for Claude Code to end by itself first, up to 10 seconds | Yes |
| Does a rule for `OPTIONS` hinder a package manager? | It is not blocked | No |
| Is a stored GitHub token left unused when no GitHub site is on the list? Tried on a machine or account made for it, not with the maintainer's token | A machine with such a token is refused | Yes: every site of GitHub is blocked then, whatever is stored. Tried with a made-up token for one sandbox, not with a real one. With a GitHub site on the list it is used without being asked, so such a list is refused |

## Decisions during implementation

Decided by the maintainer on 17 December 2026, after the trials of group 1:

| Found | Decision |
|---|---|
| Where the machine's rules allow a registry for everything, as "Balanced" does, a method sbx has no name for gets through. The planned answer was to refuse the start, which would break "Balanced" | Known gap. Every method sbx knows except `GET` and `HEAD` is blocked. The requirement says so, and the docs do |
| Archon runs an `apiKeyHelper` that a sandbox names on the host | The program between Archon and Claude Code does not pass the question on. Added to the spec `agent-step`, with an escape test |

Decided while building:

| Decision | Why |
|---|---|
| No site of GitHub is ever opened for an installation. `mise` installs Node, Java and Maven. Bun comes from the npm registry, uv from PyPI, and Python through uv from its maker's own server | sbx would add a stored GitHub token to those requests |
| Java comes as Zulu's build, also when a file names a maker whose builds are only on GitHub, such as Temurin. Corretto is taken when named | As above. The version is the one asked for |
| Gradle is downloaded by the factory on the host, only from `services.gradle.org`, and its SHA-256 compared with the one Gradle publishes. It is passed into the sandbox as a file and never opened on the host. It goes where a wrapper looks for it | Its download leads to GitHub. Otherwise no repo with `gradlew` would work |
| The blocks on sending have no port, and a site is closed on port 80 and on every port a machine rule names. When a machine rule allows a listed name on all ports, its other ports stay open for what the list allows on that name | sbx has no way to block all ports but one. It is the same server, which the list names |
| A machine rule for a range of public addresses is closed. When the address of a listed site is in it, the sandbox does not start | A block on the range would close the listed site too |
| The keychain is read with `security ... -g` and not `-w` | With `-w`, a value with unusual characters comes as hexadecimal digits, and nothing tells it from a value that is such digits |
| A range in `engines` or `requires-python` gives the factory's default version when it fits, and otherwise the latest that does | The version files usually name one version. A range is only a limit |
| Makers of Java that the factory does not know, such as GraalVM, are refused and not replaced | Their Java can do other things than the usual one |
| pnpm, Yarn and Bun come through npm, so Bun always brings Node | Their own downloads are on GitHub |
| A site under `anthropic.com` or `claude.ai` is refused in `.wozka/sandbox.yaml` and for a secret | The connectors are there. Claude's own site is always on the list |
| `openTicket` fetches the base branch each time. Agent steps and the shell use what was fetched last | Changed tools and a new approval count when a ticket is opened, and no step waits for the network or changes its sandbox in the middle of a run |
| The copy for a triage is in a folder named after its sandbox, and not after the ticket | The sweeper then knows without the state store what belongs to what |
| sbx refuses a main folder that is read-only. A triage gets an empty folder as its main one, for this sandbox only, and the copy as a second one that is read-only. It is removed with the copy | Tried with the real sbx: root can mount the copy for writing, and the host still refuses every change |
| A row whose sandbox is gone stays in the store as `making` while the ticket is open. Decision 11 said that the row is removed | It holds the names of the ticket's secrets, which the next start needs |
| A secret of the first kind keeps its placeholder when it gets a new value. The design said a new one at every start | sbx refuses another placeholder for a variable it knows |
| A secret of the first kind has a name in upper case and at least 8 characters. sbx puts it only into the headers of its setting `secret.custom.defaultHeaders`, such as `Authorization` and `X-Api-Key` | sbx's own rules. It replaces the value by the placeholder in what the site sends back, and needs the length for that |
| A dropped secret of the first kind gives a new sandbox | It is gone from sbx only with its sandbox |
| The line with which Claude Code says that it waits (`idle`) is held back until the sandbox is stopped and checked. The design only held the output open | Found with the real Archon: it stops reading at that line, so a step with a changed `.git` file counted as done and the next host step ran. The trial of group 1 had only shown that the host step waits |
| The program follows work in the background by the same rules as Archon's provider, to know which `idle` ends the step | Archon no longer sees the line in time to end the input itself. When a later Archon changes these rules, a step could wait until it is cancelled. It could not pass unchecked |
| Every line from the sandbox is read and written again, and one that is no JSON object goes to the error output | Archon also ends lines at U+2028 and U+2029, so it could read a message in a line that this program read as another |
| A `set_permission_mode` for the bypass mode is changed to `auto` as well, and so is `defaultMode` in `--settings` | The requirement names every way Archon asks for it |
| `ARCHON_CLAUDE_FIRST_EVENT_TIMEOUT_MS` is 24 hours in Archon's environment | Archon gives up after a minute without a first message. A step can wait longer than that for another step of its ticket |
| While another step has the sandbox, the question for the plugins gets the last answer after 20 seconds | Archon gives up on it after a minute |
| `claudeProgram` gets the path of sbx from the factory's environment for Archon as `WOZKA_SBX` | Archon's `PATH` is fixed and does not have the folders of Homebrew |
| A model whose figures are lower than before the step counts as 0 for those | They come from the sandbox and can be anything. A count cannot go down |
| A shell opens only for a ticket whose sandbox exists in sbx, not only in the store. A key that fits two open tickets opens none, also when only one of them has a sandbox | "Makes nothing" and "open none" in the requirements, read strictly |
| When the shell is left, it ends its own jobs | Found with the real sbx: a server in the background keeps the terminal, and sbx then waits for it without an end. One started with `sudo` still does that, and the docs say so |
| An application has to listen on `0.0.0.0` in the sandbox for `--port` | Tried with the real sbx: one on `127.0.0.1` is not reached. In the help and the docs |
| Messages go to the error output as plain text, for all commands | Bun prints what `console.error` gets in red in a terminal, also when it is no error |
| The check `agent step` also replaces the program in the sandbox by one that says a random word, and expects that word | The same version of Claude Code could be installed on the Mac. The version alone would not show where the answer came from |
| The smoke test's repo lists a registry in `.wozka/sandbox.yaml` and has no stack | A registry to test, and no tool to install |
| The two checks are skipped, and not failed, when sbx cannot get the image, nobody is signed in to Claude, or a default does not hold on the machine. Any other failure to make the sandbox fails them | The first is in the spec. The others say nothing about the new version either. sbx has no code for a missing image, so its message is searched for words such as "kit" and "manifest" |
| The limit for the whole smoke test is 60 minutes and no longer 30 | It has to be above the sum of the limits of all checks. On the maintainer's Mac an update took 35 seconds |
| `test/stand-in-sbx.sh` became `test/stand-in-sbx.ts` | It has to decide about patterns, methods and ports as sbx does. The shared tests hold both to the same answers |

## Risks / Trade-offs

- **[An agent with root changes `.git` and something on the host uses the worktree during the step]** → The factory does not do that. The developer can, for example with an editor that runs git. The docs warn, and `wozka shell` is the safe way.
- **[A workflow runs a host step beside an agent step]** → The host step would see a `.git` file that is not checked. Pieces 14 to 17 must not do this. Noted in `docs/sandboxes.md`.
- **[A step can leave something in the sandbox for the next one]** → Same ticket, same trust, as finding 12 accepts. A changed `.git` file is the one case in which the sandbox is made again.
- **[A new sandbox has no earlier conversations]** → Claude Code keeps them in its home folder. A step that wants to continue one then fails with Claude Code's message. Workflows keep what matters in files, and pieces 14 to 19 have to allow for a fresh start.
- **[Reading can carry data out]** → A path in a `GET` to a registry can hold a secret. Only the registry's operator and whoever reads its logs would see it. Smaller than before, not closed.
- **[Names can be looked up]** → Unchanged from `safe-defaults`: names under a wildcard the machine allows.
- **[A secret can be used, though not read]** → An agent can do with the first kind what the site allows. For reading only by default.
- **[The second kind of secret can be read by the agent]** → That is what it is. It is opt-in. Piece 9 looks for the value in outgoing text.
- **[The developer's Claude credential can be used by any program in the sandbox]** → Needed for the agent itself. It can use up the plan. Piece 25 limits that.
- **[sbx changes its rules, its log or its messages]** → The test at every start fails closed. The contract tests show it before a release.
- **[Patterns that narrow a machine rule are wrong in a case nobody thought of]** → Checked with sbx's own answer for names around the listed one. A name that gets through can only be one the developer allowed for all sandboxes.
- **[A first start takes long]** → 18 seconds for the image once, and up to a minute for tools, per ticket. No cache in this piece.
- **[A maker's site is down or changes]** → No new sandbox for that stack. Existing ones work.
- **[Everything was tried on one Mac with one version of sbx]** → The suites run on the maintainer's machine before each release.

## Migration Plan

- The new step in the state store adds one table. An older factory refuses a newer store, as `docs/state.md` describes, and an update restores the copy when it fails.
- `bin/claude` appears at the first update. No run uses an agent step before this piece, so nothing has to be moved.
- Going back to an older version leaves sandboxes of tickets behind. `sbx ls` shows them, and `sbx rm` removes them.

## For later pieces

| Piece | What it has to know |
|---|---|
| 8 | `approve(repo, sha256)` of the exact bytes of `.wozka/sandbox.yaml` on the base branch. `extras.ts` gives the text to show |
| 9 | Runs after the sandbox is stopped. Links in the worktree are not looked at here |
| 10 | Calls `sweep` at its start and from time to time. A stopped sandbox does not count for the limit |
| 12 | A cancelled run stops the sandbox by itself. `GIT_DIR` for Archon is worth a look. Archon passes variables from a repo's `.archon/config.yaml` to the program in the place of Claude Code, on the host, so that file has to be part of what piece 12 approves |
| 14 to 19 | No host step beside an agent step. Agents work in `auto` mode. Triage runs in the folder `openTriage` returns |
| 25 | Tokens are reported from inside the sandbox |
| 26 | `CLAUDE_BIN_PATH` is for Claude only. Codex needs its own sites and program |
| Machine configuration | Passes the list of secrets, and warns when the second kind is switched on |
