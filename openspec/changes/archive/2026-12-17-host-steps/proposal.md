# Proposal

## Why

Agents hold no GitHub credential and cannot commit, so nothing they make leaves the machine yet. Fixed steps on the host have to commit, push, open the pull request and comment. They work on files and text that an agent wrote, with the developer's own credential. So what an agent wrote may never decide what runs on the host, where something is sent, or what a comment makes other programs do.

This is piece 9 of `docs/factory/build-plan.md`.

## What Changes

- **Commit.** What changed in a ticket's worktree becomes one commit on its branch. Only files that really changed are taken, one by one. Changes to CI workflow files, to submodules and git repos inside the worktree are refused.
- **Push.** Only the ticket's own branch, never the base branch or the default branch, and never by force. When somebody else pushed to that branch, the caller is told and nothing is overwritten. LFS files go first, and only to GitHub.
- **Pull request and comments.** Opened and posted through GitHub's API. The factory adds the line that says it made the pull request, and the link to the ticket.
- **Text of an agent is built anew before it is posted.** No images from elsewhere and no HTML. Mentions, commands for bots and words that close other issues do nothing.
- **Secrets of the second kind are looked for** in every commit and every text. A match is refused.
- **The GitHub token.** One fine-grained token per repo, read from the macOS keychain for the calls that need it. With it, private repos can be cloned too.
- **`wozka host-step`**, an internal command with which a workflow's shell step asks for one of these. It takes text from files in `.wozka/out/` of the worktree, and never from its arguments. That folder is never committed.
- **A stand-in for GitHub** for the unit tests, and tests against the real GitHub that run only when asked for.

Chosen in this proposal, for the maintainer to confirm:

| Question | Choice | Why |
|---|---|---|
| Which rights does the token need (requirements, section 13, item 11)? | Write access to contents, pull requests and issues, as proposed in section 9 | GitHub's documentation asks for exactly these for the calls used here |
| What of a token can be checked? | That it is fine-grained, and that it cannot read administration settings. Not its repos, and not whether it may change workflows | GitHub documents no way to ask a token what it may do |
| A ticket that changes a file in `.github/workflows/` | The commit is refused, and the files are named | The token should not have that right, so the push would fail later. How such a ticket goes on is for pieces 15 to 17 |
| Mentions, bot commands and closing words (red team finding 9, which has no decision yet) | Made harmless everywhere, also in code, with an invisible character | Bots read the raw text. The price: code copied from a comment can hold that character |
| HTML in posted text | Shown as text, where the requirements say "removed" | A reader sees what was there, and `List<String>` in a sentence survives |
| Images from elsewhere | Become links | Links stay, by the decision of 15 December 2026 |
| Text and commits that hold a secret | Looked for as they are. Not in another encoding | An agent that wants to hide a secret can. This catches accidents |

Not decided here: **who the author of the factory's commits is, and signed commits** (requirements, section 13, item 4). The caller names the author, as for `updateTicket`. There is no default, and commits are not signed.

Out of scope:

| What | Piece |
|---|---|
| Recognising the factory's own comments, and the circuit breaker. Here they are only recorded before and after posting | 11 |
| Checking the token before a run starts. The function for it is here | 10 and 12 |
| Where the token's name, the author and the secrets of a project are configured | The piece with the machine configuration |
| What a pull request says, who asked for what, and its evidence | 15 and 16 |
| Replies to review comments, closing a pull request, deleting branches on GitHub | 16 |
| Ticket status and labels | 13 |
| CI jobs that wait for a human, and the check for that at project setup (finding 1) | Not in the build plan yet |
| Pull requests from a fork | 18 |
| Jira | 20 |
| Submodules | 22 |
| A GitHub App for comments | 24 |

### Requirements and findings covered

| Source | What this change implements | Not covered |
|---|---|---|
| Requirements, section 9 | Fixed host steps that commit and push to the ticket's own branch only. A fine-grained token per repo | Branch protection, which is set on GitHub. The content of a pull request |
| Requirements, section 5 | The pull request is opened under the developer's account and marked as made by the factory. Comments are recorded before posting | A GitHub App |
| Requirements, section 3 | The pull request is linked so that the issue closes on merge | |
| Requirements, section 10, "Ways out of the sandbox are closed" | Images, HTML, and the scan for secrets of level 4 | Links, and secrets in another encoding |
| Requirements, section 10, "Host defaults" | Hooks off, and agent output as data only | |
| Requirements, section 10, "Host commands never trust the worktree" | No link out of the worktree is followed, and no git repo inside it | `.gitmodules` (22) |
| Red team finding 2 | Links that leave the worktree | `.gitmodules` (22) |
| Red team finding 6 | What the host posts | As above |
| Red team finding 8 | The token is checked where that is possible, and is used for single calls only | Rulesets on GitHub, its expiry, the approval by an organization |
| Red team finding 9 | All of its fix | A bot that looks for a plain word |
| Red team finding 1 | Only: no change to a workflow file is committed | The gate for secrets in CI |
| Build plan, piece 9 | All of it, with the stand-in for GitHub | |

## Capabilities

### New Capabilities

- `host-steps`: the fixed steps that commit, push, open a pull request and comment for a ticket, and what each one refuses.
- `github-token`: which credential the factory uses for GitHub, where it comes from, and where it can end up.
- `outgoing-text`: what happens to text and files of an agent before they leave the machine.

### Modified Capabilities

- `host-git`: git may sign in to GitHub with the factory's token, never goes into a git repo inside a worktree, and sends LFS files only to the factory's address.
- `ticket-worktree`: files in `.wozka/out/` do not count as changes when a worktree is brought up to date.
- `test-harness`: a stand-in for GitHub, and tests with the real one only on request.
- `factory-update`: the smoke test also commits in a worktree with planted programs, and uploads an LFS file.

## Impact

- **Code.** New: `src/github/`, `src/outgoing/`, `src/host-steps/` and `src/cli/host-step.ts`. Changed: `src/git.ts`, `src/keychain.ts`, `src/worktree/`, `src/sandbox/ticket-sandbox.ts`, `src/archon.ts`, `src/cli.ts`, and the smoke checks.
- **Developer's machine.** The developer adds one token per repo to the keychain. Without one, public repos can still be read, and nothing can be pushed.
- **GitHub.** The first writes, and the first calls to its API. Everything appears under the developer's name.
- **State store.** No new form. The functions for comments get their first caller.
- **Dependencies.** None. Markdown is read with the parser that Bun 1.4.5 has built in.
- **Order.** Builds on `repo-guard`, which is implemented and not archived yet.
- **Docs.** A new `docs/github.md`. `docs/worktrees.md`, `docs/sandboxes.md`, `docs/testing.md`, `docs/smoke-test.md` and the README. The decisions also go into the design docs, which are kept outside the public repo.
