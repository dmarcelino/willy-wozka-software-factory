# Design

## Context

See `proposal.md` for why and for the decisions, and the specs for what. What this design builds on:

| Part | What it does today |
|---|---|
| `src/github/api.ts` | The only file that calls GitHub's API. `GitHub` is a client for one repo, with the developer's token read for each call. `comment` and `reply` post |
| `src/host-steps/host-steps.ts` | Every comment on GitHub goes through `gitHubDesk` and `postAt`, also those of the dispatcher, the engine and the close stage. A repeated step looks for its comment by the token owner's id |
| `src/state/comments.ts` | A comment is announced with its fingerprint before it is posted, and confirmed with its id after |
| `src/poller/rules.ts` | `mayBeOwn` ignores a comment of the developer's near an open announcement. A bot's comment is never an event. A bot's review is one when GitHub says the bot has write access |
| `src/spec/approval.ts` | `judgeApproval` takes an event of the kind `approval` with a commit and a time, whatever caused it |
| `src/keychain.ts` | Reads values with `security`. Nothing writes them |

What GitHub documents (read on 23 December 2026 at docs.github.com):

| Fact | Page |
|---|---|
| An app signs in with a JWT, signed with RS256: `iat` 60 seconds in the past, `exp` at most 10 minutes ahead, `iss` the client ID or the App ID | Generating a JSON Web Token |
| `POST /app/installations/{id}/access_tokens` takes `repositories` and `permissions`, and gives a token for one hour. It cannot get a right the app does not have | Generating an installation access token |
| A token starts with `ghs_`. Since April 2026 it can be much longer than 40 characters | The same |
| `GET /repos/{owner}/{repo}/installation` gives the installation, with `app_slug`, `permissions` and `suspended_at` | REST, Apps |
| A comment on an issue needs write access to issues or pull requests, a reply and a new pull request write access to pull requests | Permissions required for GitHub Apps |
| The key comes as a PEM file, PKCS#1. An app can have 25 keys, and they do not expire | Managing private keys |
| A private app can be installed only on the account that owns it | Making a GitHub App public or private |

Tried on 23 December 2026:

| Trial | Result |
|---|---|
| `GET /users/github-actions[bot]`, and a comment of that app in a public repo | The same numeric id, type `Bot`. So the account of an app is found by `<slug>[bot]` |
| Made-up RSA keys of 2,048 and 4,096 bits, without the PEM lines, given to `security -i` on standard input | Come back whole (1,624 and 3,164 characters, with a file in PKCS#1) |
| The smaller one typed at the prompt of `security add-generic-password -w` | Nothing was stored. Why was not looked into |
| Bun 1.4.5 reads PKCS#1 and PKCS#8 and signs RS256 with `node:crypto` | Works |

Not known, and tried in task 1.3 when the maintainer has an app for tests: what GitHub answers for a repo without the app and for a right the app lacks, whether opening a pull request in a private repo also needs "Contents: read", and whether an approving review is taken on a draft.

## Goals / Non-Goals

**Goals:**

- One place decides who posts. Code that posts cannot take the developer's client by mistake.
- The state store says for each open announcement whose comment to look for, so that a change of the configuration in between does no harm.

**Non-Goals:**

- Hiding from the developer's own programs that the key exists.
- One token for several steps. Each step asks for its own.

## Decisions

### 1. A `Poster` posts, and `GitHub` no longer does

`comment` and `reply` move out of `GitHub`'s public interface into a `Poster`, made by one function:

```ts
interface Poster {
  /** Undefined for the developer: an announcement then holds no account. */
  account: number | undefined;
  comment(number: number, text: Outgoing<'text'>): Promise<string>;
  reply(number: number, to: number, text: Outgoing<'text'>): Promise<Reply>;
}
posterFor(options: HostStepOptions, repo: string): Promise<Poster>
```

`posterFor` reads `apps` for the repo's owner, compared without case. Without an entry it checks the developer's token and posts with it, as today. With one it makes the app's client (decision 2) and throws when that fails. There is no third way, so nothing can fall back. `gitHubDesk` takes a `Poster` for sending and a `GitHub` for reading.

A test reads the sources and fails when another file than `host-steps.ts` and `app.ts` makes a `Poster`, as `test/engine-boundary.test.ts` does for Archon.

- **Alternative: other `Tokens` for the same `GitHub`.** The smallest change, but then any call could go out with either token, and which one is not visible where it is made.

### 2. The app's client

`src/github/app.ts`, for one repo and one step:

1. Read the key by the App ID. Sign a JWT: `iat` 60 seconds ago, `exp` in 9 minutes, `iss` the App ID.
2. `GET /repos/{owner}/{repo}/installation`. Check that `app_id` is the configured one, that `suspended_at` is empty, and the rights.
3. `POST /app/installations/{id}/access_tokens` with `repositories: [<name>]` and `permissions: { issues: 'write', pull_requests: 'write' }`. The answer must hold no other right than those and `metadata: read`.
4. `GET /users/{app_slug}[bot]` for the numeric id of its account.

The token stays in memory for the step, which is far shorter than an hour in the usual case; when fewer than 5 minutes are left, step 3 is repeated. A token is not taken for something of 40 characters: only the start `ghs_` and characters a header can hold are checked.

Rights allowed: `issues: write`, `pull_requests: write`, `metadata: read`, and `contents: read`, which the factory does not ask for. Everything else is too much. A right that GitHub adds later is refused too, with its name.

The calls go through the function that `GitHub.call` uses, split out of the class: no redirect is followed, GitHub's wish to wait is respected, and errors are cleaned with `withoutToken`, for the JWT too. What to do about a 401 or 403 is said by the caller, since the words for the developer's token are wrong here.

- **Alternative: `GET /app` first.** Not needed: the installation names the slug and the id. Only `wozka app-key` calls it, where no repo is known.
- **Alternative: keep tokens between steps.** Saves three calls per step, and puts a token in a file or a long-lived process. GitHub's limits are far away.

### 3. The key

`src/github/app-key.ts`. In the keychain under the service `wozka-github-app`, by the App ID: apart from `wozka`, where the secrets for sandboxes are, so that no name of such a secret leads to it. The value is the key as PKCS#1 DER in base64, one line, because `readKeychain` refuses line breaks.

`wozka app-key <id> <file>`:

1. Reads the file, at most 16 KB, and takes it only as an RSA private key of at least 2,048 bits, in PKCS#1 or PKCS#8 without a passphrase.
2. Calls `GET /app` with it, and compares the id. It shows the app's name and owner, and the rights that are missing or too much.
3. Gives `security -i` one command on standard input, `add-generic-password -U -s wozka-github-app -a <id> -w <value>`. The id is digits and the value base64, so nothing needs quoting. The value is in no argument.
4. Reads it back and compares, since `security -i` can end with 0 after a failed command.

It asks nothing: it stores what the developer names, and changes no setting. A run without a terminal is allowed, as for the tokens. The MCP server gets no such tool.

- **Alternative: keep the path of the `.pem` in `config.yaml`.** Then the key is a file that every program and backup can read, against section 10.

### 4. Who an announcement is for

`announced_comment` gets a column `account INTEGER`, empty for the developer. A numeric id is no text and no secret, as the store requires.

| Reader | Uses it for |
|---|---|
| `mayBeOwn` | Only announcements without an account can hide a comment of the developer's. `openAnnouncements` returns only those |
| `firstPosted`, `firstReply` | The author to look for: the account of the announcement, or the token owner when it has none |

So an announcement made before the app was configured still protects, and one of the app's never hides a comment of the developer's. The fingerprint and the ids work as before.

- **Alternative: decide by the configuration at the time of reading.** Wrong for as long as announcements from before a change are open.

### 5. The app's account in the rules

`Who` gets `apps: ReadonlySet<number>`, the accounts of the configured apps, looked up at the start of `wozka watch`. `reviewDecision` returns nothing for them before any other row, and `reviewNeedsRights` asks nothing. Comments need no change, because a bot's comment is never an event; the set is checked there too, so that the rule does not rest on GitHub's `type`. `canStart` compares ids with the developer and the list, and a login ending in `[bot]` cannot be on the list, so labels and assignments need no change. Each has an escape test.

When the app cannot be looked up at the start, its account is not known. Then no run starts in its repos either (decision 7), and the store still knows its own comments and reviews by id.

### 6. An approving review

`reviewDecision` gets `ofSpec: boolean`: whether the thread is the open spec pull request of its ticket, recorded by the factory and not a developer's own spec. A review in the state `APPROVED` there, by someone who can start work, becomes an event of the kind `approval`:

| Field | Value |
|---|---|
| `key` | `approval-review-<id>` |
| `commit` | The review's `commit_id` |
| `happenedAt` | `submitted_at` |
| `via`, `comment` | `review`, `review-<id>` |

`judgeApproval` and the dispatcher stay as they are: the newest decides, another commit is stale and told, and the worktree has to be at that commit. The commit of a review is what the person looked at, which is more than a label can say. A review with the state `DISMISSED` goes on as today.

`isKnownEvent` is asked for the new key wherever it is asked for `approval-comment-<id>`, so that the record does not mark the review as unsure. The poller says that a text of such a review is not read, because only it has the text at hand.

- **Alternative: an approving review with a text starts a revision.** "LGTM" is a text. The developer would have to approve twice, each time.
- **Alternative: give the text to the build.** Then the build differs from the spec that was approved.

### 7. Where the app is checked

| Moment | What | When it fails |
|---|---|---|
| Start of `wozka watch` | Steps 1, 2 and 4 of decision 2, for each watched repo of an owner with an app | Said once per app and reason. The repo is read |
| Before a run is admitted, beside `checkRepos` in `archon-engine.ts` | The same, for the ticket's repo and the submodules it may change | `EngineRefused('token', …)`: the event stays new, and `wozka watch` says it once |
| Each step that posts | All of it | The step fails |

The check asks for no token, so it leaves nothing behind.

A comment that is not part of a run, such as the notice of a failure, is tried again as it is today when it cannot be posted.

### 8. The spec pull request

`openSpecPullRequest` asks for a client that may open it: the app's with `spec_pull_requests: true`, otherwise the developer's. Only `src/github/app.ts` offers it, as `createSpecPullRequest`, which always makes a draft and has no other caller. Finding an open one, closing it and deleting its branch stay with the developer's token.

`Outgoing.specPullRequest` gets whether the app opens it, and then says:

> To start the build, approve this pull request in a review, add the label `approved` or comment `approved`. The text of an approving review is not read. To ask for changes, comment here or request changes.

### 9. Configuration

```yaml
apps:
  acme:
    id: 123456
    spec_pull_requests: true   # optional, false unless set
```

`SETTINGS` gets `apps.<owner>` in the form `yaml`, counted from the next use, and no `security: false`: a change waits for `yes`. `settings.ts` lists each entry, as it does for `jira`. What `wozka watch` looks up at its start follows at its next start, and `docs/configuration.md` says so.

### 10. Tests

The stand-in for GitHub gets apps: it checks the signature and the times of a JWT, keeps installations with their repos and rights, and makes tokens that work only where they may. It refuses what it does not know, as for everything else. `describeGitHubApp` in `test/github-contract.ts` holds it against the real one, with `WOZKA_TEST_GITHUB_APP=<App ID>` and the key in the keychain.

The keychain in unit tests is a stand-in program, as today. It has to take `security -i` and keep what it got on standard input apart from its arguments, so that a test can look for the key there.

## Risks / Trade-offs

- [Whoever has the key can write as the app in every repo it is installed on, for as long as the key exists] → Few rights, checked before each use. The guide tells to install it on chosen repos only and to make a key per machine, so that one can be deleted alone.
- [With `spec_pull_requests`, one person can approve and merge what they pushed to the spec branch, where a repo asks for one approval] → Off unless set, a security setting, and explained in the guide, with GitHub's rule that the last push needs the approval of another person.
- [The developer's token still has to write issues and pull requests, and can post] → Closing issues and opening pull requests need these rights. Only `Poster` posts (decision 1).
- [A wrong clock makes GitHub refuse the JWT] → The message names it.
- [Four calls more for each step that posts] → Only with an app.
- [Colleagues may miss who is behind the app] → The code pull request still carries the developer's name, and the guide advises a name for the app that says whose it is.
- [The real GitHub was not tried with an app] → Task 1.3, and `docs/github-app.md` marks what stays untried.

## Migration Plan

One step in the store: `ALTER TABLE announced_comment ADD COLUMN account INTEGER`. Open announcements from before are the developer's, which is what an empty account means. An update that is undone restores the store from before, as for every step.

To stop using the app: `wozka config remove apps.acme`, or take the entry out of the file. Its comments stay known by id.

## Decisions during implementation

The change's own choices were taken as written when the unattended run started on 2026-12-23.

**D1. The message about another app's key cannot name both apps.** The spec said that `wozka app-key`, given the key of another app, "names both ids". GitHub's documentation gives no way to do this: a proof signed with the key has to name its app, and for a wrong pair GitHub answers only 401. The command stores nothing. Its message says that GitHub did not take the key for the app with the given id, and that it may be the key of another app. It names both ids only when GitHub answers with another id than the given one, which a test forces. Rejected: asking GitHub about every app the developer owns, because no call does that with this key; and dropping the check, because then a wrong key would be stored. Source: the spec for the behaviour, GitHub's documentation for the limit. Likelihood: **Rare** (a developer with two apps mixes up two files). The user answered on 2026-12-23 that the scenario changes: it now says what the command does. To undo: "revert D1", which changes only the text of the message.

**D2. The app's account is looked up with the developer's token.** The rules need the id of the account `<slug>[bot]`. The design names the call `GET /users/<slug>[bot]` but not whose sign-in it uses. The factory uses the developer's token, because the app's proof works only for calls about the app, and the check at the start of a run must not make a token of the app. The developer's token is therefore checked before the app posts, and without it nothing is posted. Rejected: a token of the app for this call, because then each check makes a token that nobody needs; and no sign-in, because GitHub allows few such calls an hour. Source: GitHub's documentation and design decision 7. Likelihood: **Always** with an app. To undo: "revert D2", which makes a token of the app for each check.

**D3. An announcement counts only for the account it was made for, everywhere.** Before the factory posts, it records an announcement: a fingerprint of the text. Design decision 4 adds the account to it, for the time window in which the poller is unsure and for a repeated step. The poller also recognises a comment by the fingerprint alone, and the design does not mention that place. There, the developer's comment with the same text would have been taken for the app's, and ignored. So the poller, the confirmation and the withdrawal compare the account too. Rejected: only the two places of the design, because an action of the developer would then be lost without a word. Source: the spec "When unsure whose a comment is, it is ignored". Likelihood: **Rare** (the same text in the same thread while an announcement of the app is open). To undo: "revert D3", which takes the account out of `isOwnComment`, `confirmComment` and `withdrawComment` in `src/state/comments.ts`.

**D4. The answer with the token is checked again.** The factory asks GitHub for a token that works in one repo and only for issues and pull requests. The design says what to ask for, not what to do when GitHub gives more. The factory now also reads the answer: it refuses a token for another repo, or with another right than asked for apart from reading metadata. You notice nothing while GitHub answers as documented. Rejected: trusting the request, because the promise in the spec is about what the token can do. Source: the spec "few rights". Likelihood: **Not today** (only when GitHub changes how it answers). To undo: "revert D4", which removes that check from `src/github/app.ts`.

**D5. A token is taken out of GitHub's message before the message is cut.** An error of the factory shows at most 500 characters of what GitHub said. The token was taken out after the cut, so a token at the edge could stay in part. The order is now the other way round, for the developer's token as well. Rejected: doing this for the app's token only, because the same fault was there for both. Source: the spec "GitHub repeats the token". Likelihood: **Rare** (GitHub repeats the token exactly at the edge of the cut). To undo: "revert D5", which restores the order in `ask` in `src/github/api.ts`.

**D6. The rules learn of the apps before each pass, for every repo.** Design decision 7 looks the apps up at the start of `wozka watch` only. The code review of the change found that this is not enough. One failed call at the start, or an app added while the watcher runs, would leave its account unknown to the rules, while the runs already post with it. A review by the app could then have started a run. The watcher now reads the setting `apps` before each pass, and looks up an app that is new or whose account it does not know yet. You do not have to start it again, and each reason why an app cannot be used is said once. The accounts are used in every watched repo, and what an app wrote is marked `bot` in the record that agents read, unless the factory knows it as its own. Rejected: telling the developer to start the watcher again, because a failed call would still go unnoticed; and a set of accounts per owner, because an app of the factory has no reason to decide anything elsewhere. This is a deviation from design decision 7. Likelihood: **Common** (an app is added while the watcher runs), **Rare** (a failed call at the start). To undo: "revert D6", which looks the apps up at the start only.

**D7. Every repo of a ticket is checked before a run.** Design decision 7 names the ticket's repo and the submodules that the run may change. A ticket in Jira can have several candidate repos during triage, and the design does not mention them. The factory checks the app for each of them. A submodule that is only for reading is left out, because nothing is posted there. Rejected: checking only the first repo, because the ticket can be routed to another, where the app then could not post. Source: the spec of `engine-runs`, and how the engine already checks the developer's token. Likelihood: **Rare** (a Jira project with repos of several owners, or an app installed on some of the repos). To undo: "revert D7", which checks only the first repo and the submodules.

**D8. The comments on lines of an approving review are not read by the build either.** The spec says that the build does not read the text of an approving review. Such a review can also hold comments on single lines, which the spec does not mention. They are treated as the text is: the approval counts, and the build does not read them. `docs/stories.md` says so. The line in `wozka watch` comes only for a review with a text, because the list of reviews does not show whether a review has comments on lines. Rejected: asking GitHub for them for each approval, because it is one more call for a line of information; and taking such a review as a request for a change, because the person approved. Source: the spec "The text of an approving review is not read by the build". Likelihood: **Common** (a person approves with a small remark on a line). To undo: "revert D8", which removes the sentence from `docs/stories.md`; the behaviour stays as the spec has it.

**D9. A session with an AI tool can see which apps are configured.** `wozka mcp` answers a question about the configuration with the settings on a fixed list. The change does not say whether the new setting `apps` is one of them. It is shown, with the App ID and `spec_pull_requests`. The key is not in the configuration, so it is not shown. A change through a session waits for the developer's `yes`, as for every setting that protects the factory. Rejected: hiding it, because a session that explains why nothing starts needs it, and the App ID is no secret. Source: the convention of the MCP server. Likelihood: **Common**. To undo: "revert D9", which takes `apps` out of the answer in `src/mcp/tools.ts`.

**D10. The real GitHub was not tried with an app.** Task 1.3 asks for a test against the real GitHub, and says what to do when no app is available. There is no app for tests, and only the user can make one. The test `describeGitHubApp` is written, passes with the stand-in, and is skipped for the real GitHub. The documents say that it did not run. Rejected: making an app, because that is a change in the user's account. Source: task 1.3. Likelihood: **Always** until an app exists. To undo: nothing to undo; run the test with an app as `docs/testing.md` says.

**D11. A ticket ends also when the app cannot be used.** When an issue is closed, the factory posts a comment on the open pull request and then closes it. Design decision 7 says that a comment outside a run is tried again until it can be posted. With an app that is suspended, not installed, or without a key or the right rights, that would keep the pull request, the sandbox and the worktree until a person repairs the app, although closing needs only the developer's token. The code review of the change found this. The factory now leaves out the comment, says so in `wozka watch`, and ends the ticket, as it already does when GitHub refuses a comment on a locked issue. When GitHub gives no answer, it still tries again. Rejected: posting the comment under the developer's account, because the spec forbids it; and waiting for the app, because sandboxes would stay behind. Source: the spec "No fallback to the developer's account", and what the close stage does for a refused comment. Likelihood: **Rare** (an app breaks while a ticket is open, and its issue is closed). To undo: "revert D11", which takes `isAppUnusable` out of `src/close/close.ts`.

**D12. The notice of a pause is claimed only when somebody can post it.** The factory posts one notice when it pauses a ticket, and marks it as posted before it posts, so that it never posts two. With an app there are several calls before the comment itself. One that failed would have lost the notice for good, as the code review of the change found. The mark is now set after those calls and just before the comment. When a call fails, the next try posts the notice. Rejected: taking the mark back after a failure, because after an unclear answer the comment may be there. Source: the spec of the circuit breaker, "told once". Likelihood: **Rare** (a call fails at the moment of a pause), more often with an app. To undo: "revert D12", which sets the mark first again in `noticePause` in `src/host-steps/host-steps.ts`.

**D13. `wozka app-key` prints a command and not a line for the file.** After it stored a key, the command says how to name the app in the configuration. It printed a line `apps: …` to paste. With an app in the file already, a second `apps` takes the place of the first without a word, and the comments in the other owner's repos would be the developer's again. It now prints `wozka config set apps.<owner> '{ id: … }'`, which adds to what is there and refuses a file with a key twice. It also shows the entry that this puts under `apps` in `config.yaml`, as the spec asks. Rejected: refusing double keys whenever the file is read, because that is about every setting and not part of this change. Source: the code review of the change, and how other settings are changed. Likelihood: **Common** for a developer with repos of two owners. To undo: "revert D13", which prints the line for the file again.

**D14. The tests of the approving review have a file of their own.** Task 4.3 names `test/spec-approval.test.ts`. With the new tests that file took 4 minutes and 3 seconds in a run, and the limit is 4 minutes. The tests of the approving review are now in `test/spec-approval-review.test.ts`, and the documents name that file. The existing escape for a colleague's review stayed where it was, unchanged. Rejected: raising the limit, because task 5.3 asks for it. Source: `docs/testing.md`. Likelihood: **Always**. To undo: "revert D14", which moves the tests back.
