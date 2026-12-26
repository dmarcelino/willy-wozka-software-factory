# Credentials

The factory works with credentials of yours: a [GitHub token](github.md) for each repo, a [Jira token](jira.md) for each site, the [private key of a GitHub App](github-app.md) and [secrets for builds and tests](sandboxes.md#secrets). They are in one place on your machine, and this page is about that place. The code is in `src/credentials/`.

## Store one

```bash
wozka credential set github-token github.com/acme/webshop
wozka credential set jira-token acme.atlassian.net
wozka credential set secret npm-token
```

Each asks for the value in your terminal and does not show what you type or paste. It takes the place of another of that name. Afterwards the command says where the value is. A token that the factory would not use, such as a classic one of GitHub, is refused with the reason, and nothing is stored.

Never put the value into the command itself. The history of your shell would keep it, so the command refuses an argument too many without repeating it.

The key of a GitHub App is in a file already, and has a command of its own: `wozka app-key 123456 <file>`.

To remove one:

```bash
wozka credential remove github-token github.com/acme/webshop
```

This removes it from your machine only. Delete a token where it came from too. On Linux, when no keyring can be reached, only a private file can be removed, and the command says that the value may still be in a keyring. When there is no file either, it fails.

A secret is stored as you type it, with a space at its beginning or end, and the command says so. Around a token such a space is left out.

## Where they are

| Your machine | Place |
|---|---|
| macOS | The keychain, and nothing else |
| Linux, with a keyring that your session reaches | The keyring of the desktop |
| Linux, without one | A private file for each credential, in `~/.wozka/credentials/` |

You do not choose. On Linux the factory asks the session's bus whether there is a keyring:

| What it finds | Storing | Reading |
|---|---|---|
| An open keyring | In the keyring. A private file with the old value is deleted | From the keyring |
| No keyring: no session bus, no program for keyrings, or no keyring was ever made | In a private file | "There is no …", and that no keyring could be reached |
| A locked keyring | Refused | Refused |
| No clear answer: nothing within 10 seconds, or a program is missing | Refused | Refused |

It never writes a file because a keyring is locked: a value would then lie unencrypted on the disk although you have a place for it. A private file that is there is read first, so a locked keyring does not stop what is in a file.

Reading never opens a window and never waits for a password. A step of a run fails instead, and says what to do.

**On Linux the keyring needs two programs:** `busctl` from the package `systemd`, which Ubuntu has, and `secret-tool`:

```bash
sudo apt install libsecret-tools
```

### Unlock a keyring

Sign in to the desktop: that usually opens the keyring. Or open "Passwords and Keys" there and unlock it. Over SSH it usually stays locked. So on a machine that you use both ways, a run that you start over SSH may find it locked.

## The private files

They are at `~/.wozka/credentials/<service>/<name>`, with `/` in a name written as `%2F`:

| Credential | File |
|---|---|
| GitHub token for `github.com/acme/webshop` | `~/.wozka/credentials/wozka-github/github.com%2Facme%2Fwebshop` |
| Jira token for `acme.atlassian.net` | `~/.wozka/credentials/wozka-jira/acme.atlassian.net` |
| Key of the GitHub App 123456 | `~/.wozka/credentials/wozka-github-app/123456` |
| Secret `npm-token` | `~/.wozka/credentials/wozka/npm-token` |

The folders have the mode 700 and the files 600, whatever your umask is.

**They protect from** other accounts on the machine, and from agents: no sandbox gets this folder. The factory reads and writes nothing there when another account could read or change it, or when a link is in the place of a file or folder.

**They do not protect from** a program that runs as you, from root, or from whoever gets a copy of the disk or of your home folder. The files are not encrypted, because a key for them would have to lie next to them. A keyring or the keychain is better against a copy of the disk. Neither keeps out a program that runs as you while it is open.

**Backups.** The backups that the factory makes of its own state do not hold them. A backup that you make of your home folder does. Leave out `~/.wozka/credentials`, or treat that backup as you treat the tokens.

### When others could read one

The factory refuses such a file and names the command that repairs its rights, for a file or for a folder:

```bash
chmod 600 ~/.wozka/credentials/wozka-github/github.com%2Facme%2Fwebshop
chmod 700 ~/.wozka/credentials
```

That is only half of it: somebody may have read the value before. Make a new one where it came from, delete the old one there, and store the new one with `wozka credential set`. The factory does not repair the rights by itself, so that you know of it.

## On macOS

Values that you stored with `security` before this command existed are used as before.

**A value that you typed at the question of `security` itself was cut after 128 characters,** without a word about it. Tokens of Atlassian are longer. When a site refuses such a token, store it again with `wozka credential set`, which has no such limit. It takes values up to about 1,900 characters.

## What was not tried

- **(unverified)** A real desktop session on Linux, with the keyring that signing in opens, and a window of the keyring.
- **(unverified)** KDE Wallet and other keyrings than GNOME's. The factory uses the interface that they share, the Secret Service, and expects them to answer in the same way.
- **(unverified)** The keyring of GNOME outside of a test. The tests with the real `busctl`, `secret-tool` and `gnome-keyring-daemon` passed on Ubuntu 24.04, with a bus and a keyring of their own ([testing.md](testing.md)).
