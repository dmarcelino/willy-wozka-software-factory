# Design

## Context

See `proposal.md` for the motivation. The repo holds no code yet, so this change also sets up the TypeScript project.

Facts about Archon that shape the approach. "Source" means read in Archon's source at the pinned commit `3ff489a92`, and at the `v0.19.0` tag where stated. "Run" means shown with the compiled Archon built from that commit (task group 1, 15 December 2026).

| Fact | Basis |
|---|---|
| Archon's build script compiles every program with `.env` and `bunfig.toml` loading switched off, also at `v0.19.0`. A planted `.env` value and a `bunfig.toml` preload had no effect on Archon or the provider, while plain Bun loaded both. This answers the open check in red team finding 2 | Run |
| The compiled Archon works with a provider whose receipt was written at build time, also when `plugins` is a relative link through `current`. A provider of another version is refused with a clear error | Run |
| A workflow with one host step runs to the end with an empty `HOME` and nobody signed in. Nothing is written to `HOME` or `~/.archon` | Run |
| Archon changes its database when a newer version first opens it, keeps no migration ledger, and offers no way back | Source, docs |
| `archon home backup --to <folder>` makes a consistent copy of the database and the files Archon cannot rebuild. It leaves plugins out. It exists at the pinned commit, not in v0.19.0. A copy restored into another home opens, holds included. A home with no database yet is refused (`store_absent`) | Run |
| Providers are separate programs under `<Archon home>/plugins`, each with a receipt file. Their version must equal Archon's | Source |
| `archon provider add` downloads only from Archon's own GitHub release for its exact version. A self-built Archon has no such release. v0.19.0's provider speaks protocol 6, the pinned commit needs 8 | Source |
| `archon hold set` stops new runs on the whole install and survives restarts. It reports whether a hold was already there. A start under a hold waits as a `pending` run and begins when the hold is lifted | Run |
| `archon workflow runs` refuses to work outside a git repo or a registered folder. An empty git repo is enough | Run |
| At start, Archon removes from its own environment every variable named in a `.env` file in its working folder, whatever the value. That includes `ARCHON_HOME` and `CLAUDE_BIN_PATH`. A `.env` with the line `ARCHON_HOME=` moved all of Archon's data to `~/.archon` | Run, source also at v0.19.0 |
| `archon serve` downloads the server and the web UI from Archon's GitHub release for its version | Source |

## Goals / Non-Goals

**Goals:**

- One switch decides which release is active, so there is no state in which the factory and Archon come from different releases.
- A failed test costs nothing: the live data is not opened by the new Archon until the test has passed.
- Moving to Archon 0.20 later changes the build, not the installed layout or the update.

**Non-Goals:**

- Starting Archon for a ticket. Piece 12 does that and reuses the launcher built here.
- Protecting against a compromised GitHub account or release (see Risks).

## Decisions

### 1. Layout: one folder per release, one link to switch

```
~/.wozka/                     only readable by the user (0700)
  bin/wozka                -> ../current/wozka
  current                  -> releases/0.2.0
  releases/0.2.0/
    wozka
    archon/archon
    archon/plugins/           Claude provider and its receipt
    licenses/
  archon-home/                Archon's data, always at this path
    plugins                -> ../current/archon/plugins
  backups/                    copies of Archon's data made by updates
  launch/                     empty git repo, Archon's working folder
  tmp/                        scratch folders, emptied after an update
  lock, update.json           lock and journal
```

Replacing the `current` link with a rename is atomic, and it switches the factory, Archon and the provider together. On macOS 15, opening a file through the link at the very moment of the switch failed once with `EINVAL` in the release build. On macOS 27 it did not happen in 1.5 million reads. The link is never missing, so a command that hits this works when it is run again. A running program is never overwritten.

Archon's data stays at one fixed path, because Archon stores absolute paths in its database.

The lock is a SQLite write transaction on the file `lock`. The operating system drops it when the process ends, so a crash leaves nothing to judge or clean up, and a reused process id cannot matter.

- **Alternative: a data folder per release.** Going back would be only a link change, but the stored paths would break.
- **Alternative: overwrite the files in place and keep the old ones beside them**, as Archon's own `archon update` does. It needs several steps to switch, and an interruption can leave a mix.

### 2. Archon is built from the pinned commit and packed with its provider

The release workflow checks out Archon at the full commit and runs Archon's own `scripts/build-binaries.sh` for `bun-darwin-arm64`. That script refuses a release build without the packaged web UI, so the job builds that too, but it is not shipped. The package holds the `archon` program, the Claude provider and its receipt, and Archon's licence.

- **Version stamp.** `0.20.0-wozka.3ff489a92`. It cannot be mistaken for an official version, and if someone runs `archon provider add` with it, the download fails because no such release exists, instead of fetching an incompatible provider.
- **Receipt.** A build-time script that runs inside the Archon checkout uses Archon's own code to question the built provider and write the receipt. This is the one place that imports Archon code, an exception to build decision 1 that the maintainer approved on 15 December 2026. It runs only in the release build and nothing of it ships, so the factory still talks to Archon only through its command line and API. The build then starts the packaged Archon and fails unless it lists the provider.
- **Alternative: write the receipt with our own code.** It would copy an internal format and the provider's start-up protocol into this repo, for a step that disappears with 0.20.
- **Alternative: run Archon from source on the user's machine**, as the spikes did. It needs Bun and Archon's full dependencies on every machine.

**Moving to 0.20.** The build then downloads the official programs, checks them, and runs `archon provider add claude` in a scratch folder to fill `archon/plugins`. The provider step that build decision 2 asks for after an upgrade is thus done once per release, at build time, and arrives ready on the user's machine.

### 3. The factory program carries the pin

The build makes the Archon package first, then compiles the factory with a manifest inside it: factory version, Archon version and full commit, the package's SHA-256, and the tested sbx versions (`0.56.0` at first). `wozka version --json` prints it.

A release also has a small `version.txt`. The installer and the update read it first, from GitHub's address for the latest release, and then take every other file from that version's own address. A draft is not offered there.

The factory program is checked against the release's `checksums.txt`. The Archon package is checked against the manifest. Both are compiled with `--no-compile-autoload-dotenv` and `--no-compile-autoload-bunfig`.

### 4. The new release tests itself

The installed version downloads, checks and switches. The new version runs its own smoke test, because only it knows what it expects. The contract between two versions is small and has to stay stable: `wozka version --json`, and an internal command that runs the smoke test on given folders and reports by exit code and JSON. `docs/smoke-test.md` lists everything two versions have to agree on.

Smoke test checks, each with a name, a time limit and its output kept for the report:

1. The factory and Archon report the versions and commit in the manifest.
2. Archon accepts the Claude provider: a simulated run (`--dry-run --default-stubs --json`) of a workflow with one agent step completes. It calls no model, and fails when the provider is missing or has another version.
3. Archon reports that telemetry is off.
4. In a scratch Archon home and a scratch git repo, a workflow with one host step runs to the end.
5. On an update: in a second scratch home filled from the backup, Archon opens the data and lists the runs.

`archon doctor` is not used as a pass or fail check. It also judges things that are not set up yet, such as the Claude sign-in. Later pieces add checks to the list.

### 5. Update sequence

| Step | What happens | If it fails |
|---|---|---|
| 1. Lock | Take the lock, finish or undo an interrupted update | Refuse |
| 2. Fetch | Find the latest release, download to a staging folder, check the hashes | Delete staging |
| 3. Quiet | `archon hold set`, then check that no run is `running` or `pending` | Lift the hold, refuse |
| 4. Back up | `archon home backup` | Lift the hold, delete staging |
| 5. Test | Smoke test of the new release on scratch folders | Lift the hold, delete staging |
| 6. Switch | Move staging to `releases/`, replace `current` | Link still names the old release |
| 7. Confirm | The new Archon opens the live data and lists the runs | Switch back, restore the backup, lift the hold |
| 8. Finish | Lift the hold, delete older releases and backups | Report, the new version stays |

The commands, all started from `launch`:

| Purpose | Command | What is read |
|---|---|---|
| Hold | `archon hold set --reason "wozka update" --json` | `alreadySet` |
| Active runs | `archon workflow runs --all --status running --json`, and the same for `pending` | `counts.running`, `counts.pending`, and `runs[].id`, `workflow_name`, `status` for the message |
| Backup | `archon home backup --to <backups> --json` | `ok`, `path`, `database.quickCheck` |
| Lift | `archon hold lift --json` | exit code; lifting when there is no hold also succeeds |

A backup taken during an update contains the hold. Restoring it therefore has to be followed by lifting the hold.

The hold is set before the check, so no run can slip in between. If a hold was already there, the factory leaves it in place at the end. Until piece 5 exists, Archon's run list is the only source for "in the middle of a run". Ticket states can be added to the same check later.

`update.json` records the step, both versions and the backup. Step 1 of the next update reads it: before the switch it undoes, after the switch it runs step 7 again. Going back is a step of its own, so that an interruption there is completed too, and so that the data is never restored a second time after the old version is back in use.

The factory recognizes its own hold by the reason text, not by a note in the journal. A crash between setting the hold and writing the note could otherwise leave a hold that nobody lifts.

Archon has no command to restore a backup. The factory copies the files back that the backup's `manifest.json` names, and removes the newer database's log files first, because SQLite would apply them to the restored database.

Ctrl-C before the switch ends the update through the same way back as a failed check. After the switch it is ignored, because only short steps are left.

The installation is the same sequence without steps 3 and 4. It ends by opening the live data once, so that a database exists for the first backup.

### 6. One launcher for every Archon call

All calls go through one function that takes arguments only. It uses the full path of the active release's Archon, the working folder `~/.wozka/launch`, and an environment built from nothing: `HOME`, `USER`, `LOGNAME`, `TMPDIR`, `LANG`, a fixed system `PATH`, `ARCHON_HOME`, `DO_NOT_TRACK=1` and `ARCHON_TELEMETRY_DISABLED=1`.

`launch` is an empty git repo because Archon's run list needs one. It holds no `.env` and no `.archon/`, and it is never mounted into a sandbox.

### 7. sbx is compared by its client version

The factory reads `sbx version --json` and compares the client version exactly with the list. The client version is present even when the sbx service is not running. There are no version ranges: the factory only claims what was tested.

### 8. Release workflow

Started by a `v*` tag, and by a pull request without the draft job. Third-party actions are pinned by commit, and Bun to 1.4.5.

1. **Build** on an Apple silicon runner, with a read-only token and no secrets, because it runs the install scripts of Archon's dependencies: unit tests, Archon package, factory, then an installation, an update and the escape tests from a local release folder.
2. **Draft**: the only job that may write to releases. It runs no project code, only uploads the files and creates the draft.

`--from <folder or URL>` on `install` and `update`, and `WOZKA_RELEASE_URL` for the installer script, select another release source. The tests use them. All hash checks still apply.

## Risks / Trade-offs

- **[The first releases run unreleased Archon code]** → It is the code the spikes ran on, built here as a compiled program for the first time. Task group 1 showed that the parts this change needs work. The pin moves to 0.20 once it is released.
- **[`checksums.txt` comes from the same release as the files]** → It catches damage, not a compromised release or GitHub account. Whoever can publish a release can run code on every user's machine at their next update. Only a person publishes, and updates are never automatic. Signed releases would close more and are not part of this change.
- **[The factory program is not signed with an Apple developer certificate]** → Files fetched by the installer script carry no quarantine mark and run without a prompt (run). A copy downloaded with Chrome on macOS 27.2 carries the mark, is rejected by `spctl` and does not start, while the same file without the mark does (run).
- **[sbx only warns]** → A factory may run on an sbx version whose isolation was not tested with it. The check at every sandbox start that blocked hosts are unreachable (red team finding 18, piece 7) then carries more weight.
- **[The API server and the console are missing]** → `archon serve` would look for a release that does not exist. A piece that needs them before 0.20 has to add them to the package.
- **[A hold left behind blocks all runs]** → The journal records it, the next `wozka update` lifts it, and the error message names the command to run.
- **[A start that waits during an update]** → It is a process of the old Archon. After the update it goes on with the old program on data the new version may have changed, and if the update goes back, a start made after the backup is gone from the data. Not tested. Piece 12 should not start Archon while the factory's lock is held.
- **[Archon's text output changes between versions]** → JSON is used wherever Archon offers it. A check that cannot read the output fails, which keeps the old version.

### For later pieces: a worktree's `.env` can move agent steps out of the sandbox

An agent can write a `.env` in its worktree. Tested on 15 December 2026 with two stand-ins for `claude`, one as the sandbox wrapper named by `CLAUDE_BIN_PATH` and one where a `claude` on the host would be:

| How the run was started, always with `--cwd <worktree>` from the launch folder | Which `claude` ran the agent step |
|---|---|
| Not detached, `.env` names `CLAUDE_BIN_PATH` | The wrapper |
| Detached (`--detach`), `.env` names `CLAUDE_BIN_PATH` | **The host's** |
| The same, with the wrapper's path also in Archon's own `config.yaml` | The wrapper |
| The same, and `.env` also names `ARCHON_HOME` | The host's was not seen, but data was created in `~/.archon`, so part of the run left the factory's home |
| Detached, wrapper's path in `config.yaml`, and the repo's `.archon/config.yaml` names another path | **The host's** |

A detached run's process starts inside the worktree, which is why it is affected. This change starts no runs in a worktree. Pieces 7, 8 and 12 need to:

- start runs without `--detach`, from the launch folder with `--cwd`;
- set the wrapper's path in Archon's `config.yaml` as a second layer, which is not enough alone;
- have the repo guard cover `.archon/config.yaml` in the worktree, as already decided, and consider `.env` files that name Archon's settings;
- add each row above as an escape test.

## Migration Plan

Nothing is installed anywhere yet. The first release needs a person to publish the draft. To withdraw a bad release, delete it or publish a fixed one with a higher version. Machines that already updated need the fixed one, because the update never goes back to an older version.

## Open Questions

- **May the Claude provider be redistributed?** It contains Anthropic's Claude Agent SDK (0.3.337 in the pinned build), whose licence file says "All rights reserved" and points to Anthropic's legal agreements. Archon publishes the same provider in its own releases, but that does not answer it for this repo. To settle before the first release is published. If the answer is no, the provider has to come from Archon's own release on the user's machine, which is possible from 0.20 on.
