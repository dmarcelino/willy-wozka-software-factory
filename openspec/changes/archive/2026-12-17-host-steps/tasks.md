# Tasks

Decisions are those in `design.md`. Every escape test has a control that shows the danger without the protection. Names, tokens and addresses in tests are made up. Nothing is written to GitHub except in group 1 and task 8.2, and there only in the repo that the maintainer made for it.

## 1. Facts about GitHub and Archon

- [x] 1.1 Ask the maintainer for a private repo made for tests and a fine-grained token for it in the keychain, with write access to contents, pull requests and issues, and for their answer to the table "Chosen in this proposal". Done when both are there, or when the summary says that 1.2, 1.3 and 8.2 wait for them. The other groups do not wait
- [ ] 1.2 Try with that token: fetch, push and LFS with the header of decision 4; the call for administration settings; a push with a changed workflow file, and one that only merges such a change from the base branch; a second pull request for the same branch; the longest text. Done when each has a row with its result in the tables of `design.md`
- [ ] 1.3 Try how GitHub shows the texts of decision 5: images in each form, HTML, Mermaid with an image, mentions, closing words in a description and in a commit message, each before and after the change that should stop it. Done when each has a row in `design.md`, and every form that still works has led to a change of decision 5
- [x] 1.4 Try with the real Archon that a shell step sees `WOZKA_BIN` and can start the program there, and that a failed one stops the steps after it. Done when tests in `e2e/host-step.test.ts` show both
- [ ] 1.5 When a result contradicts the design, stop and ask the maintainer. Done when nothing in `design.md` and the specs was shown to be wrong, and `openspec validate host-steps --strict` passes

## 2. The token and the stand-in

- [x] 2.1 Split `src/keychain.ts` and write the reading part of `src/github/token.ts` (decision 4). Done when tests cover every scenario of "One token per repo", a keychain that refuses, and that no secret for a sandbox can name the token
- [x] 2.2 Write `test/stand-in-github.ts` with git over HTTP and the calls of decisions 4 and 8, and `test/github-contract.ts`. Done when the contract passes on it, an unknown call fails with its name, and its source says what it does not do
- [x] 2.3 Add the folder `github/` with a script `test:github`, which runs the contract against the real GitHub only with `WOZKA_TEST_GITHUB` (decision 9). Done when tests cover every scenario of "GitHub is not called without asking" that needs no token, and none of the three other suites starts it
- [x] 2.4 Give the token to git and git-lfs for calls that connect, in `src/git.ts` and `src/worktree/clone.ts`. Done when tests cover every scenario of "Without a token, only reading" and "The token goes to GitHub only", show with a list of running programs that it is in no arguments, and show that the environment for Archon has none. The existing tests pass
- [x] 2.5 Write `src/github/api.ts` with the requests, their errors and `checkToken`. Done when tests cover every scenario of "Only a limited token is used", "The token is handed over per call" and "GitHub's refusals are explained"
- [x] 2.6 Start `docs/github.md`: making and storing a token, its rights, what is checked and what cannot be, and removing it. Update "What does not work yet" in `docs/worktrees.md`, and describe the stand-in in `docs/testing.md`. Done when the command in the doc is the one in the error, which a test compares

## 3. Text

- [x] 3.1 Move `visible.ts` to a place for both its users. Write `src/outgoing/text.ts` for descriptions and comments (decision 5). Done when tests cover every scenario of "Nothing is loaded from elsewhere", "No HTML" and "Diagrams load nothing", and when a text that was cleaned once has the same images, links and code after a second time
- [x] 3.2 Add mentions, commands and closing words, titles and commit messages. Done when tests cover every scenario of "Other programs are not addressed", "A commit message says nothing about who made it" and "Text has a limit", each also inside code, and with entities and escapes such as `&#64;`
- [x] 3.3 Try it on many made-up texts: random mixtures of the characters and parts above. Done when no result, read again with the parser, has HTML, an image from elsewhere or a mention, and when none takes longer than a second
- [x] 3.4 Let the functions that post take only the type that `text.ts` makes. Done when a file that passes ordinary text does not pass the type check, shown by a test. This is "All posted text is cleaned"
- [x] 3.5 Write `src/outgoing/secrets.ts` for texts. Done when tests cover the scenarios of "Known secrets do not leave" about texts and the keychain, and no message or error holds a value
- [x] 3.6 Describe in `docs/github.md` what happens to a text, with the list of blocks that GitHub draws, the invisible character, and what is not found or not stopped. Done when each rule there has a test

## 4. The commit

- [x] 4.1 Let `changesIn` list each new file and leave out `.wozka/out/`, also for updates. Done when the new scenario of "Brought up to date by a merge" has a test and the existing tests of updates pass
- [x] 4.2 Write `src/worktree/commit.ts` (decision 2). Done when tests cover every scenario of "A commit holds what changed", "A commit does not reach outside the worktree" and "Some changes are never committed", the names from the table of facts, an LFS file, and a process killed at each step
- [x] 4.3 Add the escape tests for a repo in a submodule's folder and in a new folder, with the control that `git add --all` runs the planted filter. Done when they pass, and the check `host git` of the smoke test does the same and fails when the factory's commit uses `--all`
- [x] 4.4 Search the new commit for secrets before the branch moves (decision 6). Done when tests cover the scenarios of "Known secrets do not leave" about files, with the value in a file name, in the message, in a file that is not text, in an LFS file, and across two parts of a large file

## 5. The push

- [x] 5.1 Add `lfs.pushurl`, `lfs.allowincompletepush` and `lfs.locksverify` to the settings in `src/git.ts`. Done when a test with a `.lfsconfig` that names another server shows that it gets no request, with the control, and the check `Git LFS` of the smoke test uploads a file in the same way
- [x] 5.2 Write `src/worktree/push.ts` (decision 3). Done when tests cover every scenario of "Only the ticket's branch is pushed", "Work of others is not overwritten" and "LFS files come before the commits", show that no ref under `refs/wozka/` arrives, and cover a secret whose value was changed after the commit
- [x] 5.3 Describe commit and push in `docs/worktrees.md`: the results, the refusals, and what a caller does with each. Update `docs/smoke-test.md`. Done when the docs and the specs agree

## 6. The steps

- [x] 6.1 Add `withWork` to `src/sandbox/ticket-sandbox.ts` (decision 1). Done when tests with several processes cover every scenario of "No host step beside an agent"
- [x] 6.2 Write `src/outgoing/agent-file.ts` (decision 7). Done when tests cover every scenario of "Output of an agent is data" about files, a link at each place of the path, a second name for a file, and a file that is too large or not UTF-8
- [x] 6.3 Write `commitWork` and `pushWork` in `src/host-steps/host-steps.ts`. Done when tests cover every scenario of "Files for host steps are not part of the work", and show that the file stays when the step fails
- [x] 6.4 Write `openPullRequest` with the mark and the link. Done when tests cover every scenario of "One pull request per ticket branch" and "The factory marks its pull requests", and an agent's text that holds the same mark and another closing word
- [x] 6.5 Write `postComment` with the record before and after (decision 8). Done when tests cover every scenario of "Comments are recorded before they are posted", with a server that stops before, during and after its answer
- [x] 6.6 Describe the four functions in `docs/github.md`, with an example that runs as written in a test. Done when that test passes

## 7. The command

- [x] 7.1 Give Archon `WOZKA_BIN` and the author, in `src/archon.ts`. Done when tests show both, that a settings file of Archon that names one of them is refused, and that without an author no commit is made
- [x] 7.2 Write `src/cli/host-step.ts` as an internal command. Done when tests cover each call with its JSON and exit codes, wrong usage, a folder that is no ticket's, and the folder of a triage
- [x] 7.3 Add tests with the real Archon and the stand-in: agent step, commit, push, pull request and comment in one run, and every scenario of "Workflows can call the host steps". An agent's text with `$(...)`, quotes and `--amend` starts nothing, with a control that shows the same text starting a program when a workflow puts it into a command without quotes. Done when they pass
- [x] 7.4 Describe the command in `docs/sandboxes.md`, for authors of workflows: the files in `.wozka/out/`, the order of steps, and an example. Done when the example runs as written in a test

## 8. Integration check

- [x] 8.1 Run the type check, the unit tests, the end-to-end tests and the sandbox suite on a compiled build. Done when all pass, or when the summary says what did not run and why
- [ ] 8.2 Keep the texts of 1.3 as tests in `github/`, one for each rule ("No conclusion about GitHub's pages from a stand-in"). Run them and the contract against the real GitHub, and one ticket from an agent's change to a pull request with a comment. Done when all pass, the branches are gone and the pull requests closed, or when the summary says that it waits for 1.1
- [x] 8.3 Check each row under "Requirements and findings covered" in `proposal.md`. Done when every row names its test, or says what is not covered
- [x] 8.4 Record the decisions and results in `docs/factory/`: `requirements.md` sections 5, 9, 10 and 13, `red-team-review.md` findings 1, 2, 6, 8 and 9, and `build-plan.md`. Done when no passage there contradicts what was built. These files are not in the public repo, so they are not part of a commit
