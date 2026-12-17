# Tasks

"The table" in group 1 is the one under "To try first" in `design.md`. Sandboxes for trials and tests are named `wozka-check-...` or belong to a factory in a temporary folder, and are removed afterwards. No task changes a rule, setting, secret or sign-in of sbx that holds for all sandboxes.

## 1. Try first

- [x] 1.1 Try the questions of the table about the network: private ranges and `internal`, a method that does not exist, Claude Code without `platform.claude.com`, and whether a rule for `OPTIONS` hinders a package manager. For the machine rules, use what the machine has, or the stand-in's form of them where a real one would have to be added. Done when each answer is in the table of facts in `design.md` with its basis, and the design and specs follow from it
- [x] 1.2 Try the questions of the table about Archon and Claude Code, with the real Archon and a script in the place of Claude Code where no model is needed: when the next host step begins, whether the use in a `result` event includes earlier steps of a continued conversation, and whether a conversation survives a stop right after the result. Done when each answer is in the table of facts, and decision 8 follows from it
- [x] 1.3 Find out which sites sbx uses each stored credential for, from its documentation. Ask the maintainer for a machine or account with a GitHub token made for this before trying what happens with one. Done when decision 4 names the source of the table, and the question about the token is answered, or recorded as not tried with the start refused on such a machine
- [x] 1.4 When an answer contradicts a requirement, stop and ask the maintainer. Done when the specs hold no requirement that a trial has shown to be impossible, and `openspec validate sandbox-driver --strict` passes

## 2. The driver

- [x] 2.1 Let `src/exec.ts` run a program with input and output that keep flowing, and in the user's terminal, beside the way it does now. Done when tests show that a large output arrives unchanged while the program runs, that input reaches it, that a signal is passed on, and that all existing callers behave as before
- [x] 2.2 Write `src/sandbox/driver.ts` and `src/sandbox/sbx-driver.ts` (decision 1), and add the image by digest to `pins.json`. Done when tests with the stand-in cover every call, a sandbox that is not there, one that does not stop, and a time limit, and when a test shows that no file outside `src/sandbox/`, `src/check-sandbox.ts`, `src/sandbox-defaults.ts` and `src/sbx.ts` starts sbx
- [x] 2.3 Teach `test/stand-in-sbx.sh` the new calls and cover them in `test/sbx-contract.ts`. Done when the contract tests pass against the stand-in and against the real sbx, including which methods sbx knows in a rule, that a published port is on the loopback address only, and that it opens again after a stop
- [x] 2.4 Add the table and its file in `src/state/`, and its lines in `docs/state.md` (decision 3). Done when tests show that a store of the previous form keeps what it holds, that a ticket gets at most one sandbox of each kind, and that an unknown state is an error

## 3. The list of sites

- [x] 3.1 Turn sites into rules in `src/sandbox/sites.ts` (decision 4), without the narrowing of patterns. Done when unit tests cover both kinds of access, sites of the kit and the machine that are not on the list, the host's own addresses, and that the same input always gives the same rules
- [x] 3.2 Narrow the patterns of the machine. Done when tests cover every scenario of "A rule that cannot be narrowed stops the sandbox", `*.` and `**.` patterns, listed names of one to three letters in front, two listed names under one pattern, the bare domain as a listed name, upper case, a form that is refused with a message that names rule and site, and every preset against a recorded copy of the "Balanced" list. A test in the sandbox suite compares the result with the answers of the real sbx
- [x] 3.3 Set the rules on a sandbox, with the block on `**` removed last and put back before a change. Done when a test for "Closed until the list is in force" stops a process after each call to sbx and shows that the rules in force then allow nothing outside the list, and that the next start completes them
- [x] 3.4 Refuse a list with a site that belongs to another stored credential (decision 4). Done when tests with the stand-in cover both scenarios of "No other stored credential is used" and a service that is not in the table
- [x] 3.5 Write the test at every start (decision 5) and move `expectBlocked` out of `src/smoke-test.ts` for both. Done when tests cover every scenario of "Tested at every start", also with a rule that was added by hand and with a log that lacks an attempt, and when the time it takes with the real sbx is written in `design.md`
- [x] 3.6 Add the escape tests to the sandbox suite: a site that is not on the list, one the kit allows, the connectors, the host by the names and addresses of the smoke test and by a listed name that leads to it, sending a package to a registry with a token, the registry past the proxy, and a false key for Claude through the proxy and past it. Done when together they cover every scenario of "Only the sites on the list", "Package registries are for reading" that is about sending, "Only the developer's credential reaches Claude", "The host stays out of reach" and the changed "No network", each passes on a compiled build, and each fails when the rule it is about is left out

## 4. A ticket's sandbox

- [x] 4.1 Write, check and restore the `.git` file in `src/sandbox/git-file.ts` (decision 2). Done when tests for "The host's `.git` file is checked and restored" cover another text, a missing file, a folder with content, a link to a file and to a folder elsewhere, a file that cannot be read, and that nothing outside the worktree changes in any of them
- [x] 4.2 Add the two locks (decision 9) for steps, updates and removals. Done when tests with several processes for "One step at a time" show that two steps of one ticket take turns, that steps of two tickets run at the same time, and that a killed holder blocks nobody
- [x] 4.3 Write `openTicket` without tools (decision 3), including the sandbox's own git repo. Done when tests cover every scenario of "One sandbox per ticket", "Only the worktree is shared", "The agent has a git of its own", "A sandbox that is gone or half made is made again" and "Not without a Claude sign-in", with a process that is killed at each step of making
- [x] 4.4 Write `updateTicket` and `endTicket`, and the test that nothing else in `src/` calls the worktree functions. Done when tests cover every scenario of "The sandbox goes before the worktree", and the one about an update in "Nothing runs in the sandbox while the host works", with a process that is killed at each step
- [x] 4.5 Add the escape tests to the sandbox suite: as root, mount the worktree again and unmount the hidden file, then write another address into `.git`, replace it by a link and by a folder. Done when the host's file is right again before the call returns, a program planted behind it does not run in the git calls that follow, a control shows that it would run without the check, and the place of the clone is empty in the sandbox
- [x] 4.6 Write `sweep` (decision 11). Done when tests cover every scenario of "Leftovers are swept up" with sandboxes of another factory and of the developer present, and each row of the table in decision 11
- [x] 4.7 Start `docs/sandboxes.md` with the life of a sandbox, the list of sites, what is tested at every start, what stays open, and what a caller has to do. Update `docs/worktrees.md` and "What a sandbox can reach" in the README. Done when the example in it runs as written in a test

## 5. Tools

- [x] 5.1 Recognise the presets and read the versions from the base branch (decision 6). Done when tests cover every scenario of "Presets follow from the repo's files", each version file, the order between them, ranges, text that is no version, such as a command or an option, and files under `node_modules` and `vendor`
- [x] 5.2 Read and check `.wozka/sandbox.yaml` (decision 7). Done when tests cover every scenario of "A repo can ask for more" and "Only what the developer approved", each row of the table in decision 7, a file that is a link, and a YAML file with anchors that would grow very large
- [x] 5.3 Pin `mise` in `pins.json` and install the tools in `src/sandbox/toolchain.ts` (decision 6). Done when tests cover every scenario of "Versions come from the repo", "Sites for installing are closed again" and "Changed needs give a new sandbox", a wrong SHA-256, and a `mise.toml` in the repo that would run a command, with a control that it does run elsewhere
- [x] 5.4 Set up Java's keystore and Maven's settings, and Gradle's if it needs them. Done when the sandbox suite, for the scenario "Installing a package", installs a small public package with npm, pnpm, Yarn, Bun, pip, uv, Maven, Gradle, `mvnw` and `gradlew`, with only the sites of the preset open
- [x] 5.5 Describe the presets, the version files, `.wozka/sandbox.yaml`, and that `npm audit` does not work, in `docs/sandboxes.md`. Measure how long a first start takes per preset. Done when the example file there passes the check in a test, and the measured times are in `design.md`

## 6. Agent steps

- [x] 6.1 Write the internal command `agent-step` and `src/sandbox/agent-step.ts` (decision 8), without tokens. Done when tests with the stand-in cover every scenario of "Nothing runs in an unknown folder" and "Little is passed in", that the bypass mode is replaced, that a file of the host in the arguments is refused, and that the output stays open until the sandbox is stopped and `.git` is checked
- [x] 6.2 Stop the sandbox when the program is cancelled or killed. Done when tests for "Cancelling ends the agent" show for SIGTERM, SIGINT and SIGKILL that the sandbox is stopped and the next call checks `.git`
- [x] 6.3 Make `bin/claude` in `prepareHome` and set `CLAUDE_BIN_PATH` in `src/archon.ts`. Done when tests cover every scenario of "Archon gets the factory's Claude Code", and the check `Claude provider` of the smoke test still passes
- [x] 6.4 Record the tokens (decision 8). Done when tests cover every scenario of "Tokens are recorded", a step with two models, one that continues a conversation, one that failed, output that is no JSON, and figures that are negative or no numbers
- [x] 6.5 Add tests with the real Archon and a script in the place of Claude Code in the sandbox: a host step after an agent step, two agent steps at once, a cancelled run, and a script that leaves a program behind which keeps changing files. Done when they cover every scenario of "Agent steps run in the sandbox of their ticket" that needs no model, the host step never sees a running sandbox, and all pass on a compiled build
- [ ] 6.6 Add tests with the real Claude Code and the smallest model, behind `WOZKA_TEST_MODEL=1`: a step that runs a command, one that continues a conversation, and no connectors. Done when they cover "Connectors are off in Claude Code too", "Works where the bypass mode is forbidden" and "Continuing a conversation", follow "No model without asking", and `docs/testing.md` says what they use

## 7. The light sandbox

- [x] 7.1 Write the files of a commit into a folder in `src/worktree/` (decision 12). Done when tests show the same files as a worktree of that commit, pointers for LFS files without a download, links kept as links, no `.git`, and that no hook or filter from the repo runs
- [x] 7.2 Write `openTriage` and `endTriage`. Done when tests cover every scenario of "Light sandbox for triage" and "Triage has no secrets", with root in the sandbox suite, and when the copy and the sandbox are gone after a process was killed at each step and `sweep` has run

## 8. Secrets

- [x] 8.1 Write `src/keychain.ts` (decision 10). Done when tests with a stand-in for `security` cover every scenario of "Values stay in the keychain", a value, a missing one, one with a line break, and that no message holds a value. A test with the real keychain only asks for a name that does not exist
- [x] 8.2 Add the secrets that the proxy puts in. Done when the sandbox suite shows every scenario of "Added on the way out" and "Secrets end with the sandbox", with a made-up value and a public site that echoes a request, and when a new value is used at the next start
- [x] 8.3 Add the secrets that are passed in. Done when tests cover every scenario of "Passed into the sandbox" and "No secret unless it is asked for", that `ps` on the host and sbx's description of the sandbox do not show the value during a step, and that each refused name is refused
- [x] 8.4 Describe both kinds in `docs/sandboxes.md`, with what an agent can do with each. Done when the doc says in plain words that an agent can read the second kind and use the first

## 9. The shell

- [x] 9.1 Write `wozka shell` (decision 9). Done when tests with a terminal cover every scenario of "A shell in the ticket's sandbox" and "The ticket is named by its key", and the `.git` file is checked after the shell
- [x] 9.2 Add `--port`. Done when tests cover every scenario of "Ports of the application", two ports, and a port that stays published after a killed shell
- [x] 9.3 Let a run close a shell. Done when tests with two processes cover every scenario of "A run goes first", also when the step starts in the moment between the shell's check and its start
- [x] 9.4 Describe the command in the README and `docs/sandboxes.md`, with the warning about opening a worktree in an editor while an agent works. Done when the help of the command and the docs agree

## 10. Smoke test

- [x] 10.1 Add the checks `ticket sandbox` and `agent step` (decision 13). Done when tests cover every scenario of "The ticket sandbox is tested", each check fails when the protection it is about is left out, and an update that is interrupted during them leaves no sandbox, also when the older factory cleans up
- [x] 10.2 Describe both in `docs/smoke-test.md`. Done when the doc names the checks and the example there still passes as written

## 11. Integration check

- [x] 11.1 Run the type check, the unit tests, the end-to-end tests and the sandbox suite on a compiled build. Done when all pass, or when the summary says what did not run and why
- [x] 11.2 Update between two real builds on a machine where sbx is ready. Done when the new checks are reported as passed, `sbx ls` is empty of `wozka-` names, and the rules, settings and secrets for all sandboxes are the same as before
- [ ] 11.3 By hand, with the maintainer's agreement since it uses their plan: for one small public repo per preset, open a ticket, run one agent step that runs the repo's tests, look at it with `wozka shell --port`, update, and end it. Done when all four work, with the times written in `design.md`
- [x] 11.4 Check which requirement or escape test of requirements section 10 is claimed in `proposal.md`, and that a test exists for each. Done when every row of the table there names its test, or says what is not covered
- [x] 11.5 Record the decisions of `proposal.md` and the results in `docs/factory/`: `requirements.md` sections 7, 10 and 13, `configuration.md` sections 5 and 10, `red-team-review.md` findings 2, 6, 13 and 18, and `build-plan.md`. Done when no passage there still calls them open or unverified. These files are not in the public repo, so they are not part of a commit
