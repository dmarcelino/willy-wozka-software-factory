# factory-update Specification

## Purpose

Covers moving an installed factory and its Archon to a newer release together, testing that release first, and keeping the working version when something goes wrong.

## Requirements

### Requirement: One command updates the factory and Archon
`wozka update` SHALL move the factory and its Archon together to the latest published release.

#### Scenario: Newer release available
- **WHEN** a newer release is published and the user runs `wozka update`
- **THEN** the factory and its Archon are those of the new release
- **AND** the command shows the old and the new version of both

#### Scenario: Already up to date
- **WHEN** the installed version is the latest published release
- **THEN** the command says so and changes nothing

#### Scenario: Updates are never automatic
- **WHEN** the user runs any command other than `wozka update`
- **THEN** no new version is downloaded or installed

### Requirement: Never to an older version
The update SHALL refuse to install a release older than the installed one, because Archon cannot read data that a newer version has changed.

#### Scenario: Older release requested
- **WHEN** the user asks for a release older than the installed one
- **THEN** the command refuses, gives the reason and changes nothing

### Requirement: No update during a run
The update SHALL NOT start while a ticket is in the middle of a run, and no run SHALL start while the update is in progress.

#### Scenario: A run is active
- **WHEN** a run is running or about to start
- **THEN** the command refuses, lists the active runs and changes nothing

#### Scenario: Tickets that are waiting
- **WHEN** tickets are open but none has an active run
- **THEN** the update goes ahead

#### Scenario: Activity cannot be determined
- **WHEN** the factory cannot find out whether a run is active
- **THEN** the command refuses and says why

#### Scenario: A run is requested during the update
- **WHEN** something asks Archon to start a run while the update is in progress
- **THEN** the run does not start until the update has ended

### Requirement: The new version is tested before it is used
The update SHALL run the smoke test of the new release, including opening a copy of the factory's existing Archon data, before that release becomes active.

#### Scenario: Smoke test passes
- **WHEN** every check passes
- **THEN** the new release becomes active

#### Scenario: Smoke test fails
- **WHEN** any check fails
- **THEN** the previous version stays active with its data unchanged
- **AND** the command names the failed check, shows its output and exits with an error

### Requirement: Smoke test content
The smoke test SHALL check that the factory and Archon report the expected versions, that the providers for Claude and for Codex are accepted, that a workflow of host steps runs to the end, and that Archon's telemetry is off. It SHALL use no model, and SHALL be able to pass when no sandbox can be made.

#### Scenario: Running without sign-in
- **WHEN** the smoke test runs on a machine where nobody is signed in to Claude or Docker
- **THEN** it can pass

#### Scenario: Telemetry came back on
- **WHEN** a new Archon version reports that telemetry is on despite the factory's settings
- **THEN** the smoke test fails

#### Scenario: Codex is not used
- **WHEN** the smoke test runs on a machine whose configuration has no key `codex` and where sbx has no OpenAI credential
- **THEN** it can pass, and it installs no Codex in a sandbox

### Requirement: Return to the previous version after a failed switch
If the new release fails after it became active but before the update ends, the update SHALL restore the previous version together with the Archon data it had.

#### Scenario: New Archon cannot open the real data
- **WHEN** the new release is active and its Archon fails to open the factory's data
- **THEN** the previous version is active again with its data as it was before the update
- **AND** the command reports what happened and exits with an error

### Requirement: An interrupted update leaves a working factory
If the update is interrupted at any point, the installed factory SHALL be either the complete previous version or the complete new one, and the next `wozka update` SHALL finish or undo what was left.

#### Scenario: Interrupted before the switch
- **WHEN** the update is killed before the new release became active
- **THEN** the previous version works
- **AND** the next `wozka update` removes the leftovers and allows runs to start again

#### Scenario: Interrupted after the switch
- **WHEN** the update is killed after the new release became active
- **THEN** the next `wozka update` completes the remaining checks, or restores the previous version if they fail

### Requirement: One update at a time
Only one installation or update SHALL run at a time in a factory folder.

#### Scenario: Second update started
- **WHEN** `wozka update` is started while another one is running
- **THEN** the second refuses and changes nothing

#### Scenario: Lock left by a crashed update
- **WHEN** the process that held the lock no longer exists
- **THEN** a new update can start

### Requirement: The previous version is kept
After a successful update the factory SHALL keep the previous release and the copy of its Archon data, and SHALL remove older ones.

#### Scenario: Two updates in a row
- **WHEN** the factory has been updated from A to B and then from B to C
- **THEN** the files of B and the data copy made before the update to C are kept
- **AND** the files and data copy belonging to A are gone

### Requirement: Sandbox checks run when a sandbox can be made
When sbx is installed, its service is running and someone is signed in, the smoke test SHALL also run its sandbox checks in a sandbox made for them. They SHALL include that a program in the sandbox cannot read a file outside the folder it was given.

#### Scenario: sbx is ready
- **WHEN** an update runs on a machine where sbx is ready
- **THEN** the sandbox checks run
- **AND** the sandbox made for them is gone afterwards

#### Scenario: A sandbox check fails
- **WHEN** a program in the sandbox can read a file outside its folder
- **THEN** the update fails as with any other failed check

#### Scenario: The escape was not attempted
- **WHEN** the command that has to try the escape does not run in the sandbox
- **THEN** the check fails and does not count as passed

#### Scenario: The update is interrupted during a sandbox check
- **WHEN** an update was interrupted while its sandbox existed, and the user runs the update again
- **THEN** that sandbox is removed and no other
- **AND** when sbx is not ready, a warning names the sandbox and the command to remove it, and the update goes on

#### Scenario: Nothing is started for the user
- **WHEN** sbx's service is not running
- **THEN** the smoke test does not start it

### Requirement: Checks that did not run are named
When sandbox checks cannot run, the installation or update SHALL go on, and SHALL show which checks did not run and why. It SHALL NOT report them as passed.

#### Scenario: sbx is not ready
- **WHEN** an update runs while sbx is missing, its service is not running, or nobody is signed in
- **THEN** the update completes with a success exit code
- **AND** a warning names the checks that did not run and the reason

#### Scenario: No sandbox can be made
- **WHEN** sbx is ready but cannot make a plain sandbox, for example because its image cannot be downloaded
- **THEN** the checks are named as not run, with the error sbx gave

#### Scenario: Every check ran
- **WHEN** all checks ran and passed
- **THEN** there is no such warning

### Requirement: The sandbox defaults are tested
The smoke test SHALL include a check for each sandbox default: no network, the host out of reach, the connectors out of reach, and no SSH agent. Each check SHALL make the attempt from inside a sandbox made with the defaults, and SHALL fail when it cannot show that the attempt was made.

#### Scenario: A default no longer works
- **WHEN** an attempt that a default should block succeeds, for example after a change in sbx
- **THEN** the installation or update fails as with any other failed check

#### Scenario: The attempt was not made
- **WHEN** the program that has to make the attempt does not run in the sandbox
- **THEN** the check fails and does not count as passed

#### Scenario: The machine does not allow a default
- **WHEN** a default does not hold because of a machine-wide sbx setting or rule
- **THEN** every check still runs in a sandbox made with the defaults

### Requirement: Defaults that do not hold are shown
When sbx is ready and a sandbox default does not hold on the machine, an installation or update SHALL complete and SHALL warn that no sandbox for a ticket will start, with each reason and, when the developer can solve it, the command that does.

#### Scenario: The service sends telemetry
- **WHEN** an update runs while the telemetry of sbx's service is on
- **THEN** the update completes with a success exit code
- **AND** a warning shows the command that switches it off, and says that it also affects the developer's own sandboxes

#### Scenario: The machine allows a group of names
- **WHEN** an update runs on a machine whose sbx rules allow names with a wildcard, but not every site
- **THEN** the update completes with a success exit code
- **AND** a warning names the rules and what can still leave a sandbox, and does not say that no sandbox will start

#### Scenario: Every default holds
- **WHEN** an update runs on a machine where every default holds and no rule allows names with a wildcard
- **THEN** there is no such warning

### Requirement: The state store is tested before a new version uses it
The smoke test SHALL check that the new version can create a state store, record in it and read it back. When the factory already has one, the check SHALL use a copy of it. The factory's own store SHALL NOT be changed by the test, and the copy SHALL be gone afterwards.

#### Scenario: There is a state store
- **WHEN** an update runs on a factory that has a state store
- **THEN** the new version opens a copy of it before it becomes active
- **AND** after the update the store holds what it held, and no copy is left

#### Scenario: There is none yet
- **WHEN** an installation or update runs on a factory without a state store
- **THEN** the check runs on a new one in the test's own folder
- **AND** no state store is created in the factory's folder

#### Scenario: The new version cannot use it
- **WHEN** the new version cannot open the copy
- **THEN** the update fails as with any other failed check, and the store is unchanged

#### Scenario: The store is damaged
- **WHEN** the installed version cannot copy the state store because it is damaged
- **THEN** the update stops, names the file, and leaves the previous version active

#### Scenario: The store is in use
- **WHEN** another process of the factory writes to the state store while it is copied
- **THEN** the copy holds either all of a change or nothing of it

### Requirement: Git on this machine is tested
The smoke test SHALL check, with the git of the machine, that creating, updating, committing in and removing a worktree runs none of the programs an agent planted in it. The check SHALL fail when it cannot show that the planted programs would have run without the factory's protection.

#### Scenario: Git follows something new
- **WHEN** a planted program runs during the check, for example after a change in git
- **THEN** the installation or update fails as with any other failed check

#### Scenario: The trap does not work
- **WHEN** plain git does not run the planted programs either
- **THEN** the check fails and does not count as passed

#### Scenario: No connection needed
- **WHEN** the smoke test runs without a connection to the internet
- **THEN** this check can pass

### Requirement: Git LFS on this machine is tested
When the machine has `git-lfs`, the smoke test SHALL check that a worktree gets the real content of an LFS file, that a new one is uploaded, and that a program or address planted in the repo is used for neither. Without `git-lfs` the check SHALL be left out without a warning.

#### Scenario: git-lfs is installed
- **WHEN** an update runs on a machine with `git-lfs`
- **THEN** the check runs, without a connection to the internet

#### Scenario: git-lfs is not installed
- **WHEN** an update runs on a machine without `git-lfs`
- **THEN** the update goes on, and nothing is said about LFS

### Requirement: The ticket sandbox is tested
When a sandbox can be made, the smoke test SHALL also make one in the way a ticket gets it. It SHALL check that a program in it cannot change the host's git data unnoticed, that Claude's address cannot be reached past sbx's proxy, that a registry on its list accepts no sending, and that Archon's way to start Claude Code ends up in that sandbox. It SHALL use no model.

#### Scenario: The `.git` file can be changed unnoticed
- **WHEN** a program with root in the sandbox changes the worktree's `.git` file on the host and the new version does not restore it
- **THEN** the update fails as with any other failed check

#### Scenario: Claude Code starts on the host
- **WHEN** the program Archon starts in the place of Claude Code does not answer from the sandbox
- **THEN** the update fails

#### Scenario: The attempt was not made
- **WHEN** a check cannot show that its attempt was made in the sandbox
- **THEN** the check fails and does not count as passed

#### Scenario: The image cannot be downloaded
- **WHEN** the image with Claude Code cannot be downloaded
- **THEN** these checks are named as not run, with the reason, and the update goes on

#### Scenario: Interrupted during these checks
- **WHEN** an update was interrupted while this sandbox existed, and the user runs the update again
- **THEN** that sandbox is removed and no other
