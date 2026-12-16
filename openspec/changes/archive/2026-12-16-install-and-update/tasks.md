# Tasks

Group 1 comes first and can change the design. If 1.1, 1.2 or 1.3 fails, stop and bring the result back before building further. Record the result of each experiment in `design.md`, in place of the "Source" or "Test" it settles. Keep machine details out, because the repo is public.

## 1. Experiments

- [x] 1.1 Build Archon at `3ff489a92` with its own build script for `bun-darwin-arm64`, stamped `0.20.0-wozka.3ff489a92`. Done when `archon version` from an otherwise empty folder shows that version and commit
- [x] 1.2 Write the provider's receipt with a script that runs in the Archon checkout, and place both under a scratch Archon home. Done when Archon lists the Claude provider at the same version with no download
- [x] 1.3 Run a workflow with one host step in a scratch git repo with the built Archon, with telemetry off and nobody signed in. Done when the run ends as completed and its JSON status can be read
- [x] 1.4 Replace the `plugins` folder in the scratch home with a link to a folder elsewhere. Done when 1.2 and 1.3 still pass, or the fallback in design decision 1 is chosen
- [x] 1.5 Try `hold set`, `hold lift`, the run list for `running` and `pending`, and `home backup` on the scratch home, started from an empty git repo. Done when a held start does not run, a backup opens in a second home, and the exact commands and JSON fields are in `design.md`
- [x] 1.6 Start the built Archon in a folder with a planted `.env` and a `bunfig.toml` that preloads a script. Done when it is recorded whether either takes effect, and whether naming `ARCHON_HOME` in `.env` removes it from Archon's environment

## 2. Project setup

- [x] 2.1 Create the Bun and TypeScript project with strict type checking, Bun pinned to 1.4.5, and scripts for test, type check and build. Done when `bun test` and the type check pass on one example test
- [x] 2.2 Add the `LICENSE` file with the licence the maintainer confirms (MIT or Apache 2.0), and name it in `package.json`. Done when both agree
- [x] 2.3 Add a `README.md` that says what the project is, that it is not usable yet, and how to build and test it. Done when the commands in it run as written

## 3. Manifest and version command

- [x] 3.1 Define the manifest (factory version, Archon version and commit, package hash, tested sbx versions) and embed it at build time. Done when unit tests reject a manifest with a missing or malformed field
- [x] 3.2 Add the entry point with `wozka version` and `--json`, and a clear error for unknown commands. Done when tests cover both outputs and the exit codes
- [x] 3.3 Add the sbx version check and show it in `wozka version`. Done when tests with a stand-in for sbx cover: tested, untested, missing, service not running, unexpected output

## 4. Build

- [x] 4.1 Script the Archon package from 1.1 and 1.2: program, provider, receipt and licence. Done when the script fails for a provider Archon does not accept, shown by a test with a wrong version stamp
- [x] 4.2 Script the factory build with `.env` and `bunfig.toml` loading switched off, the package hash embedded, and a local release folder with `checksums.txt` as output. Done when every file in the folder has a matching entry
- [x] 4.3 Escape test: run the compiled factory and the packaged Archon in folders with a planted `.env` and `bunfig.toml`. Done when the test passes, and fails for a factory build without the two flags

## 5. Factory folder and launcher

- [x] 5.1 Create the folder layout with `WOZKA_HOME` support, user-only access, and the atomic switch of `current`. Done when tests show that a relative `WOZKA_HOME` is refused and that a switch never leaves `current` missing
- [x] 5.2 Add the lock and the journal. Done when tests cover a second process, a lock left by a dead process, and a process id that was reused
- [x] 5.3 Add the Archon launcher from design decision 6. Done when tests with a stand-in show the exact environment, the working folder and the full program path
- [x] 5.4 Escape test: run a factory command from a folder with an `.archon/` folder and a `.env` naming `ARCHON_HOME` and `CLAUDE_BIN_PATH`, with `DATABASE_URL` and an API key in the shell. Done when the real Archon uses the factory's home, sees none of them, and `~/.archon` is untouched

## 6. Smoke test

- [x] 6.1 Add the smoke test as a list of named checks with time limits, and the internal command with its JSON report. Done when tests cover a failing check, a check that times out, and output that cannot be read
- [x] 6.2 Add the five checks of design decision 4. Done when they pass against the packaged Archon with nobody signed in, and when telemetry switched on or a wrong provider version makes them fail
- [x] 6.3 Describe in `docs/smoke-test.md` how a later piece adds a check, and the contract between two factory versions. Done when the example check in it passes as written

## 7. Install

- [x] 7.1 Add downloading from GitHub releases or `--from`, with the hash checks. Done when tests cover a damaged file, a missing checksum, an interrupted download and a package that differs from the manifest, each leaving nothing installed
- [x] 7.2 Add `wozka install`. Done when tests cover a first installation, a failing smoke test, an existing installation, and continuing after an interruption
- [x] 7.3 Write the installer script: platform check, download, verification, then `wozka install`. Done when it passes against a local release folder, and stops before downloading the factory on another platform
- [x] 7.4 Check on a Mac whether macOS runs the programs without a prompt after the installer script, and after a download with a browser. Done when both results are in the README's installation section

## 8. Update

- [x] 8.1 Find the latest release and compare versions. Done when tests cover newer, equal, older (refused) and unreachable
- [x] 8.2 Add the hold and the check for active runs. Done when tests cover `running`, `pending`, none, an unreadable answer, and a hold that was already there and stays
- [x] 8.3 Add the backup, the smoke test of the new release and the switch. Done when a failing check leaves the release, the data and the hold as they were
- [x] 8.4 Add the confirmation step and the return to the previous version. Done when a new Archon that cannot open the live data ends with the old version active and its data equal to the backup
- [x] 8.5 Finish or undo an interrupted update. Done when a test kills the update after every step of design decision 5, and each time the factory works and the next update completes
- [x] 8.6 Remove older releases and backups after a success. Done when two updates in a row leave exactly the last two releases and one backup
- [x] 8.7 Document installing, updating, what happens on failure, and lifting a hold by hand in the README. Done when the documented commands run as written

## 9. Release workflow

- [x] 9.1 Add the build job with read-only rights and pinned actions: tests, both builds, then an installation, an update and the escape tests from the local release folder. Done when it passes on a branch without creating a release

## 10. Integration check

- [x] 10.1 On a Mac with no Bun on the `PATH`, install from the local release folder, then update to a second build with a higher version. Done when `wozka version` shows the new version, Archon's earlier run is still listed, and nothing was written outside the factory's folder

## Workflow follow-up

- Before the first release. The maintainer decided on 16 December 2026 to leave these until there is something to release:
  - Settle whether the Claude provider may be redistributed (open question in `design.md`).
  - Try the draft job, the only one that may write releases. It is written but has never run. A test tag should create a draft with every file, and a failing build should create none. Ask the maintainer before pushing the tag.
  - Make that draft by following `docs/releasing.md`, and correct the description where it is wrong.
  - Publishing is the maintainer's step.
- Update `requirements.md` to the decisions of 15 December 2026: sbx warns instead of being pinned, and the licence.
- Pass the results on the worktree's `.env` (end of Risks in `design.md`) to pieces 7, 8 and 12.
- When Archon 0.20 is released, move the pin in a change of its own.
