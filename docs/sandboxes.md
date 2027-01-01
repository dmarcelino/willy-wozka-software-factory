# Sandboxes

Each ticket gets its own sandbox next to its [worktree](worktrees.md). Agents, builds and tests of a ticket run in it, and Archon stays on your machine. The code is in `src/sandbox/`. sbx is the only thing that can isolate them today, and only `src/sandbox/sbx-driver.ts` knows about it.

Of the commands, `wozka shell` and `wozka approve` use them. Runs use them through the [engine](engine.md), which `wozka watch` uses. What leaves your machine for GitHub is described in [github.md](github.md).

## The life of a sandbox

| Call in `ticket-sandbox.ts` | Does |
|---|---|
| `duringRun` | Opens the ticket with `openTicket` and lets you run Archon in it. Until that has ended, there is no other run of the ticket and no shell. Every run belongs in it |
| `openTicket` | Returns the worktree, and makes the worktree and the sandbox when they are missing. Also finishes or undoes what was interrupted |
| `updateTicket` | Stops the sandbox and merges the base branch into the ticket's branch |
| `endTicket` | Removes the sandbox, and then the worktree with everything that was not pushed |
| `duringTriage` | The same as `duringRun` for a triage: opens it with `openTriage`, lets you run Archon in its copy, and stops the sandbox before you read the answer. The engine uses it |
| `openTriage`, `endTriage` | The same as `openTicket` and `endTicket` for a triage: a light sandbox with a copy of the base branch that it can only read, and its input and answer folders ([A triage](#a-triage)). No tools and no secrets |
| `withWork` | Lets a step on your machine use the worktree while nothing runs in the sandbox. For the steps in [github.md](github.md) |
| `sweep` | Removes what belongs to no open ticket, and stops what nobody uses. For the start of the factory, and from time to time |

Between two steps the sandbox is stopped. A step starts it, tests it, runs, and stops it again. What was installed and the conversations of Claude Code and Codex stay. The sandbox is made again when the repo asks for other tools, when a run is the first with a step for [Codex](#codex-in-a-sandbox), when a secret for a site is dropped, and when an agent changed the `.git` file.

Runs start only through the [engine](engine.md), which runs Archon in `duringRun`. It also says how a run ends and what a workflow may use.

What a caller has to do:

- **No host step beside an agent step.** A host step after an agent step finds the sandbox stopped and the `.git` file checked. One that runs at the same time does not. The factory's own [steps for GitHub](#steps-for-github) wait for an agent step, but a workflow should not count on that.
- **Start runs through the engine.** It runs Archon inside `duringRun` with `--cwd <folder> --no-worktree` and the folder `duringRun` gives, names the workflows with `--workflow-source`, never uses `--detach`, and checks every workflow: [engine.md](engine.md#what-a-workflow-may-use). A triage runs inside `duringTriage`, in the copy that `openTriage` makes.
- **Show a `NotApproved` to the developer.** Its text says what to do. `JSON.stringify` gives the same as data. After `updateTicket` it does not undo the merge, so run the tests again.
- **Do not count on an earlier conversation.** It is gone when the sandbox was made again. Keep what matters in files.
- **Commit before `updateTicket`**, as for `updateWorktree`.
- **Treat the files in the worktree as an agent's**: [worktrees.md](worktrees.md), "Look at a worktree safely".

## A triage

A triage's sandbox reaches three folders of the factory, each at the same path as on your machine:

| Folder | In it | The sandbox |
|---|---|---|
| `code` | A copy of the base branch, without `.git`. With several repos to choose from, a folder `<owner>--<name>` with such a copy for each. In a superproject, the latest base commit of each listed submodule in its folder | Can only read it, also as root. The folder Archon runs in |
| `input` | What the factory gives the triage, such as `triage.json` | Can only read it, also as root |
| `answer` | What the agent answers | Can write to it. The factory empties it before each triage, with the sandbox stopped |

An agent finds them as `../input/` and `../answer/` from the copy. A triage sandbox is used again only for the same repos at the same commits, and one made by a version before these folders is made again at the next triage. Tests: `sandbox/ticket.test.ts`, "a triage cannot write to its copy" and "escape: a triage cannot write to its input"; `test/ticket-sandbox-triage.test.ts`, "triage".

## What a repo may do on your machine

Archon reads the `.archon/` folder of a repo, and what is in it can start programs on your machine, outside the sandbox. An agent can write there too. So nothing starts unless you approved exactly the files that are there:

| When | Where the factory looks |
|---|---|
| Before a run | The base branch and the worktree, with files that are not committed or that git ignores. Also `.wozka/sandbox.yaml` on the base branch |
| Before a triage | The base branch, of each repo when there are several |
| After each agent step, after a merge of the base branch, and at the end of a run | The worktree |

In a [superproject](superprojects.md#the-sandbox), only its own `.archon/` counts: Archon does not read that of a submodule, so it needs no approval. The `.wozka/sandbox.yaml` of each listed submodule does need one, for its own repo.

A repo without `.archon/` needs no approval. The same files need only one, wherever they are, and an approval stays when you give another. Every file counts with its name, its content and whether it can be run. The code is in `src/guard/`.

Some things cannot be approved: `.archon` as a link or in another spelling such as `.Archon`, a link, a submodule or a pipe in it, a name that git keeps for itself, and more than 1,000 files or 10 MB. Put plain files in their place. To change the files of a ticket, use [`wozka shell`](#wozka-shell).

### Approve it

```bash
wozka approve github.com/acme/webshop
```

shows the files on the default branch, or what changed in them since your last approval, and asks. Only `yes` approves, typed after the question, and only what was shown: when the files change while you read, the next run asks again. A refusal names the command you need.

- `--base` names another branch.
- `wozka approve 12` is for a ticket. It also shows what is in its worktree, for example when the ticket is about the repo's workflows. It does not interrupt a run or a shell. The `.wozka/sandbox.yaml` in a worktree never counts, so it is not shown.
- **An approval counts for the whole repo**, also one you gave for a ticket: the same files are allowed in every ticket.
- Characters that could mislead you, such as codes for the terminal, are shown as a code like `\u{1b}`. A file that is not text is only named, with its size and SHA-256.
- `wozka approvals` lists what you approved, and `wozka revoke github.com/acme/webshop` takes all of it back for a repo. A run that is active then ends at its next check.

What you approved is kept in the factory's clone of the repo, to show you later what changed. When the clone is gone, everything is shown again.

The command needs a terminal, and no option skips the question. That makes it harder for a program to approve in your place, but not impossible: one that runs as you, outside a sandbox, can imitate a terminal or change the factory's files.

**What is not checked:** files elsewhere in the repo that an approved file starts. When you approve a workflow that runs `npm test` on your machine, an agent can change what that does.

## What a program in it can reach

| | |
|---|---|
| Files of this machine | The worktree, and nothing else. The `.git` file of the worktree is replaced by one for a git repo inside the sandbox, so `git status` and `git diff` work there. It has the files of the branch as one commit, and not the history. In a [superproject](superprojects.md#the-sandbox) the same holds for the `.git` file of each listed submodule |
| Sites, for everything | The provider of the agent that works in it, and not that of the other: [below](#the-provider-of-each-agent). For Claude Code `api.anthropic.com` |
| Sites, for reading | The registries of the stacks the repo uses, see below, and what `.wozka/sandbox.yaml` adds |
| During the installation of tools | The sites of their makers, for reading. No agent runs then |
| Not | Any other site or address, servers on your machine and in your network, the connectors of your claude.ai account, the rest of your ChatGPT account, your SSH agent and your skills. The same holds when your own sbx rules allow a site |

For reading means `GET` and `HEAD`. Publishing a package is blocked, and so is `npm audit`, because it sends the list of packages. `npm install` works, and only its audit is left out.

**Tested at every start**, before anything of the ticket runs. The step fails unless sbx's log shows that these attempts from inside were blocked, each through the proxy and past it. One that is in no log is made again, three times in all (`test/expect-blocked.test.ts`):

- a site that is not on the list
- the address of the claude.ai connectors
- a small server that the factory opens on your machine for this
- the address of the agent's own provider, only past the proxy. With a ChatGPT plan, another part of `chatgpt.com` in its place, both ways
- the addresses of the other providers, unless the repo's own approved list names one

A few attempts do not prove that nothing can get out. The other rules are read back from sbx and compared.

**What stays open:**

- An address that is read can carry data out: a secret can be part of a `GET` to a registry.
- A method that sbx has no name for gets through to a registry that your own sbx rules allow for everything, as sbx's policy "Balanced" does.
- Names can be looked up under a wildcard that your sbx rules allow: [README](../README.md#what-a-sandbox-can-reach).
- **What the provider itself fetches.** A model's provider can search the web or fetch a picture by its address when a request asks for it. A program in the sandbox can send such a request, and the address can carry data out. No rule for sites closes this way, for Claude's API or for OpenAI's. The factory's switches only keep Codex itself from web search ([below](#steps-of-codex)). This is from what the providers offer, and was not tried from a sandbox.
- With a ChatGPT plan, other spellings of the one open path of `chatgpt.com`: [below](#the-provider-of-each-agent).
- During a step, any program in the sandbox can use the account of the agent's provider for anything: your Claude plan, or in a step of Codex your ChatGPT plan or your API key. The figures for the tokens come from inside the sandbox.
- An agent has root in its sandbox, and can get past the replaced `.git` file. The factory therefore checks the real one after each step and before each start. When it was changed, it is restored, the step fails and the sandbox is removed. For a submodule an agent needs no root, because it can move the folder: [superprojects.md](superprojects.md#the-sandbox).

### The provider of each agent

| In the sandbox works | Open for everything | Your sign-in in sbx |
|---|---|---|
| Claude Code, also in a triage, and a `wozka shell` | `api.anthropic.com` | That to Claude |
| Codex, with `codex: chatgpt` | `chatgpt.com`, only `POST` to `/backend-api/codex/responses` | `openai`: your ChatGPT plan |
| Codex, with `codex: api-key` | `api.openai.com` | `openai`: your API key |

The registries of the repo, its approved sites and those of its secrets are open for either agent. Between two steps with another agent the list is changed while the sandbox is closed for everything, and then tested before the agent starts. A kill in the middle leaves neither both providers open nor more than the new list (`test/sbx-driver.test.ts`, "the list of each agent"; `test/ticket-codex.test.ts`, "Codex"; with the real sbx `sandbox/codex.test.ts`, "escape: the providers of the others are blocked during a step…").

**The sign-in stays outside.** sbx puts it into requests on their way out. A program in the sandbox finds only a placeholder, also with root, and a request with somebody else's key arrives with yours, or not at all. Tried with the real sbx and a made-up API key, which OpenAI refused (`sandbox/codex.test.ts`, "escape: with somebody else's key…" and "looking for the key inside…"). With the sign-in of a real ChatGPT plan it was not tried.

**Only one path of ChatGPT.** The rest of `chatgpt.com` is your account: its conversations, connectors and settings. So only the address that gives Codex its model is open, and every other path and method is blocked, also when your own sbx rules allow the whole site, as Docker's policy "Balanced" does. A repo cannot ask for the site (`test/sites.test.ts`, "Codex's one path of ChatGPT"; `test/sbx-driver.test.ts`, "escape: with a plan only the one path…"; `sandbox/codex.test.ts`, "escape: with a plan, no other part of ChatGPT can be asked for…").

**What stays open there: other spellings of that same path.** sbx compares paths without looking at upper and lower case, and reads some spellings as the same path. So these leave the sandbox too: the path in other letters, such as `/Backend-API/Codex/Responses`, with `//` or `/./` in it, with `%62` for a letter or `%2f` for a slash, and with a `/` or a question mark after it. No rule of sbx can close them and keep the path open. Three were tried at the real `chatgpt.com`, once and without a ChatGPT sign-in: `//` reached the same address, `%2f` got a redirect, and other letters got the public web page with an error. What they give with a sign-in is not known.

**Your sign-ins at other times.** sbx has one place, `openai`, for the plan and for the key, and could add it at `api.openai.com`, `openai.com` and `chatgpt.com`. So once you stored one, a repo whose approved list has one of the first two gets no sandbox any more: the error names the credential and the site. Without a stored one, such a repo can use `api.openai.com` with a key of its own (`test/sbx-driver.test.ts`, "escape: a key for OpenAI counts only where it is meant…").

## Agent steps

Archon starts `bin/claude` in the factory's folder in the place of Claude Code. That runs the real one in the sandbox whose worktree it was started in, and passes on what the two say. A Claude Code that you have installed is never started.

- Agents work in the mode `auto`, also when a workflow asks for the one that skips all permission checks. An organization can forbid that one.
- Of Archon's environment, only a fixed list of variables gets in. A file outside the worktree in the arguments, such as a settings file, makes the step fail.
- Two steps of one ticket take turns, whichever agents they are for.
- When a run is cancelled or Archon is killed, the sandbox is stopped. A call that was about to start the agent is ended first, or it would start the stopped sandbox again.
- The tokens are recorded per ticket, run and model.

**The Claude plan.** Before a step of a run, the factory asks Claude Code in the same sandbox how much of the plan is used, unless it did so in the last 5 minutes. A process of its own asks, in an empty folder, so no setting or hook of the repo takes part. It uses no model, and it gets no site, credential or variable that an agent's step does not have. A step that meets a limit is stopped, and Archon is not told: the engine ends the run, and it goes on later. What counts as a limit, and what the figures are worth, is in [usage.md](usage.md). A step that belongs to no run, as in the test of a new version, is not stopped. Tests: `test/plan-usage.test.ts`, `test/usage-steps.test.ts`, and with the real sbx `sandbox/agent-step.test.ts`, "the figures of the plan come back with their resets".

### Steps of Codex

A step with `provider: codex` runs [Codex](codex.md) in the same sandbox and the same folder, with the same checks before and after it, when your configuration has [`codex`](configuration.md#codex). Archon starts `bin/codex` in the factory's folder in the place of Codex. The factory always names that program to Archon, also when no step uses it: otherwise Archon looks for a Codex that you installed. Yours is never started, and its folder with your sign-in is not used. When Archon's own `.env` file names another program, the factory does not start Archon (`test/archon.test.ts`, "the Codex that Archon gets"; `e2e/real-archon.test.ts`, "which Codex Archon starts"; `test/codex-step.test.ts`, "the version is the release's…").

**Before a folder is named.** Archon starts Codex without saying for which ticket, and asks first whether somebody is signed in, also before a run. The factory answers that itself, and starts no sandbox for it. The first message that names a folder decides the ticket. Then the factory looks again whether `codex` is in your configuration, whether the workflow names a step for Codex, whether sbx has the sign-in, and whether the sandbox was made with Codex. If not, or when the folder is no ticket's worktree or that of a triage, the step fails and says why. A second folder in the same step ends it (`test/codex-step.test.ts`, "before the step" and "where Codex does not run"; `test/codex-talk.test.ts`, "another folder in the same step ends it").

**What passes.** The two speak in messages, one per line. An agent has root in the sandbox and can put another program in the place of Codex, so only messages on two lists pass, and the factory writes each again:

| From | Passes | Everything else |
|---|---|---|
| Archon | `config/read`, `mcpServerStatus/list`, `thread/start`, `thread/resume`, `thread/fork`, `turn/start`, `turn/steer` and `turn/interrupt`, each with the fields the factory knows | A request gets an error, any other message is left out |
| The sandbox | The answer to a question that Archon asked, once. And `error`, `item/started`, `item/completed`, `thread/tokenUsage/updated`, `mcpServer/startupStatus/updated`, `turn/started` and `turn/completed` | A request gets an error in the sandbox, any other message is left out |

- **No request from the sandbox reaches Archon.** Archon would carry out one of them, the call of a tool, on your machine.
- **No sign-in goes in.** A key or token that Archon sends on is refused, also inside the settings of a conversation. Of Archon's environment nothing gets in, only the variables of the sandbox itself.
- **A message of a later version** of Codex is left out, and the step goes on.

Tests: `test/codex-talk.test.ts`, "from Archon" and "from the sandbox"; `test/codex-step.test.ts`, "no request and no answer of the sandbox that is not for Archon"; and with the real Archon and scripts in the place of the agents `e2e/codex.test.ts`, "escape: a tool on the host". One test compares both lists with the source of the pinned Archon. It is skipped where there is no checkout of it.

**How Codex is started.** By its full path, and with switches that win over the repo's `.codex/config.toml` and the settings in the home folder of the sandbox. Codex' settings for a whole machine, in `/etc/codex`, win over the switches. So the factory removes them from the sandbox before each start, and does not start Codex when that fails:

- **Off:** web search, plugins, the connectors of ChatGPT, analytics, feedback and the check for updates. Requests of the real Codex then offered no web search, and sbx's log showed no attempt to reach another site. Without the switches the same settings file made Codex offer it (`sandbox/codex.test.ts`, "escape: a setting of the repo switches no web search on…", with a server in the place of the model). A file that an agent wrote with root did not switch it on for the next step either ("escape: a file of the sandbox, written with root…", with a control for `/etc/codex/managed_config.toml`; `test/codex-step.test.ts`, "escape: settings for the whole machine…"). This is about Codex itself: an agent with root can put another program in its place.
- **The worktree is a folder that it trusts.** In another, Codex leaves out `AGENTS.md`. So it also follows the settings in the ticket's own `.codex/`, and starts the servers named there, in the sandbox. On a pull request that the factory did not open these are [the base branch's](#instruction-files-of-a-pull-request). Archon switches off the servers that it finds in those settings (read in Archon's source, not tried).
- **It works without asking.** Its own sandbox and its questions are off, because nobody is there to answer. The ticket's sandbox is the boundary. Archon asks for exactly this, and any other mode is refused (`sandbox/codex.test.ts`, "runs commands and changes files without a question…"; `test/codex-talk.test.ts`, "a mode in which Codex would ask…").

**The end.** When Archon has the end of the work it closes the conversation. Codex gets up to 10 seconds to write it down, so that a later step can continue it. Then the sandbox is stopped and the `.git` file checked, and only after that does the step end for Archon. A changed `.git` file fails the step and removes the sandbox. After a cancel, or when Archon is killed, nothing in the sandbox runs any more when the step is reported as ended (`test/codex-step.test.ts`, "a step of Codex"; `e2e/codex.test.ts`, "a cancel during a step of Codex…").

What Codex writes beside its messages is shown to you as it is, but for OpenAI keys, of which only `sk-…` is left ("a sign-in that is not valid…"). The tokens and limits of Codex: [usage.md](usage.md#steps-of-codex).

### Instruction files of a pull request

On a pull request that the factory did not open ([pull-requests.md](pull-requests.md)), the branch is somebody else's. Its instruction files could tell an agent what to do, or start a hook in the sandbox. So during each agent step these files hold what the base branch holds:

- `AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md`, `CLAUDE.local.md` and `WOZKA.md`, in any folder;
- `.claude/`, `.codex/`, `.agents/` and `.mcp.json`, at the root.

The names count in any spelling, as the disk of a Mac takes `claude.md` for `CLAUDE.md`. All of them count for a step of Claude Code and for one of Codex, because a link in `.claude/skills/` can lead into `.agents/`. Where the base branch has none, there is none during the step.

- **When.** Before each agent step of the ticket, while its sandbox is stopped, the factory removes these files from the worktree and writes the base branch's versions, from the latest commit of the base branch it fetched. After the step, once the sandbox is stopped, it removes them again and writes the pull request's versions, from its own git. That covers every use of the sandbox by a step, also Archon's question about plugins, which reads `.claude/`.
- **Reviewed as a change.** The branch's changes to these files are in `.wozka/in/change.diff`, like any other change. An agent reads them there as data.
- **What an agent changes in them is not kept.** The factory names the files on standard error of the step, which `wozka watch` shows, and puts the pull request's versions back. A commit after the step holds none of the agent's changes to them, and none of the base branch's files. Other files, also ignored ones such as `.claude/settings.local.json`, are removed.
- **After a kill.** When the factory is killed between the two halves, the pull request's versions are put back before the next agent step and before every host step, as the `.git` file is checked.
- **A conflict.** When a merge of the base branch left a conflict in one of these files, no agent step starts, and the file is named. No agent can resolve that conflict, because it never sees the branch's version. A person has to resolve it on the branch.
- **No link is followed.** A link in the place of a file is removed as a link. A file in a folder that is a link is left out, as git would not see it there either.
- **An edit in `wozka shell` is not kept.** Before the next agent step, the factory removes these files, and after it writes the pull request's versions from its git. So a change to one of them in the shell is lost then, with no message. Change them on the pull request's branch instead. The factory cannot keep such a change: after a kill between the two halves, a change in the shell and a base branch's file left in the worktree look the same.
- **Not covered:** `wozka shell` shows the files as the worktree has them, the pull request's. The swap is for agents only, and the same for every agent, since it happens on this machine and not in a setting of Claude Code. Files in a folder that git does not look into, such as a repo an agent made in a folder, are left as they are.

Tests: `test/pull-instructions.test.ts`, `test/agent-step.test.ts` ("a step of a pull request ticket"), and with the real sbx `sandbox/instructions.test.ts`.

## Tools

The factory recognises the stack from the files on the base branch, in any folder except `node_modules` and `vendor`:

| Stack | Recognised by | Installed | Registries |
|---|---|---|---|
| Node | `package.json` | Node with npm. pnpm or Yarn when `packageManager` or a lockfile asks for it | `registry.npmjs.org`, `registry.yarnpkg.com` |
| Bun | `bun.lock`, `bun.lockb` | Bun and Node | As Node |
| Python | `pyproject.toml`, `requirements.txt`, `uv.lock` | Python and uv | `pypi.org`, `files.pythonhosted.org` |
| Java | `pom.xml`, `build.gradle`, `settings.gradle`, also with `.kts` | Java. Maven or Gradle when there is no `mvnw` or `gradlew` | `repo.maven.apache.org`, `repo1.maven.org`, `plugins.gradle.org`, `plugins-artifacts.gradle.org`, `services.gradle.org` |

A version comes from the first of these files in the root of the repo. Otherwise it is the default in `pins.json`:

| Tool | Files |
|---|---|
| Node | `.nvmrc`, `.node-version`, `.tool-versions`, `engines.node` in `package.json` |
| pnpm, Yarn | `packageManager` in `package.json`, `.tool-versions` |
| Bun | `.bun-version`, `.tool-versions`, `packageManager` |
| Python | `.python-version`, `.tool-versions`, `requires-python` in `pyproject.toml` |
| uv, Maven, Gradle | `.tool-versions` |
| Java | `.java-version`, `.sdkmanrc`, `.tool-versions`, the release in `pom.xml` |

Java is Azul's build (Zulu) unless a file names Corretto, because most other makers publish only on GitHub.

### The OpenSpec CLI

Every sandbox for work also gets the OpenSpec CLI (`@fission-ai/openspec`), for [stories](stories.md), in the version of `tools.openspec` in `pins.json`. A repo needs no file for it, and `.wozka/sandbox.yaml` cannot ask for another version.

- **How.** With `npm install --global`, as pnpm, Yarn and Bun are, after every tool of the repo's stack. A repo whose stack brings no Node gets the Node of `pins.json` for it. mise's npm backend is not used: it checks a signature with a site that stays closed.
- **Sites.** `registry.npmjs.org`, and for Node also `nodejs.org` and mise's sites, are open for reading during the installation only, like every site for installing. The registry stays closed for the agents unless the repo's stack opens it.
- **Node.** The CLI runs with the Node on the path, which is the repo's own version where it names one. OpenSpec 2.4.1 asks for Node 22.20 or later. On an older Node of a repo, npm warns. With Node 20 the CLI ran anyway, outside what its makers support; an older Node was not tried, and the CLI may fail there, and with it every story of that repo.
- **Telemetry.** `OPENSPEC_TELEMETRY=0` is in the environment of every agent step. Every site is blocked anyway, and the variable keeps the CLI from trying its own.
- **A new version** in a release makes a new sandbox at the ticket's next start, as any other tool does, and the worktree stays as it is. A triage sandbox has no tools, so it has no CLI.

Tested by `test/presets.test.ts` ("the factory's tools") and `test/ticket-sandbox.test.ts` ("the OpenSpec CLI", and `test/ticket-sandbox-triage.test.ts`, "has no OpenSpec CLI" for a triage) with the stand-in for sbx, and with the real one by `sandbox/tools.test.ts` ("the OpenSpec CLI…"): installed, then `init`, `validate --strict` and `archive` with every site closed, the registry too.

### Codex in a sandbox

A ticket's sandbox gets Codex when a run's workflow, or a child workflow of it, has a step for it. No other sandbox does, and never that of a triage.

- **A new sandbox.** A ticket that has a sandbox without Codex gets a new one at that run, before Archon starts. The worktree stays as it is. Earlier conversations of Claude Code are gone, as with every new sandbox. Later runs keep the sandbox, also those without a step for Codex.
- **From where.** The factory downloads the package `@openai/codex` for Linux, in the version of `codex` in `pins.json`, from `registry.npmjs.org`. The site is open for reading only, before any agent runs, and closed again afterwards unless the repo's stack opens it. No npm and no Node takes part.
- **Checked.** Its SHA-512 has to be the one in `pins.json`. With another one no agent runs, the sandbox is removed, and the error names both.
- **A new version** in a release makes a new sandbox at the ticket's next run, where the sandbox has Codex. All others stay.
- **Size.** The download is about 156 MB, and Codex takes about 410 MB in each sandbox that has it.

Tests: `test/ticket-codex.test.ts`; `test/engine-codex.test.ts`, "switched on"; and with the real sbx and the real package `sandbox/codex.test.ts`, "Codex in the version of the release".

### When a repo needs more

Put `.wozka/sandbox.yaml` on the base branch:

```yaml
sites:
  - npm.acme.example              # for reading
  - host: api.staging.acme.example
    access: full                  # an agent can send code and data there
  - host: maven.acme.example
    internal: true                # its address is in your own network
tools:
  node: "22"
  java: "21"
```

It counts only when you approved exactly this content, with [`wozka approve github.com/acme/webshop`](#approve-it). Every change needs a new approval, and until then the repo gets no sandbox.

The sandbox of a [superproject's](superprojects.md#the-sandbox) ticket has the sites and tools of all its repos. **So a site that you approved with `access: full` for one repo is open to the code of all of them:** an agent can send the code of any of these repos there.

Only full names are possible, with a port when it is not 443 (`npm.acme.example:8443`). A site of Claude or ChatGPT, this machine, and a site for which your sbx has a credential of yours are refused. The last would let an agent act as you.

## Secrets

Builds and tests of a ticket get a secret only when the caller of `openTicket` names it. The factory keeps the name and never the value, which it reads from [where your credentials are](credentials.md) at every start. You store one by its name, and are asked for the value:

```bash
wozka credential set secret npm-token
```

A name such as `PATH` or one that begins with `NODE_` is refused, because it changes how programs work.

| | With a site | Without a site |
|---|---|---|
| In the variable | A placeholder | The value |
| Can an agent read it? | No. sbx puts the value into the headers of requests to that one site, outside the sandbox | **Yes.** It can also write it into a file or a commit |
| Can an agent use it? | **Yes**, for everything the site lets it do. Only for reading, unless the caller asks for more | Yes, at every site it can reach |
| Use it for | A token for a private registry | A value that a test needs and that opens nothing important |

Anything an agent can use, it can misuse. Give it a token that can do little, and never one of your own that opens more than this repo.

Before a commit, a push or a comment, the factory looks for the values of the second kind, and refuses when it finds one: [github.md](github.md#secrets-in-what-is-sent).

A secret for a site needs a name in upper case and at least 8 characters. It works in the headers that sbx fills in, such as `Authorization` and `X-Api-Key`, and not in an address or a body. The other kind stays in the sandbox for as long as a program or file there keeps it.

## Steps for GitHub

A workflow commits, merges the base branch, pushes, opens the pull request, comments, replies to review comments and moves the ticket's status with the factory's own program, and for a [story](stories.md) also checks whether OpenSpec is set up, pushes the spec, opens and closes the spec pull request. For a [pull request handed to the factory](pull-requests.md) it also posts the verdict. It finds the ticket by the folder it runs in. An agent writes the texts, and never the command:

```yaml
name: example
description: One change, from an agent to a pull request.
nodes:
  - id: build
    provider: claude
    prompt: |
      Do what the ticket asks. Then write two texts, in Markdown:
      - .wozka/out/commit.md: the message for the commit. Its first line is the subject.
      - .wozka/out/pull-request.md: its first line is the title of the pull request, and the rest is its description.
  - id: commit
    depends_on: [build]
    bash: '"$WOZKA_BIN/wozka" host-step commit --text .wozka/out/commit.md'
  - id: push
    depends_on: [commit]
    bash: '"$WOZKA_BIN/wozka" host-step push'
  - id: pull-request
    depends_on: [push]
    bash: '"$WOZKA_BIN/wozka" host-step pull-request --draft --text .wozka/out/pull-request.md'
```

| Step | Prints as JSON |
|---|---|
| `commit --text <file>` | `result`: `committed` or `nothing`. With the first also `commit`. While a merge of `update` waits, the commit is that merge, refused while a file still holds conflict markers; without the file its message is `Merge branch '<base>' into <branch>` |
| `commit --message <text>` | The same, with the workflow's message in the place of a text of an agent's, which is not read. `--text` and `--message` together are refused (`test/host-steps-pull-request.test.ts`, "a commit with a fixed message") |
| `commit --spec`, with either | The same for a commit that holds only the spec: refused, with the files named and nothing changed, when anything outside `openspec/` changed or a submodule has a change ([stories.md](stories.md#the-runs)) |
| `openspec-check` | Prints the word `set-up` when the worktree has `openspec/` as a folder, `missing` when it has nothing of that name, for a workflow's `when: "$check.output == 'missing'"`. A link or a file in its place fails the step, and nothing in it is read ("the check whether OpenSpec is set up") |
| `update` | `result`: `current`, `updated` or `conflict`, and with `conflict` the `files`. Merges the latest base branch into the ticket's branch, as `wozka update` does, but leaves a conflict in the worktree for an agent to resolve, and succeeds. Writes `.wozka/in/change.diff`, the ticket's change against that base, and with a conflict `.wozka/in/conflict.json`: [workflows.md](workflows.md#what-the-agent-reads). For a pull request handed to the factory it merges only when the factory's own trial merge, in its clone, conflicts; otherwise it prints `current`, and the branch keeps the history its author gave it (`test/host-steps-review.test.ts`, "a pull request handed to the factory", "the update step") |
| `update --if-asked` | The same, and for a pull request handed to the factory it merges also when the fix agent asked for the base branch in `.wozka/out/update.json`: a plain file under 4 KB, JSON with a text `why`. Other keys are left alone, so the file cannot name another branch or a commit: only the recorded base branch is merged ("escape: update.json that names another branch or a commit…"). A link, or a file not of that form, fails the step, and nothing is merged. The file is used once. Refused for a ticket that is no pull request |
| `push` | `result`: `pushed`, `current` or `moved`, and `commit`. Refused when CI would give something to this push that the project did not accept ([github.md](github.md#the-check-at-the-push)). For a pull request that was handed over, the commits then go to its fix branch, and the step opens the pull request from it and comments: `fix` has `branch`, `number` and `url` ([pull-requests.md](pull-requests.md#a-fix-beside-the-branch)). For a pull request from a fork it is refused before anything connects: the token reaches only the repo, and a branch of the same name there is not the fork's (`test/host-steps-review.test.ts` and `test/commit-push.test.ts`, "escape: … a fork's pull request …"). A developer's spec pull request is pushed only to the factory's own branch of its worktree, also when it comes from a fork, and a worktree on the spec's branch is refused before anything connects; a spec from the terminal pushes the ticket's own branch (`test/commit-push.test.ts`, "the push of a developer's spec") |
| `push --spec` | The same to the ticket's spec branch, `<branch>-spec`, and `change`: the one OpenSpec change folder the ticket's commits add under `openspec/changes/`, from the factory's own git. No folder, two, or one whose name is not plain refuses the push before anything is sent. Records the spec branch, whether GitHub had it before the first push, and the commit (`test/commit-push.test.ts`, "the spec branch"). Refused for a developer's spec, which has no spec branch of the factory's |
| `pull-request --text <file> [--draft]` | `number`, `url`, and `created`: false when there was an open one already. That one is not changed. One that is no draft on GitHub moves the ticket from `build` to `review`. For a ticket with an open spec pull request, the factory's footer links it. For a developer's spec it is opened from the factory's own branch, never from the spec's, and a pull request that is the spec pull request is never taken for the code pull request, whatever GitHub answers for the branch; the footer is the factory's mark and `Spec: #n` for a spec pull request, with no closing words, and the mark only from the terminal (`test/host-steps-pull-request.test.ts`, "a developer's spec", "the code pull request") |
| `pull-request --missing --text <file>` | `result`: `opened` or `nothing`, and `pulls`. For fix runs, after `push`: opens a pull request in each repo of the ticket that has a change and none open, with the text of the file when there is one, or else the ticket's title. None is opened where everything was merged. One that a person closed during the run is not opened again; a later run that changes that repo again opens another. For a ticket with one repo it asks GitHub nothing and answers `nothing` (`test/superproject-review.test.ts`, "a fix run can open a missing pull request") |
| `pull-request --spec --then <workflow> --text <file>` | The same for the spec pull request: a draft from the spec branch, with the factory's footer that names the ticket without closing it and says how to approve. Needs the spec pushed. Records the pull request and the workflow a valid approval starts, and moves the ticket from `spec` to `spec-approval`, in one transaction. In another stage it fails, unless it finds the one it recorded ("the spec pull request") |
| `close-spec` | `result`: `closed` or `nothing`. Closes the open spec pull request without a merge, with one comment that links the code pull request, which has to be recorded. Nothing without a spec pull request, or when it was closed on GitHub already ("the spec pull request once the code pull request exists"). A developer's spec pull request is closed the same way, and its branch stays; a spec from the terminal answers `nothing` and sends nothing (`test/host-steps-pull-request.test.ts`, "a developer's spec") |
| `comment --text <file> [--pull-request]` | `id`. On the issue of the ticket, or on its pull request. A pull request handed to the factory is its own ticket: both go on it ("comments of a pull request ticket go on its pull request") |
| `verdict --text <file>` | `id`, `verdict` and `commit`. For a pull request handed to the factory: one plain comment on it, never a review. The file is `verdict.json` of `pr-check`: `{"verdict": "ready" \| "after-points" \| "do-not-merge", "tested": "...", "findings": "..."}`, and nothing else. The factory writes the line of the verdict first (🟢 **Ready to merge**, 🟠 **Merge after the points below** or 🔴 **Do not merge**), then `Judged at` the first 12 characters of the commit the agent saw, the workflows of that commit that failed without a failed job ([pull-requests.md](pull-requests.md#the-verdict-pr-check)), for a pull request from a fork the sentence that the factory cannot push to a fork, then the agent's two texts under fixed headings, by the rules for every comment. A verdict off the list, or another key, posts nothing and fails the step, and so does no answer of GitHub about the workflow runs (`test/host-steps-review.test.ts`, "the verdict step"; `test/pull-request-tickets.test.ts`) |
| `reply --text <file> [--spec]` | `posted`, the ids of the replies and the answer; `unanswered`, the review comments whose thread still waits for an answer; `nothing` when the file held none. The file is `replies.json` of a fix run, as JSON: [github.md](github.md#replies-to-review-comments) (`test/host-steps-review.test.ts`, "replies to review comments"). With `--spec`, on the spec pull request, and only to its own review comments (`test/host-steps-pull-request.test.ts`, "replies on the spec pull request") |
| `status --to started\|review` | `moment`, `looked` (the status names), and per Project of the issue `title`, `url`, `result` and the statuses `from` and `to`; or `nothing` with why. Call it with `started` when the workflow starts executing the spec, and with `review` once it opened the code pull request: [github.md](github.md#ticket-statuses). `started` also moves the ticket from `spec` or `spec-approval` to `build`, when the moves on the Projects did not fail. For a pull request handed to the factory, its own items move, and `review` moves its ticket from `build` to `review`, since it opens no pull request (`test/ticket-status.test.ts`, `test/ticket-work.test.ts`, "after the verdict"). For a developer's spec pull request the items of the spec pull request move, never those of the code pull request or of an issue it names; a spec from the terminal sends nothing and answers `nothing: no-issue`. For both, `review` moves the ticket from `build` to `review` (`test/ticket-status.test.ts`, "a developer's spec") |

- **For a ticket with several repos** ([superprojects.md](superprojects.md)), the same steps do all of them, and say more: `commit` prints `commits`, `push` prints `repos`, and `pull-request` prints `pulls`, one per repo. `push --spec` is refused when a submodule has a change. A `verdict` on a pull request of a superproject says that the submodules' code was not there (`test/superproject-host-steps.test.ts`).
- A step that is refused ends with exit code 1 and says why, and so does a push with `moved`. Archon then does not run the steps that depend on it.
- `.wozka/in/` is the factory's input to the agents. It is not committed, and no step reads it back.
- A text has to be directly in `.wozka/out/`, as a plain file in UTF-8 of at most 10 MB. A link is refused. The file is removed once its step has succeeded, so that no later step posts it again.
- **Put nothing an agent wrote into a command**, also not between quotes. Name the file.
- The ticket, its branch and its repo come from the factory's records. No option names another one.
- Every step refuses to run from a triage's copy, which is not the worktree of a ticket, and does nothing (`test/host-steps-review.test.ts`, "escape: a triage that reaches for a host step").
- Whoever starts Archon names the author of the commits, as `author` of `ArchonPlace` in `src/archon.ts`. Without one, `commit` and `update` are refused. `gitLfs` there is the path of `git-lfs`, which repos with Git LFS need: Archon does not have your `PATH`.

## `wozka shell`

```bash
wozka shell 12 --port 3000
```

opens a shell in the sandbox of ticket 12, with the files, tools, sites and secrets an agent has. This is the safe way to look at, run and test the code of a ticket. When two repos have a ticket 12, name it as `github.com/acme/webshop/12`.

- `--port` opens a port of the sandbox on `localhost`, at the number the command shows, until you leave the shell. The application has to listen on `0.0.0.0`. Many listen only on `localhost` by themselves, and need an option such as `--host 0.0.0.0`.
- During a run of the ticket there is no shell, also not between two of its steps. When a run starts, it closes the shell. Saved files stay.
- Leaving the shell ends what it left in the background. A program started there with `sudo` has to be ended first.

**Do not open the worktree in an editor or a terminal of your machine while an agent works.** An agent can change where git looks for its data, and git can then start a program it has planted. Many editors and shell prompts run git by themselves. Between steps the `.git` file and `.archon/` are checked, but the other files are still an agent's.
