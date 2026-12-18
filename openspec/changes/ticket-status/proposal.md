# Proposal

## Why

Section 3 of `requirements.md` says that a ticket's status follows the work: "In Progress" when the factory starts executing the spec, "Review" when it opens the PR, configurable per project, never backwards and not to "Done" by default. Nothing moves a ticket's status yet. The link that closes an issue on merge exists since piece 9 (`Closes #12` in every pull request), but the Status field of a GitHub Project is never set, so a team that plans with a Project board sees a factory ticket stand still until it closes.

This is piece 13 of `docs/factory/build-plan.md`, layer 2: "the mapping of events to statuses, starting with GitHub". It is the last piece of layer 2, and the workflows of pieces 14 to 17 call it. Jira's statuses come with piece 20.

## What Changes

- **Two moments of the factory, each mapped to a status.** `started` (the factory starts executing the spec) and `review` (it opened the code pull request). There is no moment for "Done": the factory never moves a ticket there.
- **A new host step, `status`.** `wozka host-step status --to started` or `--to review`, for the ticket whose worktree it is started in. Workflows call it at those two moments, as they call `pull-request` and `comment` today. It takes no text of an agent: the target is one of two fixed words, and the status names come from the machine configuration.
- **The Status field of each GitHub Project the issue is on.** For a ticket that is a GitHub issue, the step reads the issue's items in Projects through GitHub's GraphQL API, and on each one sets the single-select field `Status` to the first of the configured names that the field has. An issue on no Project, a Project without such a field, or a field without any of the names: nothing changes there, and the step's result says so per Project.
- **Never backwards.** The step moves an item only when its Status is empty or comes before the target in the order of the field's options, as the Project shows them. A ticket a person moved further, for example to "Done", stays where it is. Repeating the step changes nothing.
- **Per project in `config.yaml`:** an optional `status` with `started` and `review`, each a name or a list of names. Defaults: `started` is "In Progress"; `review` is "In Review", "Review" or "Code Review", the first that the field has. An empty list switches that moment off for the project.
- **The token's rights.** Setting a Project's field needs the token's organization permission "Projects: Read and write", which is opt-in: without it, the issue's Projects are not visible to the token and the step moves nothing and says why where GitHub tells it. `docs/github.md` says that this right covers every Project of the organization, not only the repo's. Projects of a personal account are **(unverified)**: GitHub's documentation points to classic tokens for them, which the factory refuses.
- **The link to close the issue on merge** stays as built in piece 9. The docs say that GitHub closes the issue only when the pull request is merged into the default branch, so a base branch override in `config.yaml` leaves the issue open.

Chosen in this proposal. The maintainer confirmed every row on 18 December 2026, one by one for the first three (the step, the order, labels left out) and together for the rest. On labels they raised that a label added by the factory reads as the developer's, so a label could approve or trigger; that is a further reason to leave labels out, and if they come back they need guards against the trigger and approval labels, with escape tests:

| Question | Choice | Why |
|---|---|---|
| Who asks for a move | A host step that workflows call at the two moments. The engine does not move statuses by itself | Only a workflow knows when it "starts executing the spec": for a story that is after the spec approval, for a bugfix at its first step. Host steps are where everything that touches GitHub lives (configuration, section 6) |
| The names of the two moments | `started` and `review`, in the step and in `config.yaml` | The words of section 3. The sketch in configuration section 3 has `pr_opened`, marked as an illustration |
| Which field | The single-select field named `Status` on every Project the issue is on | GitHub's default field. Section 3 says "the Status field". A field of another name can come later as a setting |
| Order for "never backwards" | The order of the field's options in the Project. A current value that the configuration does not name counts by its place there too | The only order a Project has. Teams order the columns of a board from start to end |
| Several Projects | Each Project on its own, by the same rules | An issue can be on a team board and a release board |
| When a call to GitHub fails | The step fails with GitHub's message. A Project where nothing matches is not a failure | Workflows decide whether a failed status stops them; pieces 14 to 17 should not stop for it |
| No status found (section 3 asks Jira for a comment) | On GitHub, no comment: the step's result and `wozka watch`'s output name the Project and the names looked for | A comment for a board's set-up would count for the circuit breaker and be noise on every ticket of a repo without those columns |
| Labels as statuses (configuration, section 9: "labels are an option") | Not in this change | Not in the requirements. Labels would need no new right, but the factory posts with the developer's account, so a label it adds would count as the developer's trigger or approval. They come back as a question only if task 2.1 shows Projects unusable |
| The token's new right | Optional. The docs ask for "Projects: Read and write" as an organization permission, and say its reach | Without it, everything else works. Requirements section 9 lists the rights a token carries as **(proposed)**, and section 13, item 11 keeps confirming them open |
| Pull requests as tickets, and Jira | Not moved by this change: the result says `not-an-issue` | Pieces 18 and 20 |

Not decided here, and not built:

| What | Where it is open |
|---|---|
| Which rights the token carries, and whether the organization must approve it | Requirements, section 13, item 11 |
| Whether fine-grained tokens reach Projects of a personal account, and what GitHub answers when the token lacks the Projects right | **(unverified)**; task 2.1 finds out with the real GitHub |

Out of scope:

| What | Piece |
|---|---|
| Calling the step from the workflows | 14 to 17 |
| An existing pull request handed to the factory as its ticket | 18 |
| Jira transitions, and the comment when no transition fits | 20 |
| A command or MCP call to set a status by hand | 21 |
| Moving a ticket to "Done", or back | Not planned (section 3) |

### Requirements and findings covered

| Source | What this change implements | Tests | Not covered |
|---|---|---|---|
| Build plan, piece 13 | The mapping of the factory's two moments to statuses, for GitHub | All of the below | Jira (20) |
| Requirements, section 3, "Ticket status follows the work" | `started` and `review`, configurable per project; the Status field when the issue is on a Project; never backwards; no "Done" | `test/ticket-status.test.ts` against the stand-in for GitHub | Calling it from workflows (14 to 17) |
| Section 3, "always link the PR so that the issue closes on merge" | Already built (piece 9). Docs name the limit of the default branch | `test/host-steps.test.ts`, existing | A base other than the default branch |
| Configuration, section 3: the ticket-status mapping per project | `projects[].status` | `test/machine-config.test.ts` | |
| Configuration, section 9 | The Status field of a Project | As above | Labels |
| Section 9: credentials limited to the repos the factory serves | The docs say what the Projects right reaches; the step uses only the repo's own token | `test/github-docs.test.ts` | GitHub cannot limit the Projects right to one Project |
| Section 10, "Workers know and hold no more than they need" and "host steps treat agent output as data only" | The step runs on the host, takes no agent text, and changes only items of the ticket's own issue | Escapes in `test/ticket-status.test.ts`: an item of another issue in the same Project; a `--to` other than the two words; a `.wozka/` file in the worktree naming statuses. Each with its control | |
| Section 10, "What the developer sets on their machine is never overridden by a repo" | The mapping is read from `config.yaml` only | Escape above | |

## Capabilities

### New Capabilities

- `ticket-status`: moving a ticket's status at the factory's two moments: the host step, which Projects and fields it touches, the order that keeps it from moving backwards, and what it reports when nothing fits.

### Modified Capabilities

- `machine-configuration`: the per-project key `status`, its defaults and its checks.
- `github-token`: the optional Projects right, what it reaches, and what the factory can and cannot see of it.

## Impact

- **Code.** New: `src/host-steps/status.ts` (the step and its order rule). Changed: `src/github/api.ts` (GraphQL calls: the issue's Project items with their Status field and options, and the update of one item's field), `src/cli/host-step.ts` (the step `status` and its option `--to`), `src/config/machine.ts` (the key), `test/stand-in-github.ts` (Projects, their items and fields, answered by operation name).
- **State store.** No change: a move is read from GitHub each time, so nothing is recorded.
- **Machine configuration.** One optional key per project. Files without it mean the defaults.
- **GitHub.** Two new calls, both `POST /graphql`: one query, one mutation (`updateProjectV2ItemFieldValue`). An optional organization permission on the token.
- **Archon.** None.
- **Dependencies.** None.
- **Docs.** `docs/github.md` (the step, the calls, the right and its reach, the default-branch limit of `Closes`), `docs/configuration.md` (the key), `docs/sandboxes.md` (the step in the list workflows can call). The decisions also go into the design docs, which are kept outside the public repo.
