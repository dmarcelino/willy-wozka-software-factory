# Design

## Context

See `proposal.md` for the motivation and the departure from the build plan. The current state:

- `src/cli.ts` (120 lines) holds a `switch` on the command name, one hand-written usage text, and a function per command. Each function calls `parseArgs` from `node:util` with its own options.
- `src/main.ts` passes in the manifest, the environment and two print functions, so the tests run commands without starting a process.
- `src/commands.ts` holds the installation and the update themselves. `test/driver.ts` uses it directly.
- `--help` on a command is refused, because `parseArgs` does not know it.

Tried on 16 December 2026 with Bun 1.4.5 and the project's compiler settings:

- `parseArgs` accepts option entries that carry extra fields, so one table can hold both the parsing rules and the help text.
- The types of the parsed values can be derived from that table. Reading an option that was not declared is a compile error.
- Its errors name the offending option or argument, and their codes start with `ERR_PARSE_ARGS`.

## Goals / Non-Goals

**Goals:**

- A later piece adds a command by adding one file and one line in a list, without touching other commands. Pieces that are built side by side then do not collide.
- An option cannot exist without help text.

**Non-Goals:**

- A general command-line framework. The skeleton holds what today's commands use.

## Decisions

### 1. A command is a declared value

```ts
export const update = command({
  name: 'update',
  summary: 'Update the factory and its Archon to the latest release',
  options: {
    from: { type: 'string', value: 'place', help: 'Take the release from a folder or URL instead of GitHub' },
  },
  async run({ values, context }) { /* returns the exit code */ },
});
```

| Field | Meaning |
|---|---|
| `name`, `summary` | Used in the list of commands |
| `details` | Optional further text for the command's own help |
| `arguments` | Optional list, each with a name, help text and whether it may be left out. `help` itself needs one |
| `options` | What `parseArgs` takes, plus `help` and the name of the value |
| `internal` | Left out of the list. Its own help still works and says that it is internal |
| `run` | Gets the parsed values, the arguments and the context, and returns the exit code |

The help text is generated from this. The check for missing or surplus arguments is in the shared part too.

- **Alternative: a library such as commander or yargs.** It would bring subcommands and completion, which nothing needs yet, and a dependency inside a program that holds the developer's rights. `parseArgs` already does the parsing.
- **Alternative: keep the `switch` and add help by hand.** Least work now, but the help and the parser drift apart as commands are added.

### 2. One file per command

```
src/cli.ts              the list of commands, finding the command, errors and exit codes
src/cli/command.ts      the type, the parsing and the help text
src/cli/version.ts
src/cli/change.ts       install and update, which share their options and signal handling
src/cli/smoke-test.ts
```

`help` stays in `src/cli.ts`, because it needs the list. `runCli` takes the list as an optional last argument, so tests can use made-up commands for what no real command does yet, such as a required argument or a failure with `--json`.

### 3. Help is looked for before anything is parsed

The shared part looks for `help` as the first word, or `--help` or `-h` anywhere up to a `--`. If it is there, the help is printed and neither `parseArgs` nor `run` is called. `help` is therefore described like a command, for the list and its own help, but never run as one. That is why help works next to a mistake, and why it cannot start an update. `--help` and `-h` are reserved: declaring them as a command's own option is an error, shown by a test over the real list.

### 4. Errors decide the exit code

| What happened | Exit code | Standard error |
|---|---|---|
| `run` returned | What it returned | What the command wrote |
| `parseArgs` refused, unknown command, wrong number of arguments | 2 | The error, then `See: wozka help <command>` |
| Anything else was thrown | 1 | `Error: <message>` |

Wrong usage gets an error class of its own. Errors of `parseArgs` are turned into it where `parseArgs` is called, so an error with a similar code from inside a command is not mistaken for wrong usage.

With `--json`, a command prints its one document as its last step. A command that fails before that has printed nothing, so no buffering is needed. `smoke-test` is not bound by the `--json` rule: it has no such option, and always prints its report, also when a check failed.

### 5. What two versions agree on stays as it is

An installed factory calls `wozka version --json` and `wozka smoke-test --scratch <folder> [--backup <folder>]` on the version it is about to install. The existing tests for both stay unchanged, and the end-to-end tests run an update between two builds.

## Risks / Trade-offs

- **[A thin piece: it adds no new function for the developer]** → Accepted with the decision to move the two commands. It is worth doing first because it is cheap with four commands.
- **[The rules meet commands they were not made for]** → A shell in a sandbox passes on the exit code of what ran inside, and a long-running poller has no single result. The pieces that add them may need to change the `command-line` spec.
- **[Scripts that read the old usage error]** → Nothing is released yet, so there are none to break.

### For later pieces

These follow from decisions already taken, and are not built or tested here:

- Approvals and changes to security settings have to be confirmed by the developer at the terminal (requirements section 10, red team finding 7). An option that skips the question would let any program running as the developer approve. A program can also imitate a terminal, so a check for one is not proof of a person. Piece 8 has to weigh both.
- Text from a repo or a ticket can hold control characters that change what a terminal shows. A command that shows such text, such as a diff to approve, has to make them visible first.
