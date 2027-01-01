# GitHub

The factory reads your repos and writes to them with a token that you store per repo. Seven steps write: commit, push, open a pull request, comment, reply to review comments, move the status of the ticket's issue on its Projects, and close a story's spec pull request (`close-spec`). Push, pull request and reply also go to a story's spec branch and spec pull request with `--spec` ([stories.md](stories.md)). They are in `src/host-steps/host-steps.ts`, and their options in [sandboxes.md](sandboxes.md#steps-for-github). Besides them only the end of a ticket writes: it closes the ticket's pull requests and deletes the branches the factory made ([review.md](review.md)). Agents cannot reach GitHub or the token.

Everything appears under your account, because the token is yours. With [a GitHub App of your own](github-app.md), the comments, replies and notices appear under the app's name instead. Everything else stays under your account, except a story's spec pull request when you ask for that.

## The token

A public repo can be read without one. Everything else needs a token for exactly that repo.

1. On GitHub, open Settings, Developer settings, Personal access tokens, Fine-grained tokens, and generate one.
2. Choose "Only select repositories", and only this repo.
3. Under the permissions of the repository, give "Read and write" to **Contents**, **Pull requests** and **Issues**, and nothing more. GitHub adds reading "Metadata" by itself.
   Only for [ticket statuses](#ticket-statuses), and optional: under the permissions of the organization that owns your Projects, "Read and write" to **Projects**. GitHub grants it for every Project of that organization, not for one repo or one Project. Without it, everything else works, and the factory moves no status.
   Only when an environment with required reviewers is [the gate of your CI](#secrets-in-ci), and optional, on a private repo: "Read-only" to **Actions**.
   Only for [pull requests you hand to the factory](#reading-ci), and optional, on a private repo: "Read-only" to **Commit statuses** and **Actions**. Without them, issues are worked on as before, and a pull request you hand over gets one comment that its CI cannot be read.
4. Choose a date on which it expires. The factory does not see that date. Once it has passed, every fetch and push with the token fails, and the error says how to replace it.
5. Store it. The command asks for the token, so it does not end up in the history of your shell:

```bash
wozka credential set github-token github.com/acme/webshop
```

The same command puts another token in the place of one. The token is then in the keychain on macOS, and in the keyring or a private file on Linux: [credentials.md](credentials.md).

To remove it here, and then on GitHub too:

```bash
wozka credential remove github-token github.com/acme/webshop
```

A token in your shell (`GITHUB_TOKEN`), of `gh` or in your git settings is not used.

**Before each step that writes, the factory checks** that the token

- is a fine-grained one. A classic token is refused before it is sent anywhere, also for reading
- reaches the repo
- cannot read the administration settings of the repo. One that can has more rights than it needs

**It cannot see** whether the token also reaches other repos, whether it may change workflow files ("Workflows"), or when it expires. GitHub documents no way to ask. So choose these with care.

**Where the token goes:** it is read from [where it is stored](credentials.md) for each call that connects. Git and git-lfs get it through their environment, only for the address of that repo, and only while they run. It is in no argument, file, message or record of the factory, not in Archon's environment and not in a sandbox. A redirect is not followed with it, and the server where GitHub keeps LFS files does not get it. A program that runs as you, outside a sandbox, can read the keychain and the environment of your programs. The factory cannot prevent that.

## What the poller reads

`wozka watch` only reads, with the same token (never with one of an app), and needs no other right: reading is part of the rights above. The calls are in `src/github/api.ts`, and what is made of them in [poller.md](poller.md).

| Call | For |
|---|---|
| `GET /user` | Whose token it is: that account is "the developer" |
| `GET /users/{login}` | The numeric id of each person in the [configuration](configuration.md), and of the account of [your app](github-app.md). Only ids are compared |
| `GET /repos/{repo}/issues/events` | Labels, assignments, merges and closes of the whole repo, conditionally, page by page up to 10 pages |
| `GET /repos/{repo}/issues/comments?since=…&sort=updated&direction=asc` | Comments of the whole repo since the last one read, also on pull requests, conditionally |
| `GET /repos/{repo}/pulls/{number}/reviews` | Reviews of each open pull request of a ticket, conditionally |
| `GET /repos/{repo}/issues/{number}`, `…/events`, `…/comments` | Only when something new concerns a ticket: for the trigger rule and the [vouched thread](poller.md#the-vouched-thread). The record reads the issue's events at the trigger and at each comment of someone who can start work, for who added each label |
| `POST /graphql`, the operation `TextEdits` | Who edited the text of an issue or a pull request, and when, up to 100 edits. It is a query and changes nothing. GitHub's REST API does not tell this. Asked when the first record of a ticket is taken, and again at each action that can end [the wait for a confirmation](poller.md#the-gap-of-the-first-record). Who changed the title is in the issue's events, as `renamed` |
| `GET /repos/{repo}/pulls/{number}` | The head commit of a pull request when it is approved |
| `GET /repos/{repo}/collaborators/{login}/permission` | Whether the author of a review has write access |
| `GET /repos/{repo}` | The repo's id, once per run of the command, when GitHub names a next page by it. Its default branch, for [secrets in CI](#secrets-in-ci) |
| `GET /repos/{repo}/contents` and `…/contents/.github/workflows` | Which files the root of the default branch has, and which workflows, conditionally, every 10 minutes: [secrets in CI](#secrets-in-ci) |
| `GET /repos/{repo}/git/blobs/{sha}` | Each workflow, once for each content |
| `GET /repos/{repo}/environments/{name}` | Whether an environment has required reviewers, when a job that uses secrets has no other gate. Needs "Read-only" for **Actions** on a private repo |

**Next pages.** A list of more than one page names its next page in the answer, and the token goes along to it. The factory follows it only on GitHub's own address and for this repo: below `/repos/{repo}/`, or below `/repositories/{id}/` with this repo's own id, which is how GitHub names the next pages of `/issues/events`. It then asks for that page below `/repos/{repo}/`. Any other place is refused, and the list is read again in the next pass (`test/github-api.test.ts`, "the next page of a list").

The step `status` also reads, and writes only the Status of the ticket's own issue on a Project. Both calls are `POST /graphql`, because GitHub's REST API has no call that lists the Projects an issue is on:

| Operation | For |
|---|---|
| `IssueProjects` | The items of the issue on Projects, up to 20 and without archived ones: per item its Project, the Project's single-select field `Status` with its options in the order of the board, and the item's option |
| `MoveItem` (`updateProjectV2ItemFieldValue`) | Sets the Status of one item to one option |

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

**Who edited a text** (26 December 2026, `github/contract.test.ts`, with a fine-grained token that has the rights above and no other for this):

| Fact | Found |
|---|---|
| The edits of an issue and of a pull request | Shown, each with its time and the numeric id of its editor, newest first |
| A text that was never edited | No entry. With the first edit GitHub adds one for the text as it was created, with the time of the creation. The factory leaves that one out |
| An edit by another account, and a later one by the owner of the token | Both listed, each with its own editor |
| A change of the title | No edit of the text. It is the event `renamed` in the list of the issue, with who did it, also for a pull request |
| The issue's `updated_at` after a comment, and after a label | The same second as the comment and the label |

Not tried: an edit by an app or a bot, an editor whose account is gone, more than 100 edits, and a token that GitHub refuses the edits. The factory takes an editor that GitHub does not name for someone who cannot start work, and without the edits it goes by `updated_at`. In 12 edits the list and the event were there at the first look, about a second after the change. A reaction, and a mention in another issue, do not change `updated_at`. A deleted comment does, and leaves no event.

## What the review loop and the close write

The calls of the [review loop and the close](review.md), in `src/github/api.ts`. They need no right beyond those of the token above.

| Call | For | Right |
|---|---|---|
| `GET /repos/{repo}/pulls/{number}/comments` | The review comments of a pull request, for the [vouched record](poller.md#the-vouched-thread) and a repeated `reply` step | Pull requests: read |
| `POST /repos/{repo}/pulls/{number}/comments/{id}/replies` | A reply in the thread of a review comment. GitHub answers with the reply's id and the id of the review it makes of the reply | Pull requests: write |
| `PATCH /repos/{repo}/pulls/{number}` with `state: closed` | Closing the ticket's pull request when its issue was closed. One that is closed already stays closed | Pull requests: write |
| `DELETE /repos/{repo}/git/refs/heads/{branch}` | Deleting the branch the factory made for the ticket. The name comes from the factory's record; one with an empty part or `..` is refused before any call, and each part is sent encoded | Contents: write |

A branch that GitHub answers with 404, or with 422 and "Reference does not exist", is gone already, as when the repo deletes merged branches by itself. Any other refusal leaves it, and `wozka watch` says GitHub's reason. A call without an answer leaves the ticket where it is, and the next pass tries again (`test/github-api.test.ts`, "the calls of the review loop and the close").

**What the tests with GitHub showed** (19 December 2026, `github/contract.test.ts`): a reply makes a new review by your account, in the state `COMMENTED`, named in the answer as `pull_request_review_id`, and names the comment it answers in `in_reply_to_id`. Marking a draft ready and converting it back gives the issue events `ready_for_review` and `convert_to_draft`. Closing a closed pull request answers 200 with it closed. Deleting a branch that is not there answers 422 "Reference does not exist". Not tried: deleting a protected branch, which needs a repo where GitHub offers protection.

## What the factory asks as your app

Only where [an app](github-app.md) is configured for the owner of the repo. The calls are in `src/github/app.ts`. A step that posts makes the first two, then posts with the token it got; the check before a run and at the start of `wozka watch` makes only the first.

| Call | For | Signed with |
|---|---|---|
| `GET /repos/{repo}/installation` | Whether the app is installed there, is not suspended, and has the rights it needs and no other | The app's key |
| `POST /app/installations/{id}/access_tokens` | A token for this one repo, to write issues and pull requests. An answer with any other right or repo is refused | The app's key |
| `GET /app` | `wozka app-key` only: whether the key is that of the app with this id | The app's key |
| `POST /repos/{repo}/issues/{number}/comments`, `POST /repos/{repo}/pulls/{number}/comments/{id}/replies`, and with `spec_pull_requests` `POST /repos/{repo}/pulls` | Posting | The app's token |

## The steps

| Function | Does | Result |
|---|---|---|
| `commitWork` | Commits what changed in the worktree: [worktrees.md](worktrees.md#commit-and-push) | `committed` or `nothing` |
| `updateWork` | Merges the latest base branch into the ticket's branch, leaves a conflict for an agent, and writes the change for the review into `.wozka/in/`: [workflows.md](workflows.md#what-the-agent-reads). For a [pull request handed to the factory](pull-requests.md), only on a conflict of a trial merge, or with `ifAsked` when the agent asked for it in `update.json` | `current`, `updated` or `conflict` with `files` |
| `pushWork` | Pushes the ticket's branch, or with `spec` its spec branch. Refused before it connects for a pull request from a fork. After a push of the spec it reads the repo (`GET /repos/{repo}`) for GitHub's time, which an approval has to be later than: [stories.md](stories.md#how-to-approve) | `pushed`, `current` or `moved` |
| `openPullRequest` | Opens a pull request from the ticket's branch to its base branch. When there is an open one, returns that one as it is. One that is no draft moves the ticket from `build` to `review` | `number`, `url`, `created` |
| `postComment` | Comments on the issue of the ticket, or on its open pull request. For a pull request handed to the factory, both are that pull request | `id` |
| `postVerdict` | For a pull request handed to the factory: one plain comment on it, never a review, with the verdict line from `verdict.json`, the commit judged, and the agent's texts: [sandboxes.md](sandboxes.md#steps-for-github) | `id`, `verdict`, `commit` |
| `postReplies` | Replies in the threads of review comments of the ticket's open pull request, and posts one answer there, from the agent's `replies.json`: [below](#replies-to-review-comments) | `posted`, `unanswered`, `nothing` |
| `moveStatus` | Moves the Status of the ticket's issue, or of the pull request handed to the factory, on its Projects: [ticket statuses](#ticket-statuses). At `started` also the ticket from `spec` to `build`, and for a pull request at `review` from `build` to `review` | per Project, `result` |

For a ticket with several repos ([superprojects.md](superprojects.md)), `commitWork`, `updateWork` and `pushWork` do all of them, `openPullRequest` opens one pull request in each repo with a change, and `postReplies` posts each reply in the repo it names. Every repo's token is checked before the first call that writes. `openMissing` is the form of `openPullRequest` for a fix run, `pull-request --missing`. A repo whose last pull request was merged, with nothing more on the ticket's branch, is neither pushed nor given another one (`test/superproject-merge-kept.test.ts`).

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
- For a ticket with several repos, no pull request holds a closing word: the first merge would close the issue while the others are open. The factory writes `Part of acme/platform#12`, and links the pull requests that were opened before it (`test/outgoing-text.test.ts`, "one of several"). It closes the issue itself at the end ([superprojects.md](superprojects.md#when-a-pull-request-is-merged-or-closed)).
- For every other ticket, the factory adds below each description that it opened the pull request, and `Closes #12`. GitHub then closes the issue when the pull request is merged into the default branch. A pull request into another branch, such as a base branch named in the [machine configuration](configuration.md), leaves the issue open. For a ticket in Jira it names the ticket and closes nothing, and the issue gets a link to the pull request: [jira.md](jira.md#what-the-factory-writes-on-an-issue).

## Replies to review comments

`postReplies` (the step `reply`) answers a review for a fix run ([review.md](review.md)). The agent writes `.wozka/out/replies.json`:

```json
{ "replies": [{ "to": 9001, "text": "Rounded now." }], "answer": "All three are done." }
```

- `to` is the id of a review comment of the ticket's open pull request. The step posts only to review comments in the ticket's [vouched record](poller.md#the-vouched-thread) that are not the factory's own: the ids come from the factory's records, never from a file of the worktree. One id that is not allowed refuses the step, and nothing is posted (`test/host-steps-review.test.ts`, "escape: a comment of another pull request", "escape: the agent changed its input", "escape: a reply to the factory's own reply"). A reply to a reply goes to the first comment of its thread, as GitHub takes it.
- The file is data: any key or type other than those above refuses the step, without quoting it. It is read as every text of an agent's: no link, directly in `.wozka/out/` ("escape: replies.json is a link, or not of the form").
- Every reply and the answer go through the rules of every comment: cleaned, scanned for secrets, refused when only `approved`. All are checked before any is posted: one refusal posts nothing ("escape: a secret in a reply").
- **For a ticket with several repos**, each reply also needs `repo`, as in `{ "to": 9001, "repo": "github.com/acme/platform-api", "text": "..." }`. A reply without it, or whose comment is not in that repo by the record, refuses the step (`test/superproject-review.test.ts`, "escape: the same id in another repo"). The answer is posted on each open pull request with a review or comment that the run was started for, and when there is none, on the oldest open one. A pull request can be merged while the run works. The replies to its comments are then not posted, but named among the unanswered, and the others are posted ("one was merged while the run worked"). `unansweredIn` names what `unanswered` has, with the repos.
- The step counts once for the circuit breaker, before the first is posted, however many replies it posts: a notice of kind `replies` with the fingerprint of the file. Repeated with the same file, as after a kill, it does not count again, and does not post again what is known as the factory's in that thread with the same text, nor a reply GitHub took before the factory had its id (`test/circuit-breaker.test.ts`, "the replies of one step count once"; `test/host-steps-review.test.ts`, "a repeated step", "killed after GitHub took a reply").
- For each reply GitHub makes a review by your account. The step records the reply's id and that review's id as the factory's, so neither starts a fix run ([poller.md](poller.md#the-factorys-own-comments)).
- It prints the ids it posted, and in `unanswered` the review comments of the pull request in the record whose thread still waits for an answer: its latest comment is someone else's, and this step posted nothing there ("a comment left unanswered is named"). `nothing` says that the file held no reply and no answer, or only replies on a pull request that ended during the run; then nothing is posted.

## Ticket statuses

A workflow calls `wozka host-step status --to started` when it starts executing the spec, and `--to review` once it has opened the code pull request ([sandboxes.md](sandboxes.md#steps-for-github)). For a ticket that is an issue on GitHub, or a pull request handed to the factory, the factory then sets, on each Project the issue or pull request is on, the single-select field `Status` to the first of the [configured names](configuration.md#ticket-statuses) that the field has. By default "In Progress" for `started`, and "In Review", "Review" or "Code Review" for `review`. It is in `moveStatus` in `src/host-steps/host-steps.ts`, with its rule in `src/host-steps/status.ts`; the tests are in `test/ticket-status.test.ts`.

- **Never backwards.** An item moves only when its Status is empty, or is an option before the target in the order of the board's columns. A ticket that someone moved further, to "Done" for example, stays there, and asking again changes nothing. There is no moment for "Done": GitHub closes the issue when its pull request is merged.
- **Each Project on its own.** An issue on two Projects is moved on both, by the same rules.
- **When nothing fits** (the issue is on no Project, a Project has no single-select field `Status`, or none of the names) nothing changes there, nothing is posted, and the step succeeds. Its result names each Project, what happened there and the names looked for.
- **Only the ticket's own issue.** The issue comes from the factory's records, and the names from your machine configuration. Nothing in the worktree, the repo or what an agent wrote chooses the issue, the Project or the status. An item in GitHub's answer that holds another issue is left alone and named (`other-issue`).
- **Only the pull request's own items.** For a pull request handed to the factory, the step reads that pull request's `projectItems` and moves only the items whose content is that pull request. The issue it closes is never moved: it stays where it is ("escape: the issue a pull request closes is not changed").
- **When a call fails**, the step fails and names the Project. What was moved before stays moved; repeat the step for the rest.
- **A ticket in Jira** has its own rules, and nothing goes to GitHub for it: [jira.md](jira.md#statuses). So does work that is [linked to an issue in Jira](jira.md#required-tickets), beside its item on a Project (`test/jira-status.test.ts`).
- **No issue.** A ticket whose number GitHub knows only as a pull request that is not one handed to the factory says `not-an-issue`, and nothing is sent. A developer's spec from the terminal that is linked to none in Jira has no issue: the step sends nothing and says `no-issue`, and the factory's own stage still moves (`test/ticket-status.test.ts`, "a developer's spec").
- **The factory's own stage follows.** After `started`, also when nothing fits or the ticket is no issue, the ticket moves from `spec`, or for a story from `spec-approval`, to `build` in the factory's records; after a move that failed it does not. For a pull request handed to the factory, `review` moves it from `build` to `review`, also when nothing fits, since it opens no pull request ("after the verdict"). When `pull-request` has opened or found a pull request that is no draft on GitHub, it moves the ticket from `build` to `review`, in the same transaction that records the pull request. A draft leaves it in `build` until the step finds it marked ready. Neither ever moves a ticket back: [workflows.md](workflows.md#the-stage). Tests: `test/ticket-work.test.ts`, "the stage of a ticket at work".

**The right "Projects: Read and write"** is the token's only right that reaches beyond the repo: GitHub grants it per organization, so the token can then change every Project of that organization that your account can change. Add it only if you want statuses moved. Without it, GitHub is expected not to show the token the issue's Projects, either by leaving them out or by refusing the whole list; the step then says that the issue is on no Project the token can see, with what GitHub said (`refused`), moves nothing, and succeeds.

Tried with the real GitHub: an issue of a personal account's repo, on a Project of another personal account. GitHub's `projectItems` answers no item and no error, both to the fine-grained token of the repo's owner and to a classic token of the Project's owner with the `project` scope; for that classic token the issue's `projectsV2` does name the Project. So the factory sees an issue on a Project of another account as on no Project, and the step says so and moves nothing.

Tried with the real GitHub: a pull request of a personal account's private repo, on a Project of that same account. The settings of a fine-grained token of a personal account offer no right for Projects, so a fine-grained token cannot change a Project of a personal account: the factory moves Projects of an organization only. GitHub counts the pull request's item but does not show it to that token; the factory counts it as unseen, and the step says that the pull request is on no Project the token can see.

**(unverified)** What GitHub answers for a Project of an organization when the token lacks the right, and that a token with the right moves a pull request's item. The [tests with GitHub](testing.md#the-tests-with-github) try it when you name an issue or a pull request on a Project.

A Project's own workflows react to a change by the factory as to one of yours, for example "Item closed" or "Status changed" automations of the board.

## Secrets in CI

**Each push of the factory runs your repo's CI, before anybody has read the code.** The factory pushes to a branch of the repo itself, under your account, so GitHub gives the jobs the secrets of the repo, as it does for your own pushes. The code was written by an agent. One line in a test or a script can send every secret of the job away, and the sandbox does not help: CI runs on GitHub's machines, or on yours.

So `wozka watch` reads the workflows of GitHub Actions on the default branch of each repo it watches, and **starts no run in a repo with a job that gets one of these three and that nothing holds back** ([poller.md](poller.md#ci-that-gives-secrets-away)). The factory looks again [at each push](#the-check-at-the-push). There are two ways out: a gate on each such job, or [accepting the risk](configuration.md#secrets-in-ci), which has a key for each kind.

| What the job gets | When it counts | The key that accepts it |
|---|---|---|
| **Secrets** | The job names one in an expression, such as `${{ secrets.DEPLOY_KEY }}`, or the `env` of its workflow does; it hands secrets to another workflow; or it may sign in to a cloud (`id-token: write`, or `write-all`). A condition on a step does not change that, because the whole job gets the secrets. `GITHUB_TOKEN` is not one of them, since every job has it: its rights count instead | `ci_secrets` |
| **A token that can write** | The rights of its `GITHUB_TOKEN` hold `write` for anything but `id-token`, or are `write-all`, or hold a value that the factory cannot read, or **nobody stated any** | `ci_rights` |
| **A runner of the repo's own** | `runs-on` is anything but one of [GitHub's own labels](#runners) | `ci_runners` |

### Rights

With a token that can write, the code of a branch can push, publish a package or change a pull request. The rights of a job are the ones in its own `permissions`, or else in those of its workflow. When neither has the block, a setting of the repo or its organization decides, and the factory cannot read it. So such a job counts. Add this on top of the workflow, on the default branch:

```yaml
permissions: { contents: read }
```

A job that has to write, such as one that makes a release, keeps its own block. It does not count when it only runs on the default branch or for a tag. For a job that calls another workflow its own rights count, because GitHub gives the other workflow no more.

### Runners

GitHub's own runners are new for each job and gone after it. A runner of your own can reach your network, and can keep what a job left there. Only a single label of this list counts as GitHub's, taken from [GitHub's documentation](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) on 1 January 2027:

- Linux: `ubuntu-latest`, `ubuntu-26.04`, `ubuntu-24.04`, `ubuntu-22.04`, `ubuntu-26.04-arm`, `ubuntu-24.04-arm`, `ubuntu-22.04-arm`, `ubuntu-slim`
- Windows: `windows-latest`, `windows-2025`, `windows-2025-vs2026`, `windows-2022`, `windows-11-arm`, `windows-11-vs2026-arm`
- macOS: `macos-latest`, `macos-26`, `macos-15`, `macos-26-intel`, `macos-15-intel`, `xcode-27`, `macos-latest-large`, `macos-26-large`, `macos-15-large`, `macos-latest-xlarge`, `macos-26-xlarge`, `macos-15-xlarge`, `xcode-27-xlarge`

Everything else counts: `self-hosted`, several labels, a group, any other label, and a value that is worked out during the run. `${{ matrix.os }}` is read from the matrix of the job when that writes all its values out, and a job that calls a workflow of the same repo gets the runners of that workflow's jobs. GitHub's larger runners for Linux and Windows have a label that your organization chose, so the factory cannot tell them from your own: the message says "may".

### The gate

Add the `if` to each job that counts, and `labeled` to the types of `pull_request`. A person has to do it, on the default branch: the factory never changes a workflow.

```yaml
on:
  pull_request:
    types: [opened, synchronize, reopened, labeled]
jobs:
  e2e:
    if: ${{ !startsWith(github.head_ref || github.ref_name, 'wozka/') || (github.event.action == 'labeled' && github.event.label.name == 'ci-ok') }}
```

- **Nothing changes for other branches.** For a branch of the factory, which begins with `wozka/`, the job is skipped.
- **Read the change, then add the label `ci-ok` to the pull request.** The job then runs for the commit that is there. Use another name if you like: the factory knows the label from the condition only, and never adds one.
- **The approval is for one commit.** After the next push the job is skipped again. To approve that one too, take the label off and add it again.
- **A skipped job looks like a passed one.** GitHub counts it as passed for a required check, so a reviewer can take the pull request for tested. Add the label before you ask for a review.
- **`contains(github.event.pull_request.labels.*.name, 'ci-ok')` is no gate.** The label is still there after the next push, so code that nobody read would run. The factory refuses it.
- **Whoever can add labels can open the gate.** On GitHub that takes the triage role or more. The factory's token could do it as well, so the gate holds back what an agent wrote. It is no protection from somebody who took over your machine.

**An environment with required reviewers is a gate too**, and the better one where GitHub offers it: for public repos, and for private ones with GitHub Enterprise. Name it in the job, such as `environment: ci`; a name that an expression chooses does not count. On a private repo the factory can see the reviewers only when its token has "Read-only" for **Actions**; without it the job counts as one without a gate.

A job that needs a gated job is held back with it, unless its own condition lets it run after a skipped job, as `always()` does.

**A workflow for deployments** (`deployment`, `deployment_status`) runs on the commit that was deployed. When a host makes a preview of each pushed branch, that is a commit of the factory. The condition above is no gate there: GitHub names no branch when the deployment was made of a commit, and no label. Use an environment with required reviewers. `if: github.ref == 'refs/heads/main'` passes too, and then the job runs only for a deployment that names that branch.

A job that runs only once a pull request was merged, by `if: github.event.pull_request.merged`, needs no gate: the factory merges nothing, so a person agreed.

The gate by branch and label was tried on GitHub on 26 December 2026, with the job above in a private repo: it was skipped for a push to a branch of the factory and for its pull request, ran with its secret once `ci-ok` was added, and was skipped again after the next push (`github/ci-gate.test.ts`, [testing.md](testing.md#the-tests-with-github)). The rest of what this section says of GitHub Actions, environments with reviewers included, is from its documentation.

### The check at the push

The look before a run cannot see everything: the base branch of a ticket can have a workflow that the default branch lacks, a spec branch can be from before the gate, and somebody can change a workflow while a run is at work. So the step that pushes judges the workflows once more, right before it sends anything, by the same rules, gates and acceptances:

- the files of the commit that it is about to push, for every event, and with the exact name of the branch;
- the files of the base branch as GitHub has it then, for the events of a pull request;
- the files of the default branch for `pull_request_target`, when that is another branch than the base.

When a job counts there, **nothing is sent**: no commit, no file of Git LFS and no branch, and with several repos to none of them. The step fails, and the run with it:

```text
Nothing was pushed to github.com/acme/webshop: its CI would give secrets to code that an agent wrote, before anybody read it. In deploy.yml: the job deploy gets secrets. Add a gate to the job (docs/github.md, "Secrets in CI"), or accept the risk with: wozka config set ci_secrets accepted --project github.com/acme/webshop
```

The commits stay in the ticket's worktree. Add the gate on the base branch, or accept the risk, and then comment on the ticket: the workflow starts again (`test/dispatch-work.test.ts`, "escape: CI would give secrets to the push"). The workflows of the factory merge the base branch before they push code, but `story` and `spec-fix` push the spec branch without that. So a spec branch from before the gate stays without one. Close the spec pull request to start over. For a pull request that you handed over they merge the base branch only on a conflict or when the agent asks, so one whose branch is from before the gate has to be brought up to date first, with "Update branch" on GitHub or `@dependabot rebase`. Then comment on it.

**For a pull request that you handed over**, the commits then go to a branch of the factory's beside it, when CI gives nothing away there ([pull-requests.md](pull-requests.md#a-fix-beside-the-branch)). Only when it does there too, nothing is sent.

### What the check does not see

- **A workflow of another repo that a job calls.** Its file is not in your repo, so what it does and its runners are not looked at. Secrets that the job hands over count, and so do the job's own rights.
- **A runner of your own with a label of GitHub's.** You can give yours the label `ubuntu-latest`, and nothing in the workflow shows it.
- **A base branch that is moved during a run.** The check at the push uses the base branch that the ticket had when the run began. When somebody gives the pull request another one meanwhile, its workflows are not looked at.
- **What only the merge of two versions holds.** For a pull request GitHub runs the workflow as it is after a merge of both branches. The factory judges the file of each branch, not the merge, so a trigger that came on one of them and a job that came on the other are not seen together.
- **Workflows that something else starts**, such as `workflow_run`, `issue_comment` or a schedule. They run the code of the default branch, unless they fetch that of the pull request. Look at yours.
- **A merge queue** (`merge_group`). It runs the code of the pull requests in the queue, with the secrets. Somebody put them there, which counts as their approval: read the change first.
- **A package that a branch publishes** (`registry_package`). The workflow runs on the commit of the package, so look at yours when CI publishes one for each branch.
- **Secrets of an environment in a workflow that a job calls** without handing any over.
- **Other CI systems.** `wozka watch` names their files when it finds one. Which secrets they give to a branch, only their own settings say.
- **What a job can reach without any of these**, such as a service that asks for no sign-in.

## Reading CI

For a pull request you hand to the factory, it reads the CI of the pull request's head commit, and decides from it whether to fix the pull request or to check it ([pull-requests.md](pull-requests.md)). It reads, with the repo's token:

- the check runs of the commit, the latest of each check;
- its commit statuses, the latest of each context, which other services set;
- its workflow runs of GitHub Actions, for a run that waits for an approval and has made no check run yet, and for one that failed without a failed job;
- before a run starts, the log of each failed job of GitHub Actions.

The step `verdict` reads the workflow runs of the commit once more before it posts, and when one failed also the check runs, or the jobs of the failed runs in their place.

It is in `src/github/ci.ts`. What counts as red, green and waiting, and what reaches the agent in `.wozka/in/ci.json`, is in `src/pull/ci-state.ts`. The tests are in `test/ci-results.test.ts` and in `test/github-api.test.ts`, "CI of a commit".

- **Only reads.** No step that writes needs these rights, and the check before a step that writes does not ask for them.
- **A public repo** needs no new right: GitHub shows its CI to anyone. Tried once with the real GitHub, with a fine-grained token of another repo, on a public repo with GitHub Actions: its check runs, commit statuses, workflow runs and the log of a failed job were read.
- **A private repo** needs "Read-only" to **Commit statuses** and **Actions**. Without the one for commit statuses, or without both the one for check runs and the one for Actions, the CI cannot be read: the pull request gets one comment that names the rights, and nothing starts.
- **Check runs.** GitHub names the right `checks=read` for them. When it refuses them, the factory reads the jobs of GitHub Actions in their place, with the right for Actions, and says so in `ci.json`: the checks of other apps are then not seen. Commit statuses of other services are still read.
- **Without the right for Actions** only, the CI is read and decided, and `ci.json` says that the logs could not be read. A workflow run that waits for an approval, such as the first contribution from a fork, is then not seen, and the pull request can look as if it had no CI. A workflow that failed without a job is not seen either, and `ci.json` says so.
- **A workflow run that failed without a failed job.** The factory looks at the latest run of each workflow and event. A failed check run belongs to a workflow run when it is in the run's check suite; where jobs are read in the place of check runs, they are read for each run. When GitHub gives no check suite for a run, the factory cannot match check runs to it, and names it as failed without a failed job. What it does with such a run is in [pull-requests.md](pull-requests.md#how-ci-decides).
- **The log of a job.** GitHub answers with a redirect to a host that stores it. The factory asks that host once, without the token and without following another redirect, and reads at most 10 MB of the log. `ci.json` keeps the last 20,000 characters of each log.

Tried with the real GitHub: a private repo of a personal account, with a fine-grained token that has "Read and write" to Contents, Pull requests and Issues. The check runs, the commit statuses and the workflow runs of a commit were each refused with 403, and GitHub named the rights `checks=read`, `statuses=read` and `actions=read`. The factory then says that the CI cannot be read. The [tests with GitHub](testing.md#the-tests-with-github) try this when you say what your token may read.

The settings of a fine-grained token offer no right for check runs ("Checks"), so on a private repo the factory always reads the jobs of GitHub Actions in their place.

Tried with the real GitHub, on a private repo of a personal account with a fine-grained token that also has "Read-only" to Commit statuses and Actions: the check runs are still refused with 403, the commit statuses and the workflow runs are read, and the factory reads the CI with the jobs of GitHub Actions in place of the check runs, as `ci.json` notes.

Tried with the real GitHub, on that repo and with that token: a workflow started by hand, with one job that fails on purpose. The factory read the log of the failed job through the redirect that GitHub answers, whole and without the token, and `ci.json` would hold its end. Without the right for Actions, a log is never asked for on a private repo: the check runs and the workflow runs are both refused first, so the CI cannot be read.

Seen on the real GitHub on 26 December 2026, by reading only:

- **Jobs that come late.** Of 11 runs of a workflow with one job, on a private repo, 3 had a job whose time of creation was 7 to 9 seconds after the end of the run. All 3 were skipped.
- **Runs without a job.** Six runs that concluded `startup_failure` and one that concluded `failure`, on two public repos, had no job, and no check run in their check suite.

Tried with the real GitHub on 27 December 2026, once, on a private repo of a personal account with a fine-grained token that has the rights above: a push to a branch with one workflow file that is not valid, whose job has no `runs-on`. GitHub made a run that ended at once with `failure`, with the path of the file as its name, and with no job and no check run. The check runs were refused with 403, so the factory asked for the jobs of the run and found none. It waited until two minutes after the end of the run, and then counted it as a workflow that failed without a failed job. In the first second after the push GitHub listed no run yet, so for that moment the commit looked as if it had no CI.

Not seen: whether check runs come late too, how long a job can take to be listed, and whether GitHub still lists a failed check run when a run for another event has a newer one of the same name.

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
| `PLAT-9 #done`: the key of a Jira issue, and behind it on the same line a word with `#` | The same for a reader. Jira finds no command (a Smart Commit) |
| Control characters, and those that cannot be seen or change the direction of the text | Left out, or shown as a code like `\u{202e}` |
| In a commit message: lines such as `Co-authored-by:` and `Signed-off-by:` | Left out |
| More than 60,000 characters. For a title, more than 200 | Cut. A text says so at its end |

What GitHub itself makes of such a text has not been tried yet. The tests so far look at the text that is sent.

**The invisible character.** In the rows with "the same for a reader", the factory puts a zero-width space (U+200B) into the word, also inside code, because many bots read the text as it was sent. So code that you copy from a comment or a description can hold one. Files in the branch are never changed.

**Smart Commits.** A Jira that is connected to the repo reads commit messages, and `PLAT-9 #done` in one moves that issue. Titles and descriptions count too, because a squash merge makes a commit message of them. So each word with `#` behind a key is broken, however far behind it on the line, also when the key is written in small letters or is in the address of a link. In the address of such a link, the first letter behind the `#` is written as its code (`#%64one`). The page opens, but a site that does not read the code does not jump to the place in it. What the factory itself writes, `Ticket: PLAT-7`, stays as it is, so that Jira shows the commit on the ticket. The key is checked, and in a commit message it is always the last line. None of this was tried with a real Jira. `test/outgoing-jira.test.ts` tests the text that is sent.

**The list of blocks that GitHub draws** is `DRAWN` in `src/outgoing/text.ts`. GitHub describes them in its documentation under "Creating diagrams" and "Writing mathematical expressions". When it starts to draw another kind, that is posted unchecked until it is on the list.

**Not stopped:**

- A link. Whoever clicks on it sends its address to that site.
- A word with `#` behind a Jira key that somebody else writes, such as you when you change the message of a merge.
- A bot that acts on a plain word such as `deploy`, or on a command that begins with another sign, such as `!deploy` or `.deploy`.

## Secrets in what is sent

Before a commit, a push, a pull request or a comment, the factory looks for the values of the secrets that were [passed into the ticket's sandbox](sandboxes.md#secrets). It looks in the text, before and after it was rewritten, and in every new commit: the message, the names of files, the files, and those in Git LFS. When it finds one, nothing is sent, and the error names the secret and the place. When the keychain does not give a value, the step is refused too.

A push looks again at every commit that GitHub does not have yet, because you can have changed the value since.

**It does not find** a value in another encoding, such as Base64, or one that is cut in parts. It also does not know a secret that you took off the ticket. An agent that wants to hide a secret can, so this is a net for accidents. Pass into a sandbox only what opens nothing important.

A value that is an ordinary word, such as `test`, is found wherever that word is. Choose another value then.
