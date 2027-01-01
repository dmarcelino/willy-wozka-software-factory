# Willy Wozka Software Factory

A software factory for developer machines: a ticket goes in, a pull request comes out, and a human decides whether to merge it. It is built on [Archon](https://github.com/coleam00/Archon) (workflow engine) and [Docker Sandboxes](https://docs.docker.com/ai/sandboxes/) (sbx).

**It is not ready for real work yet.** This is what is true on 26 December 2026:

- In its tests, the factory takes a ticket from its trigger to a pull request, answers a review, builds a story from an approved spec, and cleans up when the ticket ends (`e2e/bugfix.test.ts`, `e2e/review.test.ts`, `e2e/story.test.ts`). There Archon is the real one, and scripts take the place of GitHub, sbx and Claude: [docs/testing.md](docs/testing.md).
- Ten real tickets went the whole way with every part real, on 26 December 2026: four trivial changes, five bugfixes, one of them with a round of review, and one story. A person merged all ten pull requests. It was one small repo made for tests, on one Mac: [what the runs used](docs/usage.md#what-it-does). `bun run test:real` takes one more small ticket through all the real parts, and passed twice that day: [docs/testing.md](docs/testing.md#the-run-with-every-part-real).
- No release was published: [docs/releasing.md](docs/releasing.md).

These parts are optional, and none of them has done its work with the real service yet. Their pages say what was tried:

- [Jira](docs/jira.md). **Experimental:** not tried yet with a real Jira site and a token.
- [Your own GitHub App](docs/github-app.md). **Experimental:** not tried yet with a real GitHub App.
- [Codex](docs/codex.md). **Experimental:** not tried yet with a real model of OpenAI.

It is made for macOS on Apple silicon, and for Linux on x64 and arm64. On Linux it was tested on GitHub's runners only, and on arm64 without sandboxes: [what was tested there](#what-was-tested-on-linux).

## Install

No release has been published yet. Once there is one:

```bash
curl -fsSL https://github.com/dmarcelino/willy-wozka-software-factory/releases/latest/download/install.sh | bash
```

The installer needs no `sudo` and asks nothing. It checks every file against its SHA-256, tests the new version, and puts everything in `~/.wozka`. To use another folder, set `WOZKA_HOME` to its full path. It does not change your shell's settings, but prints the line that puts `wozka` on your `PATH`. An Archon you already use is left alone.

You also need [Docker Sandboxes](https://docs.docker.com/ai/sandboxes/install/) (sbx). The factory warns when your version is missing or is not one it was tested with.

On macOS, the programs are not signed with an Apple developer certificate. Installed with the command above, macOS runs them without asking. A copy downloaded with a browser does not start: macOS rejects it (tried with Chrome on macOS 27.2). Use the installer.

### On Ubuntu

On x64 the factory needs a processor with AVX2. `grep -c avx2 /proc/cpuinfo` shows 0 when yours has none, and the installer then stops before it downloads anything.

Ubuntu 24.04 is the only Linux that was tried. On another distribution, or an Ubuntu before 24.04, the installer warns and goes on.

sbx comes from Docker's package source, and this part needs `sudo`. The version named here is the one the factory was tested with:

```bash
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu noble stable" | sudo tee /etc/apt/sources.list.d/docker.list
sudo apt-get update
sudo apt-get install docker-sbx=0.56.0-1~ubuntu.24.04~noble
```

sbx runs its sandboxes with KVM. Your user can use it only as a member of the group `kvm`:

```bash
sudo usermod -aG kvm "$USER"
```

Sign out and in again, or restart the machine, for that to count. `ls -l /dev/kvm` shows whether the machine has KVM: without that file no sandbox starts. Then sign in to Docker with `sbx login`, and start the service with `sbx daemon start --detach`. `sbx diagnose` shows what is still missing.

### What was tested on Linux

On 26 December 2026, on Ubuntu 24.04, on GitHub's runners:

| | x64 | arm64 |
|---|---|---|
| Unit tests | 4,367 passed, 8 skipped | 4,367 passed, 8 skipped |
| Tests with the real Archon (`e2e/`), and its build | 132 passed, 3 skipped | 132 passed, 3 skipped |
| Tests with the real programs of the keyring | 8 passed, 7 skipped | 8 passed, 7 skipped |
| Tests in real sandboxes, with the installation of a release | 81 passed, 5 skipped | **Did not run**: that runner has no KVM |

None failed in that run. In the run before it, one unit test about `wozka shell` did not end on x64, and the cause is not known. The skipped tests in sandboxes need the real sign-in to Claude or a model, and that runner has neither.

For sandboxes on arm64 there is only a trial in a virtual machine, with the code from before the factory was made for Linux: `sandbox/sbx.test.ts` passed, and in `sandbox/ticket.test.ts` 10 tests passed and 7 failed, because the machine was slow.

Not tried: an agent with a real model on Linux, a desktop session with its keyring, a Linux computer that is not a virtual machine, Ubuntu after 24.04, and other distributions.

## Commands

`wozka help` lists the commands. `wozka help <command>` shows what one of them does and accepts.

`wozka shell <ticket>` opens a shell in the sandbox of a ticket. Use it to look at, run and test what an agent made, and `--port 3000` to see a running application in your browser. Do not open the ticket's folder in an editor or terminal of your machine while an agent works. Why, and how the sandboxes work: [docs/sandboxes.md](docs/sandboxes.md).

A repo can have files that start programs on your machine, or ask for more than a sandbox gets by default. The factory starts nothing for such a repo until you approve exactly those files:

| Command | Does |
|---|---|
| `wozka approve github.com/acme/webshop` | Shows the files, or what changed since your last approval, and asks whether you approve them. With a ticket, such as `wozka approve 12`, also what an agent changed in them |
| `wozka approvals` | Lists what you approved |
| `wozka revoke github.com/acme/webshop` | Takes back everything you approved of a repo |

Read before you type `yes`: what is in `.archon/` can run with your rights, outside the sandbox. More in [docs/sandboxes.md](docs/sandboxes.md#what-a-repo-may-do-on-your-machine).

### `wozka config`

`wozka config show` shows every setting of your machine configuration, also the defaults that are not in the file. `set`, `add` and `remove` change one: `wozka config add people ana-acme` lets `ana-acme` start work, after you have seen the change and typed `yes`. More: [docs/configuration.md](docs/configuration.md#changing-it-with-wozka-config).

```
Show the machine configuration, or change one setting of it

Actions:
  show                  Show every setting with its value, and which are defaults
  set <key> <value>     Give a setting a value
  add <key> <value>     Add one value to a setting that holds a list, such as people
  remove <key> [value]  Remove one value of a list: a person by login, a project by its repo, a rule by its position. Without a value, the whole setting, which then has its default

Settings: interval, trigger.label, trigger.mode, labels.approved, limits.runs.hour, limits.runs.day, limits.comments.hour, limits.comments.day, parallel, budget.five_hour, budget.weekly, budget.runs, codex, author, author.name, author.email, jira.<site>, apps.<owner>, projects.
Settings of a project, with --project when there is more than one: repo, repos, submodules, tracker, tracker.jira, tracker.project, people, inform, tickets, tickets.required, tickets.type, tickets.components, tickets.fields.<id>, status.started, status.review, triage.rules, triage.default, ci_secrets, ci_rights, ci_runners.

A list or a map is written in YAML, such as "{ repo: github.com/acme/webshop }". Every change is checked first and shown as the difference it makes to config.yaml. Every setting but interval and status protects the factory: a change of it needs a terminal and your answer, and no option skips the question. More: docs/configuration.md.

Usage: wozka config <action> [arguments] [options]

Arguments:
  action      show, set, add or remove
  arguments   Those of the action, as above

Options:
  --project <name>   The project of the setting: one of its repos, such as github.com/acme/webshop, or the key of its Jira project
  --json             For show: answer in JSON
  -h, --help         Show this help
```

### `wozka credential`

`wozka credential set github-token github.com/acme/webshop` stores a token for GitHub, and asks for it without showing it. Tokens for Jira and secrets for tests are stored the same way, and `wozka credential remove` removes one. On macOS they are in the keychain. Where they are on Linux: [docs/credentials.md](docs/credentials.md).

### `wozka app-key`

Everything the factory writes on GitHub appears under your account. With a GitHub App of your own, its comments and replies appear under the app's name instead. That is optional. `wozka app-key 123456 key.pem` stores the app's private key where the factory keeps its credentials. How to make the app, what it may do, and what was not tried with the real GitHub: [docs/github-app.md](docs/github-app.md).

```
Store the private key of the GitHub App that posts for the factory

Reads the file with the private key that GitHub gave you, asks GitHub with it whether it is the key of that app, and stores it in the keychain of macOS, or as docs/credentials.md says on Linux, in the place of another for the same app. It changes no setting, and leaves the file as it is: remove it afterwards. See docs/github-app.md.

Usage: wozka app-key <id> <file> [options]

Arguments:
  id     The App ID, as the page of the app on GitHub shows it, such as 123456
  file   The private key as GitHub gave it, a file that ends in .pem

Options:
  -h, --help   Show this help
```

### `wozka watch`

`wozka watch` listens to GitHub for the repos of your machine configuration, `~/.wozka/config.yaml` ([docs/configuration.md](docs/configuration.md)), and to Jira for the projects whose tickets are there ([docs/jira.md](docs/jira.md)). It records what it sees as events, and starts the runs they call for: a triggered ticket is triaged, and then gets the workflow that triage chose ([docs/triage.md](docs/triage.md)). Who counts, and what is held back: [docs/poller.md](docs/poller.md).

A repo with git submodules can have tickets that change several of its repos, with a pull request in each. You list the submodules that take part: [docs/superprojects.md](docs/superprojects.md).

A repo can tell the factory's agents how to work in it, such as what triage should ask and how to word a pull request, in a file `WOZKA.md`. You can have one of your own for all repos: [docs/wozka-md.md](docs/wozka-md.md).

The factory's agents are Claude Code. In a workflow of your own, a step can run Codex in its place, such as a review by another agent. That is off until you switch it on, because it sends code to OpenAI: [docs/codex.md](docs/codex.md).

```
Listen to GitHub and Jira for work, in this terminal, until Ctrl-C

Reads the repos of the machine configuration, and the Jira projects it names as trackers, every 30 seconds, or at its interval, and records what counts as an event: a ticket labelled and assigned to you, comments, approvals, reviews, merges and closes, each only from people who can start work. While triage waits for answers on a Jira ticket, a comment of someone who can edit the issue counts too, or of those the configuration names for it. Each event is a line on standard output; what was ignored or held back is a line on standard error, never with its text. It starts the runs the events call for, such as the triage of a ticket, and a line says when each starts and ends. Ctrl-C ends the runs, and the next start continues them; a second Ctrl-C ends wozka watch at once. Only one runs per factory folder. More: docs/poller.md.

Usage: wozka watch [options]

Options:
  --once       Read each repo and Jira project once, start no run, then end
  --json       With --once: print the events as one JSON document
  -h, --help   Show this help
```

### `wozka status`

`wozka status` shows what the factory does without opening GitHub or Jira: whether `wozka watch` runs, how much of your Claude plan was used when last read, each open ticket with what it waits for, such as answers, your approval, a review or a limit of the plan, and what waits for your confirmation. `wozka status 12` shows one ticket with its runs and the tokens each used, also after it has ended. It cannot see what only GitHub or Jira knows, such as whether the CI of a pull request has finished.

```
See what the factory does, and what it waits for

Without a ticket: whether wozka watch runs, how much of your Claude plan was used when last read, with the budget and what it holds, each ticket that has not ended with its latest run and what it waits for, and the requests that wait for you. With one: its runs, its pause, the events that nothing was done for yet, the tokens it used, for each run and in total, and its web addresses. It reads this machine only, asks GitHub and Jira nothing, and changes nothing. The title and text of a ticket are not shown.

Usage: wozka status [ticket] [options]

Arguments:
  ticket   Its key, such as 12 or PLAT-7. When two repos have that one: github.com/acme/webshop/12

Options:
  --json       Answer in JSON
  -h, --help   Show this help
```

### `wozka start`

`wozka start github.com/acme/webshop/12` starts work on an issue or a pull request without the trigger label. `wozka start PLAT-7` does the same for an issue in Jira. The command shows the title and the author of what it started. How it compares with the label: "Started from your machine" in [docs/poller.md](docs/poller.md).

```
Start work on an issue or a pull request, without the trigger label

Takes an open issue or pull request on GitHub, or an open issue in Jira, that belongs to a project of the machine configuration, and records it as triggered by you. From then on it is a ticket like one that you labelled and assigned to yourself. Nothing is changed on GitHub or in Jira.
You vouch for its title, text and comments as they are at that moment, so read it first. What people who cannot start work write afterwards is held back. wozka watch does the work: when it does not run, the work begins once it does. More: docs/poller.md.

Usage: wozka start <what> [options]

Arguments:
  what   github.com/acme/webshop/12, the web address of an issue or a pull request, the key of a Jira issue such as PLAT-7, or a number alone when one repo is configured

Options:
  --json       Answer in JSON, without the title and the author
  -h, --help   Show this help
```

### `wozka mcp`

`wozka mcp` lets an AI tool on your machine, such as Claude Code or Codex, use the factory. You do not run it yourself: add it to the AI tool once. How, what its tools do, and what it does not protect from: [docs/mcp.md](docs/mcp.md).

```
Let an AI tool on this machine, such as Claude Code, use the factory

An MCP server over standard input and output, which the AI tool starts itself. It opens no port. With it a session can see what the factory does, start work, and start a spec and hand it over. What protects the factory it can only ask for: you see and confirm that with wozka requests. It never shows the title, text or comments of a ticket.
Add it to Claude Code with: claude mcp add --scope user wozka -- wozka mcp
Add it to Codex with: codex mcp add wozka -- wozka mcp
More: docs/mcp.md.

Usage: wozka mcp [options]

Options:
  -h, --help   Show this help
```

### `wozka requests`

An AI tool that uses the factory cannot change what protects it, approve what a repo may do on your machine, end a pause, or drop a spec. It can only ask. `wozka requests` lists what was asked for, and `wozka watch` names it too. You confirm or reject each request in your terminal. More: [docs/mcp.md](docs/mcp.md#requests).

```
See what an AI tool asked for through the MCP server, and confirm or reject it

Without an action, it lists the requests that wait for you: a change of the configuration, the approval of what a repo may do on this machine, the end of a pause, or the end of a spec. Actions:
  confirm <id>   Show exactly what will change, ask, and do it
  reject <id>    Remove the request, and change nothing else

Confirming needs a terminal, and no option skips the question. A request ends after 7 days. More: docs/mcp.md.

Usage: wozka requests [action] [id] [options]

Arguments:
  action   confirm or reject
  id       The id of the request, from the list

Options:
  --json       For the list: answer in JSON
  -h, --help   Show this help
```

### `wozka resume`

The factory pauses a ticket when it starts more runs or posts more comments on it than the limits of your machine configuration allow, and says so on the ticket and in `wozka watch`. Only you end the pause, with `wozka resume 12`. Why, and the limits: "The circuit breaker" in [docs/poller.md](docs/poller.md).

The factory also leaves a part of your Claude plan to you, and waits when a limit of the plan is reached: [docs/usage.md](docs/usage.md). `wozka resume --usage` makes the factory forget how much of your Claude plan is used, and look again before the next run uses a model. Use it when a limit was reset early or you moved to a larger plan. It does not end the hold of the cap on runs.

```
Let the factory go on with a ticket that it paused, or look again how much of the Claude plan is used

The factory pauses a ticket when it starts more runs or posts more comments on it than the limits allow. Its runs and comments from before no longer count. The events of the ticket that came during the pause wait, and are handled afterwards. More: docs/poller.md.
With --usage in place of a ticket, the factory forgets what it knows of the use of your Claude plan, and runs that met a limit no longer wait. The next run reads the figures anew. For when a limit was reset early or you moved to a larger plan. It changes neither the budget nor the count of runs. More: docs/usage.md.

Usage: wozka resume [ticket] [options]

Arguments:
  ticket   Its key, such as 12. When two repos have that one: github.com/acme/webshop/12

Options:
  --usage      Forget how much of the Claude plan is used. Not together with a ticket
  -h, --help   Show this help
```

## Update

```bash
wozka update
```

This moves the factory and its Archon together to the latest release. The factory never updates by itself.

- An update does not start while a run is active, and no run starts during an update.
- The new version is tested on a copy of your data first. When a check fails, your version stays and nothing has changed.
- When sbx is running and signed in, the test makes a small sandbox and removes it again. Otherwise a warning names the checks that did not run.
- When the new version cannot open your data after all, the previous version and its data are put back.
- When an update is interrupted, run `wozka update` again. It finishes or undoes what was left. If it cannot remove the sandbox of an interrupted test, a warning shows the command that does.
- The previous version and the copy of its data are kept until the next update. An older version cannot be installed over a newer one.

### When no run starts after an interrupted update

During an update the factory holds back new runs. `wozka update` lifts that hold. To lift it by hand:

```bash
cd ~/.wozka/launch && ARCHON_HOME=~/.wozka/archon-home DO_NOT_TRACK=1 ~/.wozka/current/archon/archon hold lift
```

## What a sandbox can reach

Agents work in a sandbox, one per ticket:

- It can connect to Claude, or during a step of Codex to OpenAI in its place, and read from the package registries of the repo's stack. Nothing else, also when your own sbx rules allow it. This includes servers on your machine and the connectors of your claude.ai account. The full list: [docs/sandboxes.md](docs/sandboxes.md).
- No SSH agent, no skills of yours, no MCP servers, and no tool to add one.
- Of your files, only the ticket's own copy of the code.

The sandbox that tests a new version can connect to nothing.

A few attempts to get out are made at every start of a ticket's sandbox, and more by the tests: [docs/testing.md](docs/testing.md). They do not prove that nothing can get out. That your skills stay out is not tested, and rests on sbx's own option for it.

**Known gap: name lookups.** When your sbx rules allow names with a wildcard, such as `*.example.com`, a program in a sandbox can look up any name of that form. It cannot connect to it, but the name itself can carry data to whoever runs the name server. sbx has no way to close this for one sandbox. The factory warns about such rules and asks for no change.

The factory never changes sbx's settings or your rules. Three things it cannot solve for a single sandbox. While one of them is there, no sandbox for a ticket starts, and a warning after installing or updating shows what to do:

- A rule that allows every site, because then every name can be looked up.
- The telemetry of sbx's service. The factory opts out for its own calls only.
- A fixed SSH agent in sbx's settings (`ssh.agentSocketPath`) while forwarding is on.

After changing one of these two settings, run `sbx daemon restart`. sbx shows the new value at once, but its service can keep using the old one until then. The factory cannot see when that restart is missing.

## What runs outside a sandbox: your CI

**Each push of the factory runs the repo's CI with its secrets, before anybody has read the code that an agent wrote.** So `wozka watch` starts no run in a repo where a job of GitHub Actions uses secrets and nothing holds it back until a person agreed. [docs/github.md](docs/github.md#secrets-in-ci) has a gate to copy, and says what the check does not see. Give CI's own `GITHUB_TOKEN` read rights only.

## Uninstall

Delete `~/.wozka` and the `PATH` line you added.

## Build and test

You need [Bun](https://bun.sh) 1.4.5.

```bash
bun install --frozen-lockfile
bun run typecheck
bun run test
```

To build a release and run the tests with the real Archon, see [docs/releasing.md](docs/releasing.md). [docs/testing.md](docs/testing.md) describes all tests, also the ones that need a sandbox.

Run the program from source:

```bash
bun --no-env-file src/main.ts help
```

## Licence

[MIT](LICENSE). Releases also contain Archon, which is under its own MIT licence.
