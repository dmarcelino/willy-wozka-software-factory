# Tasks

## 1. Shared part

- [x] 1.1 Add the command type with parsing, argument checks and generated help in `src/cli/command.ts`. Done when tests with made-up commands cover an option with and without a value, a required, an optional and a surplus argument, and an internal command, and the type check refuses reading an undeclared option
- [x] 1.2 Add finding the command, `help`, `--help` and `-h`, and the exit codes of design decision 4 in `src/cli.ts`. Done when tests with made-up commands cover every row of that table, an error from inside a command whose code starts with `ERR_PARSE_ARGS` ends with 1, and `run` is not called when help is asked for next to a wrong option

## 2. Existing commands

- [x] 2.1 Move `version` over and add `wozka --version`. Done when the existing tests in `test/cli-version.test.ts` pass unchanged and a test shows that both forms give the same output and exit code
- [x] 2.2 Move `install` and `update` over, with their signal handling. Done when `test/install-update.test.ts` passes unchanged, and tests show that `wozka update --from <place> --help`, `wozka update --nope` and `wozka update 1.2.0` leave a factory folder untouched
- [x] 2.3 Move `smoke-test` over as an internal command and remove the old `switch` and usage text. Done when `test/smoke-test.test.ts` passes unchanged and `smoke-test` is missing from `wozka help`
- [x] 2.4 Add tests over the real list of commands: names are unique, no command declares `--help` or `-h`, every public command is in `wozka help`, and `wozka help <command>` equals `wozka <command> --help`. Done when they pass, and fail for a list with a duplicate name
- [x] 2.5 Add tests for the `--json` and output rules of the `command-line` spec: `wozka version --json` is one document, a made-up command that fails with `--json` leaves standard output empty, and the sbx warning of an installation is on standard error. Done when they pass

## 3. Docs

- [x] 3.1 Name `wozka help` in the README. Done when the command shown there runs as written, from source
- [x] 3.2 Record the departure in pieces 2, 7 and 8 of the build plan in `docs/factory/`, which git ignores. Done when the two commands are listed under pieces 7 and 8, with the date of the decision

## 4. Integration check

- [x] 4.1 Run the type check, all tests, and the end-to-end tests with the real Archon (`docs/releasing.md`, "Build one locally"). Done when all pass, including the update between two builds and the existing escape tests
- [x] 4.2 Compile the factory and run `wozka help`, `wozka help update` and `wozka update --help` from a folder that is not the repo, with `WOZKA_HOME` naming a folder that does not exist. Done when all three show the help, exit with 0 and create nothing
