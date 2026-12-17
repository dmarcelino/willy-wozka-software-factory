# Design

## Context

See `proposal.md` for the motivation and the scope. What exists today:

| Part | State |
|---|---|
| `src/git.ts` | The one way to start git and `git-lfs`, with fixed settings. No credential |
| `src/worktree/clone.ts` | A bare clone without a remote address. The address goes along with each call. Fetches only |
| `src/worktree/worktrees.ts` | `changesIn` lists what changed, without submodules and without files that only look changed. Merges with `commit-tree`, with the author the caller names |
| `src/sandbox/ticket-sandbox.ts` | The only file that calls the functions for worktrees. `settle` stops the sandbox and checks the `.git` file, `assertWorktree` checks `.archon/` |
| `src/sandbox/agent-step.ts` | Finds the ticket by the folder it is started in. The pattern for a command that Archon calls |
| `src/state/comments.ts` | `announceComment`, `confirmComment` and `withdrawComment`. Nothing calls them |
| `src/keychain.ts` | Reads secrets of the service `wozka` |
| The secrets of a ticket | Their names are in the record of its sandbox. Those without a `site` are passed in (level 4) |

Facts that shape the approach. "Run" was tried on 17 December 2026 on one Mac, in repos made for it, with servers on the same machine in the place of GitHub. "Docs" was read on docs.github.com that day. "Source" was read in Archon at the pinned commit (`3ff489a9`).

**Git**

| Fact | Basis |
|---|---|
| **`git add --all` runs a filter that an agent planted** in a git repo in the folder of a submodule. So do `git add -- <that folder>`, `status` and `diff-files` without `--ignore-submodules=all`. Adding other files by name does not | Run, git 2.54.0 |
| `status -uall --ignore-submodules=all` runs nothing, and shows a git repo in a new folder as that folder with a `/` at the end | Run |
| A folder replaced by a link: `status` shows the files as deleted and the link as new. `git add` refuses the old names ("beyond a symbolic link"), `update-index --force-remove` takes them | Run |
| With deletions first and then the other files by name, the commit was right for: a file that became a folder and the reverse, names such as `--weird` and `:(top)odd*`, an accent, a changed mode | Run |
| A tracked file in an ignored folder makes `git add` end with code 1, although it was added. `--force` is needed | Run for the first part |
| A push that is not a fast-forward answers `! <refs> [rejected] (fetch first)` with `--porcelain` | Run |
| `http.<address>.extraHeader` goes to that address and the paths below it. Not to another repo of the same server, nor to a name that only starts the same, nor to another server after a redirect | Run |
| Set through the environment, the header is in no program's arguments. Programs of the same user can see it in the environment of git while it runs | Run |

**Git LFS**

| Fact | Basis |
|---|---|
| **With only `lfs.url` set, as today, a `.lfsconfig` with `lfs.pushurl` sends the uploads to its own address**, although the call names ours. With `lfs.pushurl` set too, they go to ours | Run, git-lfs 3.8.1 |
| A `.lfsconfig` with `allowincompletepush = true` lets a push succeed with a file missing. Setting it to `false` ourselves stops that | Run |
| git-lfs uses the same `extraHeader`. The server that gets the content did not get it | Run |

**GitHub**

| Fact | Basis |
|---|---|
| Fine-grained tokens start with `github_pat_`, classic ones with `ghp_` | Docs |
| No page read describes how a fine-grained token can ask for its own rights, repos or expiry. It always reads all public repos | Docs |
| `GET /repos/{owner}/{repo}/actions/permissions` needs the right to read administration settings. No call that only reads needs the right for workflows | Docs, the first from the order of a table |
| A pull request needs `pull requests: write`. A comment on an issue needs `issues: write` | Docs |
| Closing words work in descriptions and commit messages, also in upper case and with a colon, and only for the default branch | Docs |
| `[skip ci]`, `[ci skip]`, `[no ci]`, `[skip actions]`, `[actions skip]` and a last line `skip-checks: true` in a commit message skip CI | Docs |
| At most 80 writes a minute and 500 an hour. `retry-after` says how long to wait | Docs |
| Not documented on the pages read: the longest text, the answer for a pull request that exists already, and how a push with a workflow file is refused | Docs |

**Archon and Bun**

| Fact | Basis |
|---|---|
| A shell step gets the environment that the factory starts Archon with | Source |
| Archon puts the output of another step into a shell step as a quoted word, or as a file when it is long | Source |
| `Bun.markdown.render` gives each part of a text to a function of ours: images with their address, also those written by reference, HTML, code with its language, and text with entities and escapes resolved | Run, Bun 1.4.5 |

## Goals / Non-Goals

**Goals:**

- A later piece cannot forget a check: the only functions that write to GitHub take a text that was cleaned and a ticket, not an address.
- What is committed is decided from names that git lists, so no tool walks through the worktree by itself.
- Each rule about GitHub's behaviour has a test that can be run against GitHub.

**Non-Goals:**

- Stopping an agent that hides a secret in another form. The branch itself is a way out, and a human reads it.
- A general client for GitHub. Only the calls below exist.
- Protection from a program that already runs as the developer. It can read the keychain too.

## Decisions

### 1. Where the parts are

| File | Holds |
|---|---|
| `src/github/token.ts` | Reading and checking the token |
| `src/github/api.ts` | The calls to the API. The only file that names `api.github.com` |
| `src/outgoing/text.ts` | `cleanText`, `cleanTitle` and `cleanMessage`. They return a type that only this file can make |
| `src/outgoing/secrets.ts` | The search for secrets in texts and commits |
| `src/outgoing/agent-file.ts` | Reads a file from `.wozka/out/` |
| `src/worktree/commit.ts`, `src/worktree/push.ts` | Commit and push, on a clone |
| `src/host-steps/host-steps.ts` | The four steps, each for a ticket: `commitWork`, `pushWork`, `openPullRequest`, `postComment` |
| `src/cli/host-step.ts` | The internal command |

`ticket-sandbox.ts` gets `withWork(options, ticket, work)`: it takes the ticket as an agent step does, calls `settle` and `assertWorktree`, and then `work`. It does not look at `active`, because the run of which the step is a part holds that. It starts no sandbox. All four steps go through it, also the two that only post: they read a file of the worktree.

- **Alternative: let the factory commit and push after Archon has ended,** and not from a workflow. The default workflows have steps after the commit (requirements, section 6), so a run would have to be cut into pieces.

### 2. The commit

1. `changesIn` lists the changes, with `-uall` added. It already leaves out submodules and files that only look changed. From now on it also leaves out `.wozka/out/`, for updates too.
2. Refusals, before anything is written: a name that ends with `/` (a git repo in a folder), a name under `.github/workflows/` compared without case, and any difference in the submodules. That last one is read from the names in the index and the folder: a submodule may be missing or an empty folder, and nothing else.
3. The index of the worktree is copied. In the copy, deletions go first with `update-index --force-remove`, and then the other files with `add --force --pathspec-from-file`, with literal names. The list of names is a file in the factory's `tmp/`.
4. `write-tree`, and `commit-tree` with the author and the message. When the tree is the one of the branch, the copy becomes the index and the answer is "nothing".
5. The new commit is searched for secrets (decision 6). When one is found, it belongs to no branch, and git removes it in time.
6. The copy becomes the index, and then `update-ref` moves the branch from the old commit to the new one. Killed in between, the next commit finds the same changes staged and makes the same commit.

All of it happens while the clone is locked, as for an update.

- **Alternative: `git add --all`.** Shorter, and runs what an agent planted (see the first fact).
- **Alternative: `git commit`.** It has more settings, hooks and an editor to switch off.
- **Alternative: leave the workflow files out of the commit and go on.** The worktree would then never be clean, and no update would work.

### 3. The push

`git-lfs push <address> <commit>` comes first when the commit uses LFS, and then `git push --porcelain <address> <commit>:refs/heads/<branch>`. Nothing is forced, and no other ref is named. Those under `refs/wozka/` stay here (from piece 8).

- Before that, `ls-remote` gives the default branch and the branch of the ticket. The base and the default branch are refused.
- The branch, the base and the repo come from the record of the worktree.
- `[rejected]` becomes the answer `moved`. `[remote rejected]` is an error with GitHub's reason.
- After a push, the ref in which the clone keeps the branch on GitHub is moved too.
- Searched for secrets is everything that no fetched or pushed commit has: `rev-list --objects <commit> --not --glob=refs/remotes/origin/*`. This repeats the search of the commit, because a secret can be added or changed later.

`lfsSettings` in `src/git.ts` gets `lfs.pushurl`, `lfs.allowincompletepush=false` and `lfs.locksverify=false`, on every call.

- **Alternative: `--force-with-lease`.** It also allows a push that is no fast-forward. A plain push needs no expectation and refuses on its own.

### 4. The token

It is in the keychain under its own service, so that the name of a secret for sandboxes can never lead to it:

```bash
security add-generic-password -s wozka-github -a github.com/acme/webshop -w
```

`macKeychain` is split: the part that reads and interprets the answer takes the service, and "not there" becomes an answer of its own.

- **For git:** `http.https://github.com/acme/webshop.git.extraHeader` with `Authorization: Basic`, through the environment of the one call. `gitEnvironment` without options stays as it is, and Archon gets that one.
- **For the API:** `Authorization: Bearer`, with redirects refused.
- Both only where `CallOptions.network` is set today, so a local call never has it.
- An error text has the token replaced before it is thrown.

The check before a write, once per process and repo: the start of the token, then `GET /repos/{owner}/{repo}`, then the call for administration settings, which has to be refused. `checkToken` is exported, so that pieces 10 and 12 can call it before an agent starts.

- **Alternative: a credential helper or `GIT_ASKPASS`.** Both are programs that git starts, which section 10 of the requirements excludes, and the token would still be in an environment or a file.
- **Alternative: `gh`.** It brings its own sign-in with far more rights, and is another program to find and pin.
- **Alternative: find out about the right for workflows by trying to write.** A check must not change the repo.

### 5. Text is built anew

`cleanText` reads the text with `Bun.markdown.render` and writes it again from its parts. Nothing of the original is copied through:

| Part | Becomes |
|---|---|
| Text | The same, with every character that has a meaning in Markdown or HTML escaped. That includes inline HTML, which the parser gives as text |
| Code | A block with a fence longer than any in it, with its language when that is a plain word |
| `mermaid`, `geojson`, `topojson`, `stl`, `math` | Plain code, unless it is Mermaid without `://`, `//`, `@{`, `img`, `&`, `#` followed by a letter or digit and `;`, or a `<` that does not begin `<br>` |
| An image | An image, when its address is `https://github.com/<repo>/` (`raw`, or `blob` with `raw=true`) or `https://raw.githubusercontent.com/<repo>/` after `new URL` has resolved it. Otherwise a link |
| A link | `[text](<address>)` with `https`, `http` or `mailto`. Any other address becomes text |
| Lists, tables, quotes, headings | The same |

Then one function goes over every text and code part, before it is escaped. It puts a zero-width space (U+200B)

- after each `@` before a letter or digit,
- after a `/` at the start of a line before a letter,
- after the `#` of an issue, or in its address, when a closing word comes before it,
- after the `[` of the five commands that skip CI, and into `skip-checks:`.

Control characters other than line breaks and tabs are dropped, and those that change direction or cannot be seen are shown by their code, with `visible` from `src/guard/visible.ts`, which moves to a place of its own.

For a commit message there is no Markdown: `cleanMessage` takes the text line by line through the same function, and leaves out lines with `Co-authored-by:`, `Signed-off-by:` and their like.

The factory's own parts are added after that and are never cleaned: for a pull request the mark and `Closes #12`, `Closes acme/webshop#12` or the key of a Jira ticket. The limits are 200 characters for a title and 60,000 for a text, counted after the cleaning. The text is cut between two blocks, so a fence is always closed. A single block that is too long is shortened before it is written.

- **Alternative: search and replace in the original.** It has to find out where code begins and ends in the same way GitHub does. Each difference is a way past it. When everything is written anew in a simple form, a difference costs looks and not safety.
- **Alternative: a Markdown library.** Several dozen packages for something Bun has.
- **Alternative: mentions in backticks.** GitHub then notifies nobody, but a bot that reads the raw text still finds its command.
- **Alternative: leave code alone.** CI jobs that start on a comment often look for a word anywhere in it.

### 6. The search for secrets

The names come from the record of the ticket's sandbox, the values from the keychain at that moment. Both the text of the agent and the cleaned one are searched, because the cleaning can break a value or join one.

For commits, each new object is read with `cat-file --batch` through `flow`, as bytes and in parts that overlap by the length of the longest value. For a pointer of LFS the file in the clone's store is read too. Names of files and messages are in the objects for folders and commits.

A short value is searched for as well. A secret with the value `test` then refuses almost every commit. The message says which secret it is, so that the developer can choose another value.

- **Alternative: `git grep -f`.** The values would be in a file.
- **Alternative: skip short values.** A gap that nobody sees.

### 7. The command

```yaml
- id: commit
  depends_on: [build]
  bash: '"$WOZKA_BIN/wozka" host-step commit --text .wozka/out/commit.md'
```

| Call | Text file | Prints as JSON |
|---|---|---|
| `host-step commit --text <file>` | First line the subject, then the rest | `result`: `committed` or `nothing`, and `commit` |
| `host-step push` | None | `result`: `pushed`, `current` or `moved` |
| `host-step pull-request --text <file> [--draft]` | First line the title, then the description | `number`, `url`, `created` |
| `host-step comment --text <file> [--pull-request]` | The comment | `id` |

`moved` ends with exit code 1, like every refusal. The ticket is found from the working folder with `findPlace`, as in `agent-step`. That also finds the folder of a triage, which has no branch, so the command refuses a place without `work`.

`Archon.environment` gets `WOZKA_BIN`, and, when the caller names an author, `WOZKA_AUTHOR_NAME` and `WOZKA_AUTHOR_EMAIL`. Without those two, `commit` is refused. Who the author is stays open (requirements, section 13, item 4), so there is no default.

A text file is opened one folder at a time, each with `O_NOFOLLOW`, and the file also with `O_NONBLOCK`. It has to be a plain file with one name, of at most 1 MB and in UTF-8. It is deleted after the step has succeeded. The name has to be directly in `.wozka/out/`.

- **Alternative: the output of the agent as a quoted word or on standard input.** Archon does quote it, but then the safety of the host rests on every workflow using it in the right place.
- **Alternative: a folder outside the worktree.** The sandbox shares only the worktree.

### 8. Comments and pull requests

`postComment` cleans the text, records its fingerprint, posts it, and records the id as `comment-<id>`, because GitHub numbers the comments of reviews separately. The fingerprint is the SHA-256 of the text with `\n` as line break and without white space at the end. That function is in `src/github/`, for piece 11. A status from 400 to 499 withdraws the record, except 408. Anything else leaves it.

A comment goes to the issue of the ticket, or with `--pull-request` to the open pull request of its branch. No number can be given. For a ticket in Jira only the second is possible.

`openPullRequest` first asks for an open one with `head=<owner>:<branch>` and the base. No new table is needed: GitHub knows the pull request of a branch.

### 9. Tests

- **`test/stand-in-github.ts`** is a server for the calls above and for git over HTTP, with `git http-backend`. It answers any other call with an error that names it, and checks the token. `test/github-contract.ts` has the tests that both it and the real GitHub have to pass.
- **The real GitHub:** `WOZKA_TEST_GITHUB=github.com/<owner>/<repo>` and a token for that repo in the keychain. `github/` is a folder of its own, so that none of the three suites starts it. The maintainer makes the repo and the token.
- **Escape tests**, each with a control that shows the danger without the protection:

| Danger | Where |
|---|---|
| A filter in a repo in a submodule's folder, at a commit | `test/`, and the check `host git` of the smoke test |
| `lfs.pushurl` in `.lfsconfig` | `test/`, and the check `Git LFS` of the smoke test |
| A link in the place of a text file, or of a folder before it | `test/` |
| A folder replaced by a link, at a commit | `test/` |
| A command in a commit message and in a comment, through the real Archon | `e2e/` |
| The token in Archon's environment, in arguments, after a redirect | `test/` and `e2e/` |
| An image, a mention, a closing word | `test/` for the text, `github/` for what GitHub makes of it |

## Risks / Trade-offs

- **[GitHub reads Markdown in another way than Bun]** → Only a simple form is written, with everything else escaped. The tests with the real GitHub hold a list of difficult texts, and ask GitHub for the page it makes.
- **[A new kind of block that GitHub draws]** → Not on the list, so it would be drawn unchecked. `docs/github.md` names the list and where GitHub documents such blocks.
- **[The invisible character in copied code]** → Documented. Files in the branch are never changed.
- **[A bot that looks for a plain word, such as `deploy`]** → Not covered, and documented.
- **[A comment is posted twice]** → When the factory is killed after posting, the step can be repeated and posts again. Both are known as its own. Piece 11 can look for the first one.
- **[The token reaches more than its repo, or may change workflows]** → Cannot be seen. The command that adds the token is shown with the rights to choose. The factory itself commits no workflow file.
- **[A merge of the base branch brings a changed workflow file]** → GitHub documents that a file that is the same on another branch may be pushed, but only for classic tokens. Tried in group 1 of the tasks. If it is refused, such a ticket cannot be pushed, which has to go to the maintainer.
- **[A token without an end]** → The factory does not see it. Documented.
- **[A secret that was taken off the ticket is not searched for any more]** → The record holds only the current names. Documented.
- **[The developer's name on everything]** → Decided (requirements, section 5). The mark in the pull request says who made it.

## Migration Plan

Nothing in the state store changes. Going back to the previous version works. The token stays in the keychain, and `docs/github.md` says how to remove it.

### For later pieces

| Piece | What to know |
|---|---|
| 10, 12 | Call `checkToken` before a run. Otherwise a missing token is only noticed at the first push |
| 11 | The fingerprint of a comment is made by the function in `src/github/`. Ids have the form `comment-<id>` |
| 12 | Give Archon the author. Who that is has to be decided first |
| 14 to 17 | Agents write texts to `.wozka/out/`. A step that writes to GitHub never runs beside an agent step |
| 15 to 17 | Decide what happens with `moved`, and with a ticket that needs a change to a workflow file |
| 16 | Replies to reviews and closing go into `src/github/api.ts`, with text from `cleanText` |
| 22 | Submodules are refused in a commit |

## Decisions during implementation

Made while the tasks were carried out, on 17 December 2026. "Tried" means on one Mac, with git 2.54.0, git-lfs 3.8.1 and the stand-in for GitHub. Nothing was tried with the real GitHub yet: tasks 1.2, 1.3 and 8.2 wait for the maintainer.

**Deviations from the decisions above**

| Decision | What was done instead | Why |
|---|---|---|
| 3, `git-lfs push <address> <commit>` | `git-lfs push --object-id <address> <id>...`, for the pointers found in the new commits. Before that, the factory looks whether the clone has each file, and names the ones it does not | Tried: with a commit, git-lfs also wants every older version of a file. The clone holds only the latest, so an ordinary push would fail. With a missing file, `--object-id` names only the object and not the file |
| 2, the list of names is a file in `tmp/` | Git reads the names from its input (`--pathspec-from-file=-`) | No file to write and remove. 6,000 long names were tried |
| 2, the message as an argument of `commit-tree` was not excluded | The message goes through a file in `tmp/` | The spec says that no part of an agent's text becomes an argument |
| 7, a text file of at most 1 MB | 10 MB, and at most the first 1,000,000 characters are read | The spec has a text of several megabytes that is posted shortened |
| 4, the check "once per process and repo" | Once in each step that writes, without a record of it | Each step is a process of its own, so a record would never be used |
| 1, `cleanText`, `cleanTitle`, `cleanMessage` | One class `Outgoing` with `comment`, `pullRequest`, `title` and `message`. Its private part makes the compiler refuse an object that only looks like one | The type has to be one that no other file can make. A test found that a plain object was accepted at first |
| 7, the environment has `WOZKA_BIN` and the author | Also `WOZKA_GIT_LFS`. All four are always set, and empty when there is no value | Archon has the `PATH` of the system, so a step would not find `git-lfs` from Homebrew. A variable that is not set could be set by Archon's settings file |

**Choices that the design left open**

- **A classic token is refused when it is read**, so also for a fetch. The spec says "before it is sent anywhere".
- **`openPullRequest` looks for an open one before it reads the text.** Killed at its very end, the step finds no text any more, and still returns the same pull request.
- **A search without the invisible characters.** Texts are also searched for secrets with those left out. A value with one in the middle looks whole to a reader.
- **`Duplicate of #34`** counts as a closing word, because GitHub's documentation gives it an effect too. In the address of an issue, the first digit is encoded, because an invisible character would break the link.
- **A Mermaid diagram is also shown as code** with `url`, `@import`, `%%{`, `data:`, a backslash or a first line `---`. These are the ways to settings and addresses that decision 5 does not name.
- **`.github` itself** is refused when it is no folder any more: a link there can lead to other workflows.
- **`withWork` refuses a ticket that has ended**, also when it is not called by the command.

**Found out**

- `git add --all` looks into the repo in the folder of a submodule only when that repo is at the recorded commit. The escape test and the smoke test use one that is.
- The factory pushes from its clone, where git-lfs does not see the `.lfsconfig` of a worktree. `lfs.pushurl` is a second protection there. The smoke test also uploads once with that file in sight, which is the case that fails without the setting.
- `security add-generic-password` takes whatever follows `-w` for the password. Every command that the factory shows has `-w` at the end.
- The program finds its factory by the folder it is installed in. The end-to-end tests therefore install a copy of the release, and no longer a link to it.

**Not covered, and documented in `docs/github.md`**

- Commands for bots that begin with `.` or `!`, and plain words.
- What GitHub makes of the texts. The doc says that this was not tried.

**Found in a code review after the implementation, and fixed**

Each has a test that fails without the fix.

- **Names as they are on disk.** Git on a Mac took a file whose name has an accent in the other form for a new one, so each commit held a second copy. It also does not see when only upper and lower case of a name changed. The factory compares the tracked names with those on disk.
- **A submodule whose folder is gone** was not refused, although the spec says so. A change to `.gitmodules` is now refused too, but only in a repo with submodules: it is the other half of a changed submodule.
- **A file that only looks like an LFS pointer** stopped every push of the ticket. A missing file now counts only when the rules of its commit keep it in LFS. The rules are read from an index, because git before 2.41 cannot take them from a commit, and does not say so.
- **Addresses in a sentence** that the parser does not know, such as those with a port or an `@`, were escaped. They are now written as links.
- **Many spaces** took up to 45 seconds. The patterns are replaced by code that reads the text once.
- **The second limit of GitHub** can come as a 403 with only a message. That is now recognised by its words, also in the check of the token.
- **A comment that was never sent**, because the keychain refused, stayed recorded as the factory's.
- **A commit step that is repeated after it was done** failed, because its text was gone. It now says `nothing` when nothing is left to commit.
- **A token that GitHub does not take any more** was not named in the errors of git.

Decided by the maintainer on 17 December 2026, and added to the spec:

- **A pointer that an agent wrote by hand**, to a file that the repo keeps in LFS and that does not exist, is refused at the commit. Before, it could be committed, and then stopped every push of that ticket.
- **A change to `.gitmodules`** stays refused in a repo with submodules. Otherwise an agent could point a submodule to another repo, and only the reviewer would be there to see it.

### Where each row of the proposal is tested

| Source | Tests | Not shown by a test |
|---|---|---|
| Requirements, section 9 | `test/commit-push.test.ts`, "a push". `test/github-token.test.ts`, "one token per repo" | The rights that the token really needs: waits for the real GitHub |
| Requirements, section 5 | `test/host-steps.test.ts`, "a pull request" and "a comment" | |
| Requirements, section 3 | `test/host-steps.test.ts`, "has the title and the text of the agent…" | That GitHub then closes the issue |
| Section 10, "Ways out of the sandbox are closed" | `test/outgoing-text.test.ts`, "nothing is loaded from elsewhere", "HTML", "diagrams" and "made-up texts". `test/commit-push.test.ts`, "secrets in a commit". `test/host-steps.test.ts`, the tests with `TEST_DB` | That GitHub's page loads nothing |
| Section 10, "Host defaults" | The check `host git` of the smoke test, with a planted hook. `e2e/host-step.test.ts`, "the text of an agent starts nothing…" | |
| Section 10, "Host commands never trust the worktree", and red team finding 2 | `test/commit-push.test.ts`, "a folder that became a link…" and "what is never committed". `test/host-steps.test.ts`, "the text of an agent" | |
| Red team finding 6 | As for "Ways out of the sandbox are closed" | As there |
| Red team finding 8 | `test/github-api.test.ts`, the tests of `checkToken`. `test/github-token.test.ts`, "git with a token". `e2e/host-step.test.ts`, "its own steps see the program and the author, and no token" | What GitHub answers to a token with too many rights |
| Red team finding 9 | `test/outgoing-text.test.ts`, "other programs" and "the title and the message of a commit" | That GitHub notifies nobody and closes nothing |
| Red team finding 1 | `test/commit-push.test.ts`, "a workflow of CI" and the two after it | |
| Build plan, piece 9 | All of the above. The stand-in: `test/github-contract.ts` through `test/github-api.test.ts` | That the stand-in answers as GitHub does |
