# Design

## Context

- The suites that use real parts exist one by one: `sandbox/` (sbx, a model on request), `github/` (GitHub), `e2e/` (the real Archon, with scripts as agents). `docs/stories.md` tells of one build of a small story with a real model, started by hand.
- `sandbox/release.test.ts` installs the files of a release into a folder of its own with `WOZKA_HOME` and `WOZKA_RELEASE_URL`, and keeps the real `HOME`, where sbx has its service and sign-in.
- `github/place.ts` finds the token of the repo for tests, acts as the developer, and has helpers to clean up.
- On macOS the credentials are in the keychain and not in the factory's folder.
- `wozka status <ticket> --json` gives the runs of a ticket with their tokens. The shares of the plan are read from Claude before and after runs.
- `DEFAULT_BUDGET` is 80, 80 and 100. A run may take four hours (`TIME_LIMIT_MS`).

## Goals / Non-Goals

**Goals:**
- Figures good enough to replace a guess, and a list of what broke.
- A check that one person can start with one command before a release.

**Non-Goals:**
- Statistics. Ten tickets show the size of the numbers and no more.
- A judgement of how good the code of the agents is, beyond whether the maintainer merged it.

## Decisions

### 1. The ten tickets

| Number | Kind | What it has to show |
|---|---|---|
| 1 to 4 | Trivial: a typo, a setting, a dependency, a text in two files | The shortest way, and the spread of its cost |
| 5 to 8 | Bugfix, with a test that fails first | Agents that run tests in the sandbox |
| 9 | Bugfix, where the maintainer asks for a change in the review | The fix run, the replies, the second push |
| 10 | Story, with an approval of the spec | `story` and `story-build`, two pull requests |

One of the ten gets a text so short that triage has to ask. No label chooses the workflow, so triage chooses in all ten.

The repo for tests needs a small program with tests and with faults to repair. The maintainer owns it. The faults are put there on purpose, one commit each. Its name stays out of this repo.

### 2. What is written down

One row per run in `design.md`, under "What the trial showed": the kind of ticket, the workflow, the result, minutes, tokens, the points of the five-hour and the weekly limit it used, and what a person had to do. Raw output stays in `.scratch/`. Names, addresses, issue texts and anything of the maintainer's machine stay out.

The shares are whole points, and a small run may show as 0. So they are also read before the first and after the last run of a day on which the plan was used for nothing else, and divided by the runs.

### 3. From the figures to the defaults

- `five_hour`: 100, less the points of the largest run, less 10 for the developer, rounded down to a multiple of 5, at most 80 and at least 50.
- `weekly`: the same with the weekly points.
- `runs`: as many runs as use one seventh of the weekly share at the average of the trial, rounded down to a multiple of 10, at most 100 and at least 20.
- The time limit of a run stays at four hours unless a run of the trial took more than two. Then it is written down for the maintainer, because it is not part of this decision.

Several runs at the same time can go past the share together. The docs say so, as they do today. If the shares could not be read, the shares stay at 80 and the docs say that they were not measured.

Rejected: choosing the numbers by eye after the trial. The apply run could then not go on without the maintainer.

### 4. The automated run

`real/ticket.test.ts`, started with `bun run test:real`:

```bash
WOZKA_TEST_GITHUB=github.com/acme/factory-tests WOZKA_TEST_MODEL=1 WOZKA_SANDBOX_RELEASE="$HOME/Downloads/draft" bun run test:real
```

The three variables exist already and mean the same as in the other suites. The command fails without one of them.

1. Look at everything it needs, and name all that is missing at once: the variables, the files of the release, sbx and its sign-ins, the token, and that the developer's own configuration does not name the repo.
2. Install the release into a folder of its own, and write a configuration with the one repo, a trigger label made for this run, and a budget of 10 runs.
3. Start `wozka watch` from the installed program, wait until it says that it watches, then make the issue, label it and assign it to the holder of the token.
4. Ask `wozka status --json` every 15 seconds, for at most 60 minutes, until the ticket is in `review`. It fails at once when a run failed or triage asks a question.
5. Compare the files of the pull request with what the issue asked for: the line is there, and no other file changed.
6. Close the issue, wait until the ticket ended, and look that the pull request, the branch, the worktree and the sandbox are gone.
7. Stop the watcher and clean up what is left, always.

A label of its own keeps a factory of somebody else on the same repo from taking the ticket.

The issue asks for one new file with one line, which holds a random word. It names the file, so there is nothing to ask.

Rejected:
- **A part of the sandbox suite.** That one is run often and without a model.
- **Checking only that a pull request is open.** An empty or wrong change would pass.
- **Trying again by itself after a failure.** It would hide that something fails one time in three.

### 5. The marks

The sentence is the same in the README and on the page of each part: "**Experimental:** not tried yet with …". A list in a test holds the three parts and their pages, and compares both places. Removing a mark means removing the entry from the list, in the same commit as the dated line.

The status in the README becomes what is true on that day: the factory works on tickets in its tests, no release was published, and how many real tickets it has worked on. After the trial the number is changed.

## Risks / Trade-offs

- **A model does not do the same twice**, so the automated run can fail without a fault → The ticket is as small as it can be, the message names the last run and its log, and the instructions say what to do.
- **The trial uses up the plan** → It starts with the four trivial tickets. After them their cost is told to the maintainer, before the rest is started. The budget holds runs as for any user.
- **The trial shows a fault that stops it** → It is fixed first when the specs ask for the right behaviour, and the ticket is repeated. The table keeps the failed run.
- **The first figures come from one plan, one repo and one machine** → The docs say which kind of plan.
- **Text of the repo for tests in this public repo** → Only the table goes in, and task 2.5 looks through it.
