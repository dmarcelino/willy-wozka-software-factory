# Willy Wozka Software Factory

A software factory for developer machines: a ticket goes in, a pull request comes out, and a human decides whether to merge it. It is built on [Archon](https://github.com/coleam00/Archon) (workflow engine) and [Docker Sandboxes](https://docs.docker.com/ai/sandboxes/) (sbx).

**It is not usable yet.** What exists so far is the `wozka` program that installs and updates itself together with its own Archon. It does not work on tickets.

It runs on macOS on Apple silicon.

## Install

No release has been published yet. Once there is one:

```bash
curl -fsSL https://github.com/dmarcelino/willy-wozka-software-factory/releases/latest/download/install.sh | bash
```

The installer needs no `sudo` and asks nothing. It checks every file against its SHA-256, tests the new version, and puts everything in `~/.wozka`. To use another folder, set `WOZKA_HOME` to its full path. It does not change your shell's settings, but prints the line that puts `wozka` on your `PATH`. An Archon you already use is left alone.

You also need [Docker Sandboxes](https://docs.docker.com/ai/sandboxes/install/) (sbx). The factory warns when your version is missing or is not one it was tested with.

The programs are not signed with an Apple developer certificate. Installed with the command above, macOS runs them without asking. A copy downloaded with a browser does not start: macOS rejects it (tried with Chrome on macOS 27.2). Use the installer.

## Commands

`wozka help` lists the commands. `wozka help <command>` shows what one of them does and accepts.

`wozka shell <ticket>` opens a shell in the sandbox of a ticket. Use it to look at, run and test what an agent made, and `--port 3000` to see a running application in your browser. Do not open the ticket's folder in an editor or terminal of your Mac while an agent works. Why, and how the sandboxes work: [docs/sandboxes.md](docs/sandboxes.md).

A repo can have files that start programs on your Mac, or ask for more than a sandbox gets by default. The factory starts nothing for such a repo until you approve exactly those files:

| Command | Does |
|---|---|
| `wozka approve github.com/acme/webshop` | Shows the files, or what changed since your last approval, and asks whether you approve them. With a ticket, such as `wozka approve 12`, also what an agent changed in them |
| `wozka approvals` | Lists what you approved |
| `wozka revoke github.com/acme/webshop` | Takes back everything you approved of a repo |

Read before you type `yes`: what is in `.archon/` can run with your rights, outside the sandbox. More in [docs/sandboxes.md](docs/sandboxes.md#what-a-repo-may-do-on-your-mac).

### `wozka watch`

`wozka watch` listens to GitHub for the repos of your machine configuration, `~/.wozka/config.yaml` ([docs/configuration.md](docs/configuration.md)), and to Jira for the projects whose tickets are there ([docs/jira.md](docs/jira.md)). It records what it sees as events, and starts the runs they call for: a triggered ticket is triaged, and then gets the workflow that triage chose ([docs/triage.md](docs/triage.md)). Who counts, and what is held back: [docs/poller.md](docs/poller.md).

```
Listen to GitHub and Jira for work, in this terminal, until Ctrl-C

Reads the repos of the machine configuration, and the Jira projects it names as trackers, every 30 seconds, or at its interval, and records what counts as an event: a ticket labelled and assigned to you, comments, approvals, reviews, merges and closes, each only from people who can start work. While triage waits for answers on a Jira ticket, a comment of someone who can edit the issue counts too, or of those the configuration names for it. Each event is a line on standard output; what was ignored or held back is a line on standard error, never with its text. It starts the runs the events call for, such as the triage of a ticket, and a line says when each starts and ends. Ctrl-C ends the runs, and the next start continues them; a second Ctrl-C ends wozka watch at once. Only one runs per factory folder. More: docs/poller.md.

Usage: wozka watch [options]

Options:
  --once       Read each repo and Jira project once, start no run, then end
  --json       With --once: print the events as one JSON document
  -h, --help   Show this help
```

### `wozka resume`

The factory pauses a ticket when it starts more runs or posts more comments on it than the limits of your machine configuration allow, and says so on the ticket and in `wozka watch`. Only you end the pause, with `wozka resume 12`. Why, and the limits: "The circuit breaker" in [docs/poller.md](docs/poller.md).

```
Let the factory go on with a ticket that it paused

The factory pauses a ticket when it starts more runs or posts more comments on it than the limits allow. Its runs and comments from before no longer count. The events of the ticket that came during the pause wait, and are handled afterwards. More: docs/poller.md.

Usage: wozka resume <ticket> [options]

Arguments:
  ticket   Its key, such as 12. When two repos have that one: github.com/acme/webshop/12

Options:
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

- It can connect to Claude, and read from the package registries of the repo's stack. Nothing else, also when your own sbx rules allow it. This includes servers on your Mac and the connectors of your claude.ai account. The full list: [docs/sandboxes.md](docs/sandboxes.md).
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
