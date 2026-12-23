# Tasks

## 1. The check

- [x] 1.1 Write `src/config/double-keys.ts` as in decisions 1 and 2: from a text it gives the double key with its two lines, or that a key cannot be checked, or nothing. Done when `test/double-keys.test.ts` finds a double key at the top, in a project, in a list entry (`- repo` and `repo`), in braces, in JSON on one line, with Windows line ends, after a byte order mark, with and without quotes, and `<<` twice, each with the right lines
- [x] 1.2 In the same file, test what has to pass: the same key in two maps, text that looks like a key in a comment, in quotes, in a text over several lines and in a list, an apostrophe in a comment, a merged value that is overridden, an anchor used twice, an empty file, and one with only comments. Done when they pass, and `? people`, `*name :` and `{people}` give "cannot be checked"
- [x] 1.3 Add the random test of decision 1 with a fixed seed and the five forms, small enough to take under 5 seconds. Done when no valid file is refused, every planted double key is found, and a check that looks at the top level only makes it fail. If a form shows a wrong refusal or a missed key, fix the search within the specs and record the deviation in `design.md`

## 2. Where the file is read

- [x] 2.1 Add the function of decision 3 to `src/config/machine.ts` and use it in `readMachineConfig`, with the message of decision 4. Done when `test/machine-config.test.ts` covers each scenario of the delta for `machine-configuration` except the one with the watcher, the escape with its control, and a double key whose value is a private key and is not shown
- [x] 2.2 Use it in `planChange`, also for the text it made, and in `shownConfig`; remove `keyThereTwice` and `topKeys`. Done when `test/config-change.test.ts` covers the delta for `configuration-changes` for the command, every style in `STYLES` still passes, and the existing cases with `interval` twice are kept with the new message
- [x] 2.3 The MCP server gives the same message and makes no request. Done when `test/mcp-tools.test.ts` shows it for the settings and for a change
- [x] 2.4 A running watcher: a double key that is saved between two passes. Done when a test shows that no run starts and no comment is posted while it is there, that the message is said, and that work goes on once the file is corrected

## 3. Docs and checks

- [x] 3.1 Update `docs/configuration.md`: the double key and the plain form of a key under "What is refused", and the sentence on "a file with a key twice" under the command. Add a dated line to the local `docs/factory/configuration.md`. Done when the docs name the new behaviour and every YAML example in `docs/` passes the check in a test
- [x] 3.2 Run `bun run typecheck`, `bun run test:timings` and `bun run test:e2e`. Done when all pass, no test file takes over four minutes, and `openspec validate refuse-duplicate-config-keys --strict` is valid
