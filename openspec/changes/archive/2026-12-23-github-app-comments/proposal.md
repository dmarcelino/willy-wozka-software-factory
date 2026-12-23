# Proposal

## Why

The factory posts under the developer's own account. Its comments look like the developer's to everyone who reads them, to bots that act on a maintainer's word, and to the factory itself, which needs several safeguards to tell them apart. And because GitHub lets nobody approve their own pull request, the developer cannot approve a spec with a review. Section 5 of `docs/factory/requirements.md` answers both with a GitHub App that posts for the factory.

This is piece 24 of `docs/factory/build-plan.md`: "**GitHub App for comments**, optional. Sits on pieces 9 and 10." Section 5 also leaves "the approving review" to this piece.

## What Changes

- **A GitHub App can post the factory's comments and replies.** They then appear under the app's name, marked as a bot's. Commits, pushes, code pull requests, closes and statuses stay under the developer's account.
- **It is optional.** Without an app everything works as today.
- **The developer names the app per GitHub owner** in `config.yaml`: `apps: { acme: { id: 123456 } }`. It is a security setting.
- **A new command, `wozka app-key <id> <file>`**, puts the app's private key into the keychain, after GitHub has confirmed that it belongs to that app.
- **The factory takes only an app with few rights**, and asks GitHub for a token for one repo, which lasts an hour.
- **When the app cannot post, nothing is posted.** The factory never falls back to the developer's account.
- **What the app's account does counts for nothing**: no trigger, answer, approval or review.
- **An approving review approves a spec**, when it comes from someone who can start work. Until now only the label and the comment `approved` did.
- **The app can open the spec pull request**, when the developer sets `spec_pull_requests: true`. Only then can the developer approve the spec with a review.

Decided before this proposal, in `requirements.md`:

| What | Where |
|---|---|
| An app posts the comments and replies. It is optional, and the factory is usable without it | Section 5 |
| Code pull requests are opened under the developer's account, so that a second person has to approve | Section 5 |
| An approving review approves a spec "where the factory's identity allows it" | Section 5 |
| Credentials are in the keychain. Security settings wait for the developer's `yes` | Section 10 |

The proposal was asked for with `-y`, so no questions were put to the maintainer. These are decisions of the proposal, and the apply run takes them as written:

| Decision | Why |
|---|---|
| One app per owner (a user or an organization), not one for the machine | GitHub lets a private app be installed only on the account that owns it. A developer with repos of two owners needs two |
| The app is off until it is configured, although section 5 calls it the default | It needs an app, a key and often an organization's approval. The factory cannot make those |
| No fallback to the developer's account when the app fails | Who speaks would then depend on an outage. A comment meant for a bot's name would carry a maintainer's authority |
| A run is refused before it starts when the app cannot be used for its repo | Otherwise an agent works for an hour and its answer cannot be posted |
| The spec pull request stays under the developer's account unless `spec_pull_requests` is `true` | On a pull request of the app's, the developer's own approval counts for GitHub too. Where one approval is enough to merge, one person could push to the spec branch, approve and merge alone. The owners of a project have to accept that, as section 5 says for self-approval |
| Code pull requests have no such setting | The same reason, for the code itself |
| An approving review counts as an approval only on the factory's spec pull request | Elsewhere an approval starts nothing, and an approving review with remarks still starts a fix run, as today |
| An approving review of someone who cannot start work stays a review, answered by a revision | This was decided with `story-and-spec-pr`, and has an escape test |
| The text of an approving review is not given to the build, and the spec pull request says so | An approval is for the spec as it stands. "Request changes" or a comment asks for something else |
| An app with more rights than it needs is refused | GitHub tells what an app may do, unlike for the developer's token. Whoever has the key has all the app's rights, on every repo it is installed on |
| The app is named by its App ID, a number | GitHub accepts it as well as the client ID, shows it on the app's page, and repeats it in its answers. GitHub recommends the client ID, but gives no reason that matters here |
| A command stores the key, not `security` as for the tokens | The key is a file of several lines. In a trial `security` did not store a value of that length typed at its prompt, and did store it from standard input |
| The two safeguards for own comments stay: the ids and the circuit breaker | A lost store or a loop is possible with an app too. The "unsure window" no longer covers the developer's comments, because the factory does not post as them |

Not built:

| What | Why |
|---|---|
| Pushing, or opening code pull requests, with the app | Section 5 keeps them under the developer's account. So the developer's token and its rights stay as they are |
| Making the app for the developer (GitHub's app manifest) | It needs a page and a local server for GitHub's answer |
| A warning before a key is old | GitHub's keys do not expire, and GitHub documents no way to ask for a key's age |
| An app for Jira | "Jira needs no separate identity: nothing is approved there" (section 5) |

### Requirements and findings covered

| Source | What this change implements | Tests | Not covered |
|---|---|---|---|
| Build plan, piece 24 | All of the above | All of the below | |
| Requirements, section 5, who posts the comments | The app, optional | `test/github-app.test.ts`, `test/host-steps-app.test.ts` | |
| Requirements, section 5, the approving review | The approval rule, and the spec pull request of the app | Escapes, each with its control: a colleague's review, a review of an earlier commit, a review by the app (`test/spec-approval.test.ts`) | |
| Requirements, section 10, workers hold no credential | The key and its tokens are in no sandbox, file, argument, log or run | Escapes, each with its control: `test/app-key.test.ts`, and `sandbox/ticket.test.ts` with the real sbx | A program that runs as the developer can read the key, as it can the token |
| Requirements, section 10, security settings | `apps` waits for the developer's `yes` | Escape: a session that names its own app (`test/mcp-tools.test.ts`) | |
| Red team finding 8, "prefer the GitHub App" | Tokens of an hour, for comments only | `test/github-app.test.ts` | The developer's token still pushes and opens pull requests |
| Red team finding 9, bots that check the author | Comments and replies carry the app's name | `test/host-steps-app.test.ts` | The texts of code pull requests are still the developer's. How a given bot treats an app was not tried |

## Capabilities

### New Capabilities

- `github-app`: which app posts for the factory and where, what the factory checks about it, how its key is kept and its tokens are used, and what the app's account can never do.

### Modified Capabilities

- `github-events`: an approving review of the spec is an approval; the app's account causes no events; the unsure window follows the account that posts.
- `spec-approval`: how the spec pull request says to approve, who opens it, and which review starts the build.
- `host-steps`: a comment that an earlier try posted is looked for from the account that posted it.
- `machine-configuration`: the key `apps`.
- `engine-runs`: the app is checked before a run is admitted.
- `event-watch`: the app is checked at the start.
- `test-harness`: the tests with a real app run only when asked for.

## Impact

- **Code.** New: `src/github/app.ts`, `src/github/app-key.ts`, `src/cli/app-key.ts`. Changed: `src/github/api.ts`, `src/host-steps/host-steps.ts`, `src/poller/`, `src/state/comments.ts` and `store.ts`, `src/config/`, `src/engine/archon-engine.ts`, `src/spec/approval.ts`, `src/outgoing/text.ts`, `src/keychain.ts`, and the stand-in for GitHub.
- **State store.** One new column, for the account a comment was announced for. An older release refuses the store after that, as with every change of its form.
- **Machine configuration.** One new optional key. A file without it means what it meant.
- **Behaviour without an app.** One change: an approving review by someone on the project's list now starts the build of a spec, where it started a revision.
- **Dependencies.** None. Bun signs what GitHub asks for.
- **Docs.** New: `docs/github-app.md`. Changed: `docs/github.md`, `docs/configuration.md`, `docs/poller.md`, `docs/stories.md`, `docs/state.md`, `docs/testing.md`, the README, and the factory's design docs.
