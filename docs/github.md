# GitHub

The factory reads your repos and writes to them with a token that you store per repo. Four steps write, and nothing else does: commit, push, open a pull request, comment. They are in `src/host-steps/host-steps.ts`. Agents cannot reach GitHub or the token.

Everything appears under your account, because the token is yours.

## The token

A public repo can be read without one. Everything else needs a token for exactly that repo.

1. On GitHub, open Settings, Developer settings, Personal access tokens, Fine-grained tokens, and generate one.
2. Choose "Only select repositories", and only this repo.
3. Under the permissions of the repository, give "Read and write" to **Contents**, **Pull requests** and **Issues**, and nothing more. GitHub adds reading "Metadata" by itself.
4. Choose a date on which it expires. The factory does not see that date. Once it has passed, every fetch and push with the token fails, and the error says how to replace it.
5. Store it in the keychain of macOS. The command asks for the token, so it does not end up in the history of your shell:

```bash
security add-generic-password -s wozka-github -a github.com/acme/webshop -w
```

Write the name of the repo in lower case. To put another token in the place of one, add `-U` before `-w`. `-w` has to stay at the end.

To remove it here, and then on GitHub too:

```bash
security delete-generic-password -s wozka-github -a github.com/acme/webshop
```

A token in your shell (`GITHUB_TOKEN`), of `gh` or in your git settings is not used.

**Before each step that writes, the factory checks** that the token

- is a fine-grained one. A classic token is refused before it is sent anywhere, also for reading
- reaches the repo
- cannot read the administration settings of the repo. One that can has more rights than it needs

**It cannot see** whether the token also reaches other repos, whether it may change workflow files ("Workflows"), or when it expires. GitHub documents no way to ask. So choose these with care.

**Where the token goes:** it is read from the keychain for each call that connects. Git and git-lfs get it through their environment, only for the address of that repo, and only while they run. It is in no argument, file, message or record of the factory, not in Archon's environment and not in a sandbox. A redirect is not followed with it, and the server where GitHub keeps LFS files does not get it. A program that runs as you, outside a sandbox, can read the keychain and the environment of your programs. The factory cannot prevent that.

## What the poller reads

`wozka watch` only reads, with the same token, and needs no other right: reading is part of the rights above. The calls are in `src/github/api.ts`, and what is made of them in [poller.md](poller.md).

| Call | For |
|---|---|
| `GET /user` | Whose token it is: that account is "the developer" |
| `GET /users/{login}` | The numeric id of each person in the [configuration](configuration.md). Only ids are compared |
| `GET /repos/{repo}/issues/events` | Labels, assignments, merges and closes of the whole repo, conditionally, page by page up to 10 pages |
| `GET /repos/{repo}/issues/comments?since=…&sort=updated&direction=asc` | Comments of the whole repo since the last one read, also on pull requests, conditionally |
| `GET /repos/{repo}/pulls/{number}/reviews` | Reviews of each open pull request of a ticket, conditionally |
| `GET /repos/{repo}/issues/{number}`, `…/events`, `…/comments` | Only when something new concerns a ticket: for the trigger rule and the [vouched thread](poller.md#the-vouched-thread) |
| `GET /repos/{repo}/pulls/{number}` | The head commit of a pull request when it is approved |
| `GET /repos/{repo}/collaborators/{login}/permission` | Whether the author of a review has write access |

**What it costs.** A conditional call that GitHub answers with "not modified" does not count against its limit of 5,000 calls an hour per token. A pass without news costs nothing then. The calls are made one after another, and a list is read no more often than GitHub asks in `x-poll-interval`. When GitHub says to wait, the repo is not read again until the time it names.

**Not documented by GitHub, and tried in the tests with GitHub:** the order of the repo's list of events and how far back it reaches, whether `assigner` and `actor` of an assignment can differ, and whether the call for a person's rights works with a fine-grained token. The poller does not rely on the order for what it records, only for what it costs: on a list that is newest first it stops at the page that reaches events it has seen, and asks for the first page conditionally. In any other order it reads every page, up to 10, in each pass.

**What the tests with GitHub showed** (18 December 2026, `github/contract.test.ts` and `github/poller.test.ts`):

| Fact | Found |
|---|---|
| Order of the repo's list of events | Newest first, with ids that grow |
| How far back the list reaches | Not tried |
| An event in the list of one issue (`…/issues/{number}/events`) | Has no `issue` field, unlike the same event in the repo's list. The poller takes the issue from the call |
| `assigner` and `actor` of an assignment | The same person, where both were given. Whether they can differ was not seen |
| `type` of a bot's account | `Bot` |
| A conditional call with the tag of the last answer | Answered "not modified" |
| The rights of a person, with a fine-grained token | Answered: a collaborator of a personal account's repo has `write`, and the review counted |
| `x-poll-interval` | Not tried |
| A pull request whose branch is deleted | Closed by GitHub a few seconds later, not at once |

## The steps

| Function | Does | Result |
|---|---|---|
| `commitWork` | Commits what changed in the worktree: [worktrees.md](worktrees.md#commit-and-push) | `committed` or `nothing` |
| `pushWork` | Pushes the ticket's branch | `pushed`, `current` or `moved` |
| `openPullRequest` | Opens a pull request from the ticket's branch to its base branch. When there is an open one, returns that one as it is | `number`, `url`, `created` |
| `postComment` | Comments on the issue of the ticket, or on its open pull request | `id` |

Workflows call them as a command: [sandboxes.md](sandboxes.md#steps-for-github). From code:

```ts
import type { Author } from '../src/git.ts';
import { commitWork, type HostStepOptions, openPullRequest, pushWork } from '../src/host-steps/host-steps.ts';
import type { Ref } from '../src/state/tickets.ts';

/** Sends the work of an agent to GitHub, and returns the address of the pull request. */
export async function deliver(options: HostStepOptions, ticket: Ref, author: Author): Promise<string> {
  await commitWork(options, ticket, { author, text: '.wozka/out/commit.md' });
  const { result } = await pushWork(options, ticket);
  if (result === 'moved') throw new Error("Somebody else pushed to the ticket's branch");
  const { url } = await openPullRequest(options, ticket, { text: '.wozka/out/pull-request.md', draft: true });
  return url;
}
```

- Each step waits until no agent works on the ticket, stops the sandbox, and checks the `.git` file and `.archon/` as after an agent step.
- Each can be repeated after it failed or was killed. A comment repeated after GitHub took it, but before the factory had its id, is not posted again. When `wozka watch` recognised it meanwhile, the step takes that one. Otherwise it asks GitHub whose the token is (`GET /user`) and reads that one thread (`GET /repos/{repo}/issues/{number}/comments`, up to 10 pages): a comment from that account with the same text, written from a minute before to five minutes after an earlier try, and not known as the factory's yet, is taken as the one posted, and its id is returned (`test/own-comments.test.ts`, "a repeated comment step"). Posted twice it is still when GitHub stored it with another text, which is then not found, or when the factory was killed after it had the id and before the file was removed.
- No step repeats a call by itself. When GitHub asks to wait, the error says until when.
- A comment is recorded before it is posted, so that the factory can tell it from one of yours. When GitHub gave no clear answer, the record stays, because the comment can have arrived. How the poller tells the factory's comments from yours: [poller.md](poller.md#the-factorys-own-comments).
- A comment that is only the word `approved`, apart from white space at its ends, is refused before anything is recorded or sent, on an issue as on a pull request: the poller would take it for an approval of yours, because the factory posts with your account. The word in a sentence is posted (`test/own-comments.test.ts`, "no comment that reads as an approval").
- Each comment counts for the [circuit breaker](poller.md#the-circuit-breaker) from the moment it is recorded, also when GitHub then refuses it. The limits are read from the [machine configuration](configuration.md#the-limits) at each comment, so a changed limit counts at once; a mistake there refuses the comment with the message `wozka watch` gives. A comment that would go over a limit is not posted: the ticket is paused, and the step fails with the command that ends the pause. Nothing is posted on a paused ticket, and the file of the agent stays (`test/circuit-breaker.test.ts`).
- **The notice.** When a ticket is paused, the step posts one comment on the ticket's issue for the other people on it: fixed text that says that the factory paused its work on the ticket, why, and the command that ends the pause. It names nothing of an agent or of GitHub, does not count, and is known as the factory's. It is posted once per pause, also when the step is repeated; when GitHub refuses it, the ticket stays paused and the step's error says so. A ticket that is no issue on GitHub gets the notice on the pull request the comment was for. `noticePause` posts it for a pause of runs.
- `openPullRequest` records the pull request for its ticket with GitHub's time of the answer (its `Date` header), and the poller counts what happens there from then on: [poller.md](poller.md#the-rules).
- Set the computer's clock to be set automatically. The factory compares its own time with GitHub's to tell whether a comment from your account may be its own, and to find the first comment of a repeated step.
- The factory adds below each description that it opened the pull request, and `Closes #12`. GitHub then closes the issue when the pull request is merged into the default branch. For a ticket in Jira it names the ticket.

## What happens to a text

An agent wrote it, so it could make GitHub or a bot do something in your name. Every text is therefore read as Markdown and written anew. `src/outgoing/text.ts` does that, and the functions that post take only its result.

| In the text | Is posted as |
|---|---|
| Headings, lists, tables, code, quotes | The same |
| An image | An image when it is in the same repo on GitHub (`/raw/`, `/blob/...?raw=true` or `raw.githubusercontent.com`). Otherwise a link |
| A link | The same, with an address that begins with `https`, `http` or `mailto`. Any other is shown as text |
| HTML, hidden comments too | Text that everybody can read |
| A diagram (`mermaid`) | A diagram when it has no address, image, settings or HTML other than `<br>`. Otherwise its code |
| Other blocks that GitHub draws: `geojson`, `topojson`, `stl`, `math` | Code |
| `@name`, also of a bot | The same for a reader. Nobody is notified |
| A line that begins with `/` and a word | The same for a reader. No bot finds a command |
| `Fixes #34`, `Duplicate of #34` and their like | The same for a reader. Nothing is closed |
| `[skip ci]`, `skip-checks:` and their like | The same for a reader. CI runs |
| Control characters, and those that cannot be seen or change the direction of the text | Left out, or shown as a code like `\u{202e}` |
| In a commit message: lines such as `Co-authored-by:` and `Signed-off-by:` | Left out |
| More than 60,000 characters. For a title, more than 200 | Cut. A text says so at its end |

What GitHub itself makes of such a text has not been tried yet. The tests so far look at the text that is sent.

**The invisible character.** In the rows with "the same for a reader", the factory puts a zero-width space (U+200B) into the word, also inside code, because many bots read the text as it was sent. So code that you copy from a comment or a description can hold one. Files in the branch are never changed.

**The list of blocks that GitHub draws** is `DRAWN` in `src/outgoing/text.ts`. GitHub describes them in its documentation under "Creating diagrams" and "Writing mathematical expressions". When it starts to draw another kind, that is posted unchecked until it is on the list.

**Not stopped:**

- A link. Whoever clicks on it sends its address to that site.
- A bot that acts on a plain word such as `deploy`, or on a command that begins with another sign, such as `!deploy` or `.deploy`.

## Secrets in what is sent

Before a commit, a push, a pull request or a comment, the factory looks for the values of the secrets that were [passed into the ticket's sandbox](sandboxes.md#secrets). It looks in the text, before and after it was rewritten, and in every new commit: the message, the names of files, the files, and those in Git LFS. When it finds one, nothing is sent, and the error names the secret and the place. When the keychain does not give a value, the step is refused too.

A push looks again at every commit that GitHub does not have yet, because you can have changed the value since.

**It does not find** a value in another encoding, such as Base64, or one that is cut in parts. It also does not know a secret that you took off the ticket. An agent that wants to hide a secret can, so this is a net for accidents. Pass into a sandbox only what opens nothing important.

A value that is an ordinary word, such as `test`, is found wherever that word is. Choose another value then.
