# Tasks

Group 1 comes first and can change the design. It needs a Mac with someone signed in to Docker, and it starts sbx's service and makes sandboxes there: ask the maintainer before starting it. Record the results in `design.md`, without machine details, because the repo is public. If 1.2 finds no way to see whether someone is signed in, or 1.3 takes more than a minute without a download, stop and bring the result back.

## 1. Experiments on the real sbx

- [x] 1.1 Make, use, list, stop, start again and remove a `shell` sandbox on a scratch folder, with `--no-input` and `--skills off`. Done when the exact commands, the JSON fields and the exit codes the stand-in has to imitate are in `design.md`
- [x] 1.2 Find out how to see, without changing anything, that the service is stopped, that nobody is signed in, and that both are fine. Signing out stops the developer's sandboxes, so look for the signed-out answer in sbx's docs or ask the maintainer to try it. Done when the command and what to read from it are in `design.md`, with what was run and what was only read
- [x] 1.3 Measure making a sandbox with and without its image present, and note what is known about a network policy that was never set up. Done when the figures are in `design.md`, with what was not tried
- [x] 1.4 Try decision 3's isolation check by hand. Done when the file inside the folder can be read and the one next to it cannot

## 2. Stand-in for sbx

- [x] 2.1 Move the filling-in of stand-ins to one helper and use it for Archon. Done when the existing tests pass unchanged
- [x] 2.2 Write the shared tests in `test/sbx-contract.ts` and the stand-in they run against, stating in its source that it isolates nothing. Done when they pass with the stand-in, and a test shows that an unknown command and an unknown option are refused by name
- [x] 2.3 Use the stand-in for the version tests too, in place of the script that prints a version. Done when the cases in `test/cli-version.test.ts` still pass

## 3. Sandbox suite

- [x] 3.1 Add `bun run test:sandbox` with `sandbox/sbx.test.ts`, which runs the shared tests against the real sbx. Done when it passes, when the list of sandboxes is the same before and after, and when it fails with the reason while the service is stopped
- [x] 3.2 Add removing a test's sandbox when the test fails, and the message when removing does not work. Done when unit tests with the stand-in cover both
- [x] 3.3 Describe the three suites and how to add a stand-in or an escape test in `docs/testing.md`, and point to it from the README. Done when the commands in it run as written

## 4. Sandbox checks in the smoke test

- [x] 4.1 Add `skipped` to the report and show it as a warning when installing and updating. Done when tests show that the exit code is 0, that the warning names the check and the reason, and that there is none when every check ran
- [x] 4.2 Add `--sbx`, with the installed version looking sbx up on the user's `PATH`. Done when tests cover sbx on that `PATH`, sbx missing, and a smoke test started without the argument, as an older factory does
- [x] 4.3 Add `needsSandbox` with the four conditions of decision 3 and the sandbox made for the checks. Done when tests with the stand-in cover each missing condition, and show that the sandbox is gone after a pass, a failure and a time-out
- [x] 4.4 Escape test: add the check `sandbox isolation`. Done when tests with the stand-in show that it passes, that it fails when the file outside can be read, and that it fails when the file inside cannot
- [x] 4.5 Bring `docs/smoke-test.md` up to date: the opening lines on sandboxes, `needsSandbox`, and the two additions of decision 4. Done when the example check in it still passes as written

## 5. Before publishing

- [x] 5.1 Add `sandbox/release.test.ts`: install from the folder in `WOZKA_SANDBOX_RELEASE` and fail when a check was not run. Done when it passes for a locally built release, and fails without the variable and for a stopped service
- [x] 5.2 Add the step to `docs/releasing.md`. Done when its commands run as written on a locally built release
- [x] 5.3 Record the decisions in `docs/factory/`, which git ignores: item 17 of requirements section 13, section 10 on the upgrade smoke test, and the stand-in for GitHub under pieces 9 and 10 of the build plan. Done when all three name the date of the decision

## 6. Integration check

- [x] 6.1 Run the type check and all three suites, the sandbox suite on a release built with the real Archon. Done when all pass, and an update between two builds runs `sandbox isolation` with sbx ready and names it as not run with the service stopped
- [x] 6.2 Run the unit and end-to-end tests with no sbx on the `PATH`, as in CI. Done when both pass
