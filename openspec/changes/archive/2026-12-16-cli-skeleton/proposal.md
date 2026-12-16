# Proposal

## Why

Almost every later piece adds commands to `wozka`. Today there is one hand-written usage text, options that are described apart from the code that reads them, and no help for a single command: `wozka update --help` is refused as an unknown option. Settling how commands are declared, documented and how they report comes before there are many of them.

This is piece 2 of `docs/factory/build-plan.md`.

## What Changes

- **One way to declare a command.** A command states its name, summary, arguments and options in one place. Parsing and help both come from that, so they cannot disagree.
- **Help per command.** `wozka help <command>` and `wozka <command> --help` show what a command does and what it accepts. Asking for help never runs the command.
- **Shared rules for all commands.** What goes to standard output and what to standard error, what `--json` promises, and what the exit codes mean.
- **Shorter usage errors.** A mistake shows the error and where to find help, instead of the whole usage text.
- **`wozka --version`** does the same as `wozka version`.
- **Existing commands move over.** `version`, `install`, `update` and the internal `smoke-test` behave as before, apart from the points above.

### Departure from the build plan

The build plan also puts two commands in this piece: approving a repo's files and opening a ticket's sandbox shell. Decided by the maintainer on 16 December 2026: they come with the pieces that give them something to work on.

| Command | Comes with | Because it needs |
|---|---|---|
| Approve a repo's files | Piece 8, repo guard | The rule for what is approved, the factory's clones (piece 6) and a place to keep approvals (piece 5) |
| Open a ticket's sandbox shell | Piece 7, sandbox driver | A ticket's sandbox, and the record of which one it is (piece 5) |

Until then `wozka` does not mention them.

Out of scope:

- Those two commands, and the functions requirements section 11 lists for the command line. Each comes with its own piece, the remaining ones with piece 21.
- Asking the developer a question at the terminal. No command needs it yet.
- Groups of commands, such as `wozka config set`, and shell completion.

### Requirements and findings covered

| Source | What this change implements |
|---|---|
| Requirements, section 11 | The base for the optional command line. None of the functions listed there |
| Build plan, piece 2 | The skeleton, and install and update on it. Not the two commands above |
| Requirements, section 10 | Nothing new, so no new escape test. The existing ones have to keep passing |
| Red team review | No finding is closed by this change |

## Capabilities

### New Capabilities

- `command-line`: how the `wozka` command behaves whatever the command is: help, wrong usage, output and exit codes.

### Modified Capabilities

None. What `version`, `install` and `update` do stays as specified.

## Impact

- **Code.** `src/cli.ts` is split: one file per command, plus the shared part. The installation and update code in `src/commands.ts` and below does not change.
- **Compatibility.** `wozka version --json` and `wozka smoke-test` are what two factory versions use to understand each other during an update (`docs/smoke-test.md`). Their arguments, output and exit codes stay the same.
- **Dependencies.** None added.
- **Docs.** The README names the help command. The build plan gets the departure above; it is kept outside the public repo.
