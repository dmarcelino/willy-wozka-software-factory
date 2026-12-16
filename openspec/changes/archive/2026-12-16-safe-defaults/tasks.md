# Tasks

Group 1 came first and changed the design: one block for everything, no list yet, and no refusal for wildcards other than "every site". Its results are in `design.md`.

## 1. Experiments on the real sbx

- [x] 1.1 Read the rules, the settings and the log as JSON, for the machine and for a plain `shell` sandbox. Done when `design.md` has the fields the factory needs and the rules the sandbox's own kit brings
- [x] 1.2 With the maintainer's OK, allow `example.com` and then every site for all sandboxes, and make one sandbox with and one without a block. Done when `design.md` says which of them reaches what, and the machine's rules are the same as before
- [x] 1.3 Find every name and address through which a sandbox could reach a server on the host's loopback address, with a rule for that one sandbox that allows it. Done when the list to block is in `design.md`, and a sandbox with the block reaches none of them
- [x] 1.4 With a throwaway SSH agent and key, and with the maintainer's OK for switching forwarding on, find out whether a sandbox made and used without `SSH_AUTH_SOCK` can reach an agent, also after someone else called sbx with one. Done when decision 4 is confirmed, and the setting is the same as before
- [x] 1.5 Find out what `--static-mcp none` leaves inside, whether `GH_TOKEN` is a placeholder, and how long a sandbox takes to make with 200 blocks. Done when all three are in `design.md`, with a note for piece 7 on `GH_TOKEN`
- [x] 1.6 Find out whether restarting sbx's service stops running sandboxes. Done when the message of decision 5 says what is true
- [x] 1.7 Find out which rules let name lookups out of a blocked sandbox. Done when `design.md` says so for every kind of rule, and the maintainer has decided what to do about it

## 2. Archon on this machine only

- [x] 2.1 Add `HOST=127.0.0.1` to Archon's environment. Done when a unit test shows it, also with another `HOST` in the user's shell
- [x] 2.2 Escape test: add an end-to-end test that starts Archon's real server with that environment. Done when it answers on the loopback address, when a connection to another address of the machine is refused, and when the test fails without the variable
- [x] 2.3 Refuse to start Archon when `.env` in its data folder sets a variable of the factory. Done when tests cover `HOST`, the telemetry switch, the spellings Archon's own reader accepts (such as `export HOST=`), a harmless variable and no file, and show that no value is printed

## 3. Defaults of a sandbox

- [x] 3.1 Teach the stand-in and `test/sbx-contract.ts` the calls for rules, settings and the log, and the new options. Done when the shared tests pass against the stand-in and the real sbx
- [x] 3.2 Add `SBX_NO_TELEMETRY=1` to every call to sbx and keep `SSH_AUTH_SOCK` out. Done when a test shows the environment of each call, including the one for the version
- [x] 3.3 Write `src/sandbox-defaults.ts` (decisions 1 to 5). Done when tests cover a machine where all defaults hold, every site allowed with and without a port, other wildcards, exact names and addresses, an inactive rule, a fixed SSH agent with forwarding on and off, telemetry on, and an answer in an unknown form
- [x] 3.4 Make the sandbox of the smoke test with these defaults, and confirm the block. Done when the existing sandbox tests pass, when a sandbox without an active block is removed and not used, and when a test shows that the machine's rules and settings were only read
- [x] 3.5 Describe in the README what a sandbox can reach, the gap with name lookups, and what the factory leaves to the developer. Done when every statement in it has a test or names its source

## 4. Checks

- [x] 4.1 Escape test: add `sandbox network`. Done when tests with the stand-in show that it passes, that it fails when the site answers, and that it fails when the attempt was not made
- [x] 4.2 Escape test: add `sandbox host access`. Done when the same three are shown, and the check's own server is gone afterwards
- [x] 4.3 Escape test: add `sandbox connectors`, and to the sandbox suite a test that no tool for adding MCP servers is left. Done when the same three are shown
- [x] 4.4 Escape test: add `sandbox SSH agent`, and to the sandbox suite a sandbox from a kit that asks for the agent, made from a shell with a throwaway one. Done when the same three are shown, and the suite reports its test as skipped when a sandbox made without the factory gets no key either
- [x] 4.5 Escape test: add to the sandbox suite a kit that allows a site. Done when a sandbox with the defaults cannot connect to it, and one without them can
- [x] 4.6 Warn after installing and updating about defaults that do not hold and about wildcards (decision 9). Done when tests show the warning with its command for telemetry and for every site allowed, the one for wildcards, none when all hold, none when sbx is not ready, and exit code 0 in each case
- [x] 4.7 Bring `docs/smoke-test.md` and `docs/testing.md` up to date with the new checks. Done when the example check still passes as written

## 5. Design docs

- [x] 5.1 Record in `docs/factory/`, which git ignores: the decisions with their date, that Archon has no key without Postgres and cannot start its API from our package (requirements section 10), and what pieces 7 and 12 have to take over from this design. Done when the requirements and the build plan name them, and no longer call these points unverified

## 6. Integration check

- [x] 6.1 Run the type check, the unit tests without sbx on the `PATH`, the end-to-end tests and the sandbox suite on a release built with the real Archon. Done when all pass, and the machine's sbx rules and settings are the same before and after
- [x] 6.2 Update between two real builds with sbx ready. Done when every new check ran
