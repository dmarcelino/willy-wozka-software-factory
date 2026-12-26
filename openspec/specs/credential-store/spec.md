# credential-store Specification

## Purpose

Defines where the developer's credentials are kept on each platform, how the factory chooses the place, what protects a credential that is kept in a file, and how the developer stores and removes one.

## Requirements

### Requirement: The place follows the machine
On macOS the factory SHALL keep credentials in the keychain only. On Linux it SHALL keep them in the keyring of the desktop, and in a private file in the factory's folder when there is no keyring to reach. It SHALL choose by itself and SHALL say after storing which of them it was. Where another spec names the keychain, on Linux the keyring or the private file is meant.

#### Scenario: A desktop with an open keyring
- **WHEN** the developer stores a token on Linux and the keyring is open
- **THEN** it is in the keyring, no file holds it, and the message says that it is in the keyring

#### Scenario: A server without a keyring
- **WHEN** the developer stores a token on Linux in a session that has no keyring
- **THEN** it is in a private file, and the message names the file and says that it is not encrypted

#### Scenario: A keyring program without a keyring
- **WHEN** the keyring program is installed and no keyring was ever made
- **THEN** the token is stored in a private file

#### Scenario: macOS
- **WHEN** the keychain of macOS refuses to store a credential
- **THEN** the command fails, and no file holds the credential

### Requirement: Never to a file instead of a keyring that is there
On Linux the factory SHALL store nothing when the keyring is locked, when it cannot tell whether there is one, or when a program it needs for the keyring is missing. It SHALL say which of these it is and what to do.

#### Scenario: Escape: a locked keyring
- **WHEN** the developer stores a token while the keyring is locked
- **THEN** the command fails and says how to unlock the keyring, and no file in the factory's folder holds the token
- **AND** control: without a keyring the same command writes the file

#### Scenario: The keyring does not answer
- **WHEN** the keyring gives no answer within 10 seconds
- **THEN** the command fails and says so, and nothing is stored

#### Scenario: The program for the keyring is missing
- **WHEN** there is an open keyring and `secret-tool` is not installed
- **THEN** the command fails and names the package to install, and nothing is stored

### Requirement: A stored credential is the one that is read
After storing, the factory SHALL read the credential back and SHALL fail when it is not the same. A credential SHALL be in one place only: when it goes into the keyring, the copy in the file SHALL be gone, or the command SHALL fail and say that the old value still counts.

#### Scenario: Stored again after a desktop was installed
- **WHEN** a token is in a private file and the developer stores a new one while the keyring is open
- **THEN** the new one is in the keyring and used, and the file is gone

#### Scenario: The old copy cannot be deleted
- **WHEN** the new token is in the keyring and the private file with the old one cannot be deleted
- **THEN** the command fails and names the file

#### Scenario: Too long for the keyring
- **WHEN** a value is longer than the keyring stores in one piece
- **THEN** the command fails, and no shortened value stays in the keyring

### Requirement: Reading never waits for a person
Reading a credential on Linux SHALL NOT open a window or wait for a password. A credential that is not found SHALL be told apart from a keyring that is locked or cannot be reached.

#### Scenario: Locked during a run
- **WHEN** a step needs a token and the keyring was locked in the meantime
- **THEN** the step fails within 10 seconds and says that the keyring is locked and how to unlock it, and no window opens

#### Scenario: Not found without a keyring
- **WHEN** no file holds the token and there is no keyring to reach
- **THEN** the message says that the token is not stored, that no keyring could be reached from here, and the command that stores it

#### Scenario: Not stored
- **WHEN** the keyring is open and does not hold the token
- **THEN** it is treated as a missing token

### Requirement: Only the developer can read the private file
A private file SHALL belong to the developer's account, and no other account SHALL be able to read or write it or its folder. The factory SHALL refuse to read or write one for which this does not hold, or that is a link, and SHALL name the command that repairs its rights. It SHALL NOT repair them by itself.

#### Scenario: Escape: readable by others
- **WHEN** a private file can be read by the group
- **THEN** the credential is not used, and the message names the file and the command, and says that a value others could read should be replaced
- **AND** control: with rights for the developer only it is used

#### Scenario: Escape: a link in its place
- **WHEN** a link to another file is in the place of a private file, or of the folder that holds them
- **THEN** nothing is read or written through it
- **AND** control: a plain file there is read

#### Scenario: Any umask
- **WHEN** the developer's umask lets the group write new files
- **THEN** a private file that the factory writes is still readable and writable by the developer only

#### Scenario: Interrupted
- **WHEN** the command is ended while it writes
- **THEN** the old value or the new one is there, whole

### Requirement: The private file is in nothing that others see
The content of a private file SHALL NOT be in the arguments or the environment of a program, in the state store, in a backup of the factory, in a message or log, or in a sandbox.

#### Scenario: Escape: looking for it from a sandbox
- **WHEN** a program with root looks through its sandbox for the private files and their content
- **THEN** it finds neither
- **AND** control: a file in the worktree with the same content is found

#### Scenario: Escape: during a store and a read
- **WHEN** another program lists the running programs with their arguments while a credential is stored or read
- **THEN** the value is not there
- **AND** control: a value given to a program as an argument is found in the same list

### Requirement: One command stores and removes a credential
`wozka credential set <kind> <name>` SHALL store a GitHub token for a repo, a Jira token for a site, or a secret for builds and tests by its name, in the place of another of that name. `wozka credential remove <kind> <name>` SHALL remove it from every place in which the factory keeps it. The messages of the factory SHALL name this command when a credential is missing or has to be replaced.

#### Scenario: A GitHub token
- **WHEN** the developer runs `wozka credential set github-token github.com/acme/webshop` and types the token
- **THEN** the next step for that repo uses it

#### Scenario: One that a step would refuse
- **WHEN** the developer types a classic GitHub token
- **THEN** the command fails and says why such a token is not used
- **AND** on Linux nothing is stored

#### Scenario: Removed
- **WHEN** the developer removes a token
- **THEN** it is in neither the keyring nor a file
- **AND** when the keyring is locked, the command fails and says that it may still be there

#### Scenario: Stored on macOS before
- **WHEN** a token was stored with `security` before this command existed
- **THEN** it is used as before

### Requirement: The value is typed, and never shown
The command SHALL ask for the value in a terminal and SHALL NOT show what is typed. Without a terminal it SHALL store nothing. It SHALL NOT take a value as an argument, and SHALL NOT repeat one in its message.

#### Scenario: Escape: the value on the command line
- **WHEN** the developer adds the token to the command as an argument
- **THEN** nothing is stored, the message does not show it, and says that it is in the shell's history now and should be replaced
- **AND** control: an unexpected argument of another command is named in its message

#### Scenario: Not at a terminal
- **WHEN** a program starts the command with a value on standard input
- **THEN** nothing is stored, and the message says that a terminal is needed

#### Scenario: Ended while asking
- **WHEN** the developer presses Ctrl-C at the question
- **THEN** nothing is stored, and the terminal shows typed text again
