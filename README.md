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
