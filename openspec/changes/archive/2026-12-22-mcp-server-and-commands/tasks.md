# Tasks

Decisions are those in `proposal.md` and `design.md`. Every escape test has a control that shows the danger without the protection. Names, logins, ids, tokens, labels and addresses in tests are made up. Unit tests use the stand-ins for GitHub, Jira, sbx and the keychain, and factory folders of their own; no test touches the developer's own factory, Claude Code or Codex settings.

## 1. What to try first

- [x] 1.1 Try a small server with the installed Claude Code, in a configuration folder of its own (`CLAUDE_CONFIG_DIR`): what it sends first, the environment, PATH and working folder it gives, how it lists tools for both generations of the protocol, and how it ends the server. `claude mcp list` connects without using a model. Done when the findings are in `design.md`, with the version. When something contradicts D2 or D3, fix the design within the specs and record the deviation.
- [x] 1.2 The same with the installed Codex, with a `CODEX_HOME` of its own. Done when the findings are in `design.md`, including which generation it speaks. When Codex cannot be tried without signing in, say so there and in `docs/mcp.md`, and go on.
- [x] 1.3 Try the replacement of D7 on files in several styles: comments between projects, one-line lists, tabs in values, Windows line ends, JSON, a key that is there twice. Done when a script in `.scratch/` shows that each gives the wanted value or a refusal, and the cases are the list for 3.2.

## 2. State and shared parts

- [x] 2.1 Allow `terminal` and `mcp` for triggers and handoffs, and add the store's step (D9). Done when `test/state-store.test.ts` covers both, the refusal of `mcp` for any other kind, and a store of the previous version, and `docs/state.md` describes it.
- [x] 2.2 Move the question at the terminal, the discarding of typed-ahead input and the margins to `src/cli/ask.ts`. Done when the tests of `wozka approve` pass unchanged.
- [x] 2.3 Add `Source`, `safeMessage` and the lines about when `wozka watch` runs to `src/control/`. Done when `test/control.test.ts` covers each class of error, an unknown class, and a client name with line breaks.

## 3. Changing the configuration

- [x] 3.1 Add the table of keys in `src/config/keys.ts`. Done when `test/config-change.test.ts` shows that the table and `checkConfig` know the same keys, and covers "Escape: a new key" with its control.
- [x] 3.2 Add `changeConfig` (D7). Done when the same file covers "The rest of the file stays" and "Written whole or not at all", with a kill at each step, two processes at once, a link, and every case of 1.3.
- [x] 3.3 Add the log (D10), and its check at the start of `wozka watch`. Done when the tests cover the three scenarios of "Every change is logged with its source" and a kill between the rename and the entry.
- [x] 3.4 Look up a person before adding them, with the calls that `wozka watch` uses. Done when the tests cover found, not found, and "Escape: a display name like the address" with its control.
- [x] 3.5 Add `wozka config` with `show`, `set`, `add` and `remove`. Done when the tests cover the scenarios of "The configuration is shown", "Settings are changed by their key", "Security settings need a confirmation" and "When a change counts is said", those with a question in a real terminal (`test/terminal.ts`), and "Escape: from a script" with its control.
- [x] 3.6 Update `docs/configuration.md` and the commands in `README.md`. Done when they show each action with made-up values, name the two settings that need no confirmation, and no longer say that the factory only reads the file.

## 4. Starting work

- [x] 4.1 Add `startWork` for issues and pull requests on GitHub (D8). Done when `test/start-work.test.ts` covers "An issue on GitHub", "A pull request", every refusal of "What cannot be started", both scenarios of "Started once", and that no call writes to GitHub, with the escape for a repo that is not configured and its control.
- [x] 4.2 Add Jira. Done when the same file covers "An issue in Jira", a done issue, one linked to open work, two sites with the same project key, and that no call writes to Jira.
- [x] 4.3 Show that `wozka watch` picks the event up. Done when the tests cover "Started from the developer's machine" of `vouched-thread` for GitHub and Jira, and "Escape: a comment after the start" with its control, also for a changed description in Jira.
- [x] 4.4 Add `wozka start`. Done when the tests cover "How the work is named", the title with misleading characters, `--json`, and the line when `wozka watch` is not running, and `README.md` and `docs/poller.md` describe the command.

## 5. Status

- [x] 5.1 Add `wozka status` (D11). Done when `test/status-cli.test.ts` covers every scenario of `factory-status`, with a ticket in each stage, a paused one, one in Jira and one from the terminal, that no state is made, and the escape with its control. `README.md` describes the command.

## 6. Pending requests

- [x] 6.1 Add the requests (D5). Done when `test/requests.test.ts` covers "What a request holds", "Requests end" and "A request that cannot be read is not guessed", two processes at the limit of 20, and the escapes with their controls.
- [x] 6.2 Add `wozka requests` with the list, `confirm` and `reject`, for the four kinds. Done when the tests cover, in a real terminal, one confirmation of each kind, "Another answer", both escapes of "Confirming needs a terminal", "What is confirmed is what was shown" with its escape, and "What is shown cannot mislead", with the controls.
- [x] 6.3 Name open requests in `wozka watch`. Done when `test/watch.test.ts` covers "An open request is named", and `docs/poller.md` and `README.md` describe requests.

## 7. The MCP server

- [x] 7.1 Add the protocol (D3). Done when `test/mcp-protocol.test.ts` covers every scenario of "Protocol versions", a cancelled call, wrong arguments, a list of messages, a line over the limit, and that standard output holds only messages.
- [x] 7.2 Add `wozka mcp` and the tools that read. Done when `test/mcp-tools.test.ts` covers "A server without a port", "Tools that read" and "A shell is opened by the developer", with the escape about ports and its control.
- [x] 7.3 Add the tools that act, with the two spec tools as processes of their own (D2). Done when the tests cover "Tools that act directly", with the server killed during a spec start and a cancelled one, and "A limit on starts through the server" with two servers, its escape and its control.
- [x] 7.4 Add the tools that ask. Done when the tests cover the five escapes of "What needs the developer becomes a request" with their controls, the last one for every tool there is.
- [x] 7.5 Show that no text of others gets out (D6). Done when the tests cover both escapes of "No text of others in an answer" for every tool, with a marker in the title, text, comments, reviews, author names of commits, and error messages of GitHub and Jira, and the controls.
- [x] 7.6 Show that the place does not matter. Done when "Escape: started in a hostile repo" and its control pass with the compiled program.
- [x] 7.7 Write `docs/mcp.md`: how to add the server to Claude Code and Codex, the tools and which wait for the developer, how to make Claude Code ask before a tool acts, longer time limits for Codex, and what the server does not protect from. Done when a test compares its table of tools with those of the server, `README.md` links to it, and `docs/stories.md` names the spec tools.

## 8. Integration

- [x] 8.1 Write `e2e/mcp.test.ts` with the real Archon, the stand-ins and a script in the place of the model: a message to the server starts an issue without a label, and `wozka watch` brings it to a pull request; a spec is started, written and handed over through the server, and built. Done when it passes.
- [x] 8.2 Keep the trials of 1.1 and 1.2 as tests that run only when asked for, as those with a model do: connect and list the tools, without a model. With `WOZKA_TEST_MODEL=1` also one short conversation in which Claude Code asks for the status. Done when `docs/testing.md` describes them, and the summary says which ran. The conversation uses the maintainer's plan: ask first, and when the answer is no, say in the summary that it did not run.
- [x] 8.3 Run `wozka start` against the real test repo in `github/`, and in `jira/` when a test project is there. Done when it passes and the test issues are closed or deleted, or the summary says what did not run.
- [x] 8.4 Run `bun run typecheck`, `bun run test`, `bun run test:e2e`, `bun run test:timings` and `openspec validate mcp-server-and-commands --strict`. Done when all pass and no test file takes longer than four minutes.
- [x] 8.5 Update piece 21 of `docs/factory/build-plan.md`, sections 10 and 11 of `docs/factory/requirements.md`, sections 3 and 10 of `docs/factory/configuration.md`, and finding 7 of `docs/factory/red-team-review.md` with what was built, tested and left, including what earlier pieces left here and was not built. Done when each names the change and claims no more than the tests show.

## Workflow follow-up

- Archive the change with `openspec archive mcp-server-and-commands` once the maintainer has reviewed it.
