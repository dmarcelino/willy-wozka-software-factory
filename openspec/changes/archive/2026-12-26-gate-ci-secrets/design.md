# Design

## Context

- `assertAllowed` in `src/worktree/commit.ts` refuses a commit with a change in `.github/workflows/`. Nothing else of the decision of 15 December 2026 exists.
- `wozka watch` checks each repo at its start (`start` in `src/poller/watch.ts`): the token, the people, the app. For an app that cannot post, the repo is read and no run starts.
- The dispatcher (`src/dispatch/dispatch.ts`) decides per ticket and pass whether a run starts. Every run that pushes is started there.
- The token has "Contents: Read and write", which is enough to read workflow files. It cannot change them.
- `Bun.YAML.parse` keeps the key `on` as text. Tried on 25 December 2026.

**Looked at on 25 December 2026**, read only, on public repos: the list of `.github/workflows` gives each file's name, type, size and content hash, and has an `etag`. The list of environments gives `protection_rules` with a type for each rule. Not tried: a private repo, a fine-grained token, and the gate below.

## Goals / Non-Goals

**Goals:**
- A repo is refused unless the factory can show for each job with secrets that it does not run for a factory branch without a person. Doubt counts against the repo.
- Few wrong refusals. A deployment that runs on `main` only is the most common job with secrets and has to pass without a gate.
- The judging is a function on texts, without calls, so that it can be tested in full.

**Non-Goals:**
- A complete evaluator for GitHub's expressions, or a check for unsafe workflows in general.
- Protection from a person who changes the workflows on the base branch.

## Decisions

### 1. The gate that the docs show

```yaml
on:
  pull_request:
    types: [opened, synchronize, reopened, labeled]
jobs:
  e2e:
    if: ${{ !startsWith(github.head_ref || github.ref_name, 'wozka/') || (github.event.action == 'labeled' && github.event.label.name == 'ci-ok') }}
```

A push to a factory branch and its pull request skip the job. Adding `ci-ok` starts it for the commit that is there then. After the next push the action is `synchronize`, so the job is skipped until somebody takes the label off and adds it again. Other branches run as before.

Whoever may add labels opens the gate. On GitHub that is a person with triage rights or more. The factory's token could do it too, so the gate holds against the agent and not against a host that was taken over. That is the remaining risk that red team finding 1 names.

### 2. Three answers for a condition

The judge evaluates a job's `if` for each event that can start the job for a factory branch. The answer is yes, no or unknown. The job is gated when the answer is no for all of them.

| Event | Context it is tried with |
|---|---|
| `push`, `create` | `ref` `refs/heads/wozka/…`, `ref_name` `wozka/…`, no `head_ref`, no `event.action` |
| `pull_request`, `pull_request_target` | Each activity type of the trigger, or the three defaults. `head_ref` `wozka/…`, `base_ref` the base branch, `ref` the merge ref or for `_target` the base branch, and for `labeled` the name of a label that no condition can name |
| `pull_request_review`, `pull_request_review_comment` | The same with their own types, and without `head_ref`, which GitHub does not give there |

So a condition passes for `labeled` only when it asks for a certain label. The branch's name after `wozka/` is unknown to the judge: `startsWith(…, 'wozka/')` is yes, a comparison with `main` is no, and one with `wozka/12-x` is unknown.

What the judge knows: text, numbers, `true`, `false`, `null`, `!`, `&&`, `||`, `==`, `!=`, brackets, `startsWith`, `endsWith`, `contains` with two texts, and the values above of `github`. It compares texts without regard to case, as GitHub does. Everything else is unknown, also `github.actor`, `vars`, `needs` and the labels a pull request has. `unknown && no` is no, and `unknown || yes` is yes.

A condition with `always()`, `failure()` or `cancelled()` runs after a skipped job. Without one, a job that needs a gated job is gated.

Rejected:
- **Comparing the condition with the text of the docs.** A repo with another correct condition, or a deployment with `if: github.ref == 'refs/heads/main'`, would be refused.
- **A library for GitHub's expressions.** A new dependency. The part that is needed is small, and what it does not know is refused.

### 3. Which triggers can start a job for a factory branch

- `push` with `tags` or `tags-ignore` and no `branches` or `branches-ignore`: not for a branch.
- `push` with `branches`: when a pattern can match a name that begins with `wozka/`. A pattern without a special character has to begin with it. For one with a special character the part before the first one decides: it begins with `wozka/`, or `wozka/` begins with it. `*` alone matches no name with a slash. A later `!` pattern is not looked at.
- `branches-ignore`: only a pattern that covers all of `wozka/` counts, which is `wozka/**`, `**` or `*/**`.
- `pull_request` with `branches`: the pattern is compared with the base branch in the same way.
- `paths` and `paths-ignore`: not looked at. The factory's change can touch any file.
- `workflow_call`: the workflow is judged through the job that calls it, by the secrets that job hands over.
- Every other trigger: not judged, and named in the docs.

### 4. Secrets, and what is read

A job uses secrets when a text anywhere in it, or in `env` of the workflow, has an expression with `secrets.<name>` other than `GITHUB_TOKEN`, `secrets[…]` or `secrets` as a whole, when it has the key `secrets` for a called workflow, or when its permissions, or else those of the workflow, are `write-all` or have `id-token: write`.

A step's `if` does not help: GitHub gives the runner what the job names, and the code of the branch runs in the same job.

`GitHub.workflowFiles()` lists `/contents/.github/workflows` and reads each `.yml` and `.yaml` file by its content hash. A folder that is not there is an empty list. A link, a folder in the place of a file, one over 1 MB, one that is not UTF-8, and a file with a key twice (`src/config/double-keys.ts`) are "cannot be read". The base branch is the repo's default branch, as for a worktree.

For a job with `environment` that is a plain name, the factory asks `/environments/<name>` once per reading. It is a gate when a rule has the type `required_reviewers`. 403 and 404 mean that it is none. On a private repo this needs "Actions: Read", which is optional today, and the message names the right.

The root of the base branch is listed too, for the files of other CI systems.

### 5. Where the answer is kept, and when a run is refused

`src/ci/` has the judge, the reader, and a `CiGates` that `wozka watch` makes. It holds the last answer per repo in memory. Before each pass it asks again for a repo that has no answer yet, and for the others when 10 minutes have passed, with the `etag` of the list. A list that did not change means that no file changed, because it holds the hash of each. The environments are asked again with each look, since their rules are not in the files.

The dispatcher gets a function that says for a ticket why nothing may start. It asks for each repo that the ticket can push to:

- a ticket on GitHub: its repo, and the submodules that its project lists and that are not only read;
- a Jira ticket with a chosen repo: that repo and its submodules;
- a Jira ticket before that: refused only when every repo of the project is. Triage pushes nothing, and the choice is checked afterwards.

It is asked beside the other reasons to wait (`parallel`, the budget), before `decidePull`, so closes and merges go on. A repo with no answer, or one that is not in the configuration any more, is refused. `readProject` gives `ci_secrets` for each pass.

A run that is active goes on. Ending it would lose work for a state that was there when it began.

Rejected: a check in the step `push`. It would come after the agent was paid for, and the workflow would fail instead of wait. A push that happens although the base branch changed during the run is a gap of one run, which the docs name.

### 6. What is said

Once per repo and finding, on standard error:

> No run starts in github.com/acme/webshop: its CI would give secrets to code that an agent wrote, before anybody read it. In test.yml: the jobs e2e and deploy-preview. Add a gate to these jobs (docs/github.md, "Secrets in CI"), or accept the risk with: wozka config set ci_secrets accepted --project github.com/acme/webshop

A reason follows for a job whose condition is no gate: "it is still true after the next push", "it could not be judged". Names from the workflow go through `visibleName`. With the setting: "github.com/acme/webshop: you accepted that its CI gives secrets to code nobody read. In test.yml: the job e2e."

`wozka config` and `wozka requests confirm` show the same for a repo that a change adds, before the question. The answer through the MCP server says only that the check comes with the confirmation, so a session learns nothing of a repo it cannot read.

### 7. Files that are never committed

The names are compared without regard to case, from the root of each repo:

| CI system | Files |
|---|---|
| GitHub Actions | `.github/workflows/`, `.github/actions/` |
| GitLab CI | `.gitlab-ci.yml`, `.gitlab/ci/` |
| CircleCI | `.circleci/` |
| Azure Pipelines | `azure-pipelines.yml`, `azure-pipelines.yaml`, `.azure-pipelines/` |
| Jenkins | `Jenkinsfile` |
| Travis CI, AppVeyor, Cirrus CI | `.travis.yml`, `appveyor.yml`, `.appveyor.yml`, `.cirrus.yml` |
| Bitbucket Pipelines | `bitbucket-pipelines.yml` |
| Buildkite, Drone, Woodpecker | `.buildkite/`, `.drone.yml`, `.woodpecker.yml`, `.woodpecker/` |
| Semaphore, TeamCity | `.semaphore/`, `.teamcity/` |
| AWS CodeBuild, Google Cloud Build | `buildspec.yml`, `cloudbuild.yaml`, `cloudbuild.yml` |

One list in the code serves the commit and decision 4. What a merge of the base branch brings is no change of the ticket, as today. Scripts, tests and an action in another folder still pass: they are the work itself, and the gate is what protects from them.

## Risks / Trade-offs

- **Repos that work today stop** → That is the decision. The message names both ways out, and accepting takes one command.
- **Developers accept without reading** → The jobs are named at each start. The docs say what accepting means.
- **A skipped job counts as passed for a required check on GitHub** → A reviewer could take the pull request for tested. The docs say so beside the gate, with the advice to add the label before asking for a review.
- **The judge takes a job for gated that is not** → Each form in decision 2 has a test with a control. The gate of the docs is tried on the real GitHub (task 5.1). The judge says no only for what it knows.
- **The base branch changes during a run** → Up to one run per ticket can push with the new workflow. Named in the docs.
- **An older branch has older workflows** → For a push, GitHub reads the workflow from the branch itself. A ticket that began before the gate was added pushes without it until its branch merged the base branch. The workflows that push code have the step `update` before `push`. `story` and `spec-fix` push the spec branch without it, so a spec branch from before the gate stays without one. Task 3.4 tests the order, and the docs name the gap.
- **Secrets of an environment in a called workflow** are not seen when the calling job hands over none. Named in the docs.

## Migration Plan

After the update, the first start of `wozka watch` judges each repo. A developer adds the gates, or accepts, and restarts nothing. To go back, set `ci_secrets: accepted`.

## Decisions during implementation

The choices of `proposal.md` and of this design were taken as written when the unattended run started on 2026-12-25. What follows was decided or changed while it was built.

**D1. A pattern of a trigger is judged a little more exactly than decision 3 says.** Decision 3 compares only the part before the first special character. That part alone would refuse common triggers: `*` and `release-*` cannot match a name with a slash, and all branches of the factory have one. So a pattern without `/`, `**` or `[` counts as one that cannot match. The character before `?` or `+` does not count as fixed, because those two make it optional or repeat it. A list that has only `!` patterns counts as one that matches. Rejected: the simple rule, which refuses repos without a reason, and a complete matcher, which is larger and must be right in each detail. Source: the goal "few wrong refusals", and "doubt counts against the repo". Likelihood: Common. To undo: "revert D1", which brings back the simple rule and refuses more repos.

**D2. A file is refused for a double key only when the key is certainly there twice.** (Deviation.) Decision 4 says that a file with a key twice cannot be read, by the check that the machine configuration uses (`src/config/double-keys.ts`). That check also answers "cannot tell" for some forms of YAML. It did so for 3 of the first 50 public workflow files that I tried, which are ordinary files. So only a certain double key makes the file unreadable. Rejected: to refuse "cannot tell" as well, which stops ordinary repos, and to leave the check out, because then the last of two keys would count in silence. A double key in a form that this check cannot see is therefore not found. GitHub's documentation was not checked for what it does with such a file. Likelihood: Common for the forms, Rare for a double key among them. To undo: "revert D2", which refuses both.

**D3. Three values that a condition can ask for are set or left unknown.** Decision 2 lists what the judge knows for each event. For `unlabeled` it did not say what the label is: it is unknown, so a condition on it is no gate. `github.head_ref` is empty for a push and for the events of a review, as decision 2 says. The name of an environment that an expression chooses is not read, so such an environment is no gate. Rejected: to guess the name from the expression. Source: "what cannot be judged counts as no gate". Likelihood: Rare for the label, Common for environments. The workflow `sandbox.yml` of this repo has such an environment, so the factory would refuse this repo. To undo: "revert D3", which needs another rule for each.

**D4. A job that runs only after a merge needs no gate.** The event `pull_request` with the type `closed` comes for a merge and for a close without one. The factory closes pull requests itself, and never merges. So the judge takes `github.event.pull_request.merged` as false: `if: github.event.pull_request.merged` keeps a job from code that nobody accepted. A job for each close, without that condition, is still refused. Rejected: to leave the value unknown, which refuses a usual form of deployment. Source: the goal "few wrong refusals", and the rule of the project that a human merges. Likelihood: Common. To undo: "revert D4", which refuses such jobs.

**D5. An environment is asked for only when it can change the answer, and needs a named reviewer.** Decision 4 asks GitHub for each environment that a job names. The factory asks only when the first judgement found a job without a gate, so most repos cost no such call. The rule `required_reviewers` counts only when its list has at least one reviewer. Rejected: to ask always, which costs calls and changes nothing, and to accept a rule without a reviewer. Source: decision 4, and the goal "doubt counts against the repo". Likelihood: Always for the calls, Rare for the empty list. To undo: "revert D5", which asks for each environment.

**D6. When a later look gets no answer, the earlier answer no longer counts.** The specs say that a repo starts nothing until it was read. They do not say what happens when a look after 10 minutes fails. The factory then starts nothing new there and asks again in each pass, or after the time that GitHub names. Work goes on as soon as GitHub answers. Rejected: to keep the old answer, because a workflow that was added meanwhile would not be seen. Source: "When GitHub gives no answer, no run SHALL start in that repo until it was read." Likelihood: Common for a short time, because GitHub or the network can be away. To undo: "revert D6", which keeps the old answer.

**D7. A repo that nobody looked at is refused, also a submodule that tickets only read until now.** A repo can come into the configuration while `wozka watch` runs, and it is watched from the next start only. One line says so, and its tickets wait. For a submodule that tickets only read, the factory checks every 10 minutes whether that is still so, because after you add a token tickets push there. That check alone left up to 10 minutes in which a run could push there; D14 closes that. Rejected: to look at new repos at once, which is not what the watcher does for anything else, and to trust the state at the start. Source: decision 5 ("A repo with no answer, or one that is not in the configuration any more, is refused"). Likelihood: Rare. To undo: "revert D7", which lets such a push happen without a check.

**D8. The message says "would" or "may".** (Deviation.) Decision 6 has one fixed text: "its CI would give secrets". For a job whose condition could not be judged, and for a file that could not be read, that is more than the factory knows. The message then says "may". The text is as in decision 6 when at least one job certainly runs. For the same reason, the line for a repo that is free again says that the check found no such job, and not that there is none. Rejected: the fixed text, because of the rule "Never claim more than is true" of the project. Likelihood: Common. To undo: "revert D8", which always says "would".

**D9. Who builds a dispatcher has to say what the gates allow.** The dispatcher is the part that decides for each ticket whether a run starts (`src/dispatch/dispatch.ts`). It has a new option, `ciAllows`, a function that answers for a ticket. The option has no default, so code that forgets it does not pass the type check. That is why 11 places in the tests changed by one line each; they expect the same as before. Rejected: a default "allowed", because a forgotten line would then open the gate without a sign. Source: task 3.3. Likelihood: Not today; a future second place that starts runs would reach it. To undo: "revert D9", which makes the option optional.

**D10. A session can read whether the risk is accepted.** The tool `configuration` of the MCP server shows the settings to a session of an agent. Each new setting has to be classed as shown or hidden there. `ci_secrets` is shown: it is no secret, and a session can then explain why a ticket waits. A session can still only ask to change it. Rejected: to hide it, which protects nothing. Source: the convention for `submodules` and the other settings. Likelihood: Always. To undo: "revert D10", which hides the value.

**D11. The reading has other names and another place in the tests than the tasks say.** (Deviation.) Task 3.1 names one method, `workflowFiles`, and the test file `test/github-api.test.ts`. The code that talks to GitHub (`src/github/api.ts`) got four small calls in its place: the default branch, a folder, a file by its hash, and whether an environment waits for a person. `src/ci/read.ts` puts them together, and `test/ci-read.test.ts` tests the cases of the task. The facts about GitHub are in the shared tests (`test/github-contract.ts`), which `test/github-api.test.ts` runs with the stand-in; they also passed with the real GitHub on 2026-12-25. Rejected: one large method, which would put rules about workflows into the code for calls. Likelihood: Always. To undo: "revert D11", which moves code only.

A review of the code on 2026-12-26 found four problems. D12 to D15 are what was decided to fix them.

**D12. A workflow that a deployment starts is judged too.** Decision 3 leaves every trigger but pushes and pull requests to the docs. But `deployment` and `deployment_status` run on the commit that was deployed, by GitHub's documentation. A host that makes a preview of each pushed branch so starts them for code that nobody read. The judge now tries such a job twice: for a deployment that names the branch, and for one that was made of a commit, where GitHub names no branch. What the host says, such as the name of its environment or the state, is unknown. So the gate by label does not hold there, and an environment with required reviewers does. A job for successful deployments of `production` only is refused as well, because its condition cannot be judged. Rejected: to name the events in the docs only, which leaves the gap open, and to believe the name of the environment, which the host chooses. Source: "whether a push to one … can start it" and "what cannot be judged counts as no gate". Likelihood: Common in repos with previews. To undo: "revert D12", which lets such jobs pass without a word.

**D13. Two other triggers stay with the docs.** `merge_group` runs the code of a merge queue, and `registry_package` that of the commit of a package. The docs said of the first that it runs the code of the default branch, which was wrong. Both are now named in the docs with what they run, and are not judged. Rejected: to refuse them. A person puts a pull request into the queue, which is an approval. A package of a branch needs another job that publishes it first, and most repos publish only from the default branch, so many would be refused for nothing. Source: decision 3. Likelihood: Rare (a repo whose CI publishes a package for each branch, and a workflow with secrets that starts on it). To undo: "revert D13", which judges both.

**D14. What a run can push to is checked once more when it starts.** D7 looked every 10 minutes whether a submodule is still only read. A run finds that out itself when it starts, so a token that was stored meanwhile let it push to a repo whose CI nobody had looked at. The engine, which starts the runs (`src/engine/archon-engine.ts`), now asks the gates for each submodule that the run can change (`ciAllowsRepo`). When one is not allowed, nothing is started, the event stays new, and a line says to start `wozka watch` again. The option has no default, for the reason of D9, so 12 places in the tests got one more word each. Rejected: to ask in each pass, which leaves the time between the pass and the start. Source: the scenario "Escape: a submodule". Likelihood: Rare (a token stored while the watcher runs). To undo: "revert D14", which opens the 10 minutes again.

**D15. More names of files are refused, and only those that were found in a source.** Decision 7 has the usual name for each system. Some look for others by themselves: Woodpecker takes `.woodpecker.yaml` before `.woodpecker.yml`; Buildkite also looks for `buildkite.yml`, `buildkite/pipeline.yml` and both as `.yaml` and `.json`; Drone has `.drone.star` and `.drone.jsonnet`, Cirrus CI `.cirrus.star`, and Google Cloud Build `cloudbuild.json`. They were taken from the documentation or the code of each system on 2026-12-26. Rejected: the whole folder `buildkite/`, which can hold ordinary code, and names that no source shows, such as `.drone.yaml`. For CircleCI and Bitbucket the own pages could not be read; their names stayed as they were. Source: the requirement for "a file by which another CI system that the factory knows decides what it runs". Likelihood: Common, because an agent can write such a file at will. To undo: "revert D15", which goes back to the shorter list.

`wozka config` also said of a submodule that tickets only read that no run starts there, and offered to accept the risk for the whole superproject. It now says what was found and that no run waits for it. That is a mistake that was corrected, and no decision.

The gate was tried on the real GitHub on 2026-12-26, with the maintainer's permission. GitHub skipped or ran the job as the docs say in all five cases. The first run of the test failed all the same: GitHub listed the job of the last workflow run 7 seconds after it said that the run had ended, and the test took the empty list as an answer. The test now asks again, and passed. The workflow and the made-up secret were removed from the repo afterwards.
