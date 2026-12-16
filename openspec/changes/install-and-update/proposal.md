# Proposal

## Why

Nothing of the factory is built yet, and every later piece needs a factory that can be installed on a machine together with one known Archon version. Archon changes fast and has no downgrade path for its data, so installing and updating have to be safe from the first release: an update that fails must leave the working version in place.

This is piece 1 of `docs/factory/build-plan.md`.

## What Changes

- **Release assets.** A build script compiles the factory into a standalone program and packs the pinned Archon with its Claude provider. A GitHub release workflow builds both, writes checksums and creates a draft release. A person publishes it.
- **Pinned Archon.** The first releases pin Archon commit `3ff489a92`, the commit the spikes ran on, and build it themselves. When Archon 0.20 is released, the pin moves to that release in a change of its own.
- **Installer.** A shell script downloads and verifies the factory. `wozka install` then sets up the factory's own folder, `~/.wozka`, without `sudo` and without touching an Archon the developer already has.
- **Update command.** `wozka update` updates the factory and Archon together. It refuses while a ticket is in the middle of a run, tests the new version first, and keeps the previous version if the test fails.
- **Smoke test.** A fixed list of checks that uses no model and no sandbox. Later pieces add their own checks to it.
- **Archon starts in a controlled environment.** Every Archon process the factory starts gets the factory's own Archon home, a clean environment with telemetry off, and a working folder the factory owns.
- **sbx version check.** The factory reports the installed sbx version and the versions it was tested with. A missing or untested version is a warning, not a stop.
- **Minimal command.** `wozka version`, `wozka install` and `wozka update`. Piece 2 builds the full CLI skeleton around them.
- **Licence file.** The repo gets a licence before anything is published.

Out of scope:

- Platforms other than macOS on Apple silicon (undecided, requirements section 13, item 6).
- The sandbox driver and wrapper (piece 7), the full end-to-end suite (piece 3), and the other safe defaults (piece 4).
- Archon's API server and console, which are not packaged.
- A command to go back to an older version by hand, and automatic updates.

### Requirements and findings covered

| Source | What this change implements |
|---|---|
| Requirements, section 8 | The factory pins and installs its own Archon; one command updates both |
| Requirements, section 10, "Host commands never trust the worktree" | The factory and Archon are compiled without automatic loading of `.env` and `bunfig.toml`, with escape tests. The other items there belong to pieces 7 to 9 |
| Requirements, section 10, "Host defaults" | Telemetry off for Archon. The rest is piece 4 |
| Requirements, section 10, "Versions are pinned" | Archon is pinned. For sbx, decided on 15 December 2026: warn on an untested version, do not refuse |
| Requirements, section 12 | Archon is used only through its command line at run time |
| Build plan, build decisions 1 and 2 | Compiled program, pinned Archon, update with smoke test, sbx version check |
| Red team finding 2 | The part about `.env` and `bunfig.toml`, including its open check on how Archon's release is built |
| Red team finding 18 | The smoke test checks that telemetry is off after every update. Sandbox defaults are added by later pieces |

## Capabilities

### New Capabilities

- `factory-release`: what a factory release contains, how it is pinned and verified, and who publishes it.
- `factory-installation`: installing the factory on a machine, its folder, and what it leaves alone.
- `factory-update`: updating the factory and Archon together, the smoke test, and keeping the previous version.
- `engine-environment`: the environment in which the factory starts Archon.
- `sandbox-compatibility`: checking the installed sbx version against the versions the factory was tested with.

### Modified Capabilities

None. There are no specs yet.

## Impact

- **New code.** The first code in the repo: a TypeScript project on Bun, the `wozka` command, build scripts, an installer script and a GitHub Actions release workflow.
- **Dependencies.** Bun 1.4.5 at build time, the version Archon pins. The build job checks out Archon's source and installs its dependencies. Users need neither Bun nor Archon.
- **User's machine.** A new folder `~/.wozka`, and a line for the developer to add to their `PATH`. Nothing else is written.
- **Third-party software.** The release redistributes Archon, which is under the MIT licence, so its licence text ships with it.
- **Design docs.** `requirements.md` still says that sbx is pinned and lists the licence as undecided. Both lines need updating to match the decisions of 15 December 2026.
