# Sandboxes

Each ticket gets its own sandbox next to its [worktree](worktrees.md). Agents, builds and tests of a ticket run in it, and Archon stays on your Mac. The code is in `src/sandbox/`. sbx is the only thing that can isolate them today, and only `src/sandbox/sbx-driver.ts` knows about it.

`wozka shell` is the only command that uses them yet. The rest is for the parts of the factory that come later.

## The life of a sandbox

| Call in `ticket-sandbox.ts` | Does |
|---|---|
| `openTicket` | Returns the worktree, and makes the worktree and the sandbox when they are missing. Also finishes or undoes what was interrupted, so call it before every run |
| `updateTicket` | Stops the sandbox and merges the base branch into the ticket's branch |
| `endTicket` | Removes the sandbox, and then the worktree with everything that was not pushed |
| `openTriage`, `endTriage` | The same for a triage: a light sandbox with a copy of the base branch that it can only read. No tools and no secrets |
| `sweep` | Removes what belongs to no open ticket, and stops what nobody uses. For the start of the factory, and from time to time |

Between two steps the sandbox is stopped. A step starts it, tests it, runs, and stops it again. What was installed and the conversations of Claude Code stay. The sandbox is made again when the repo asks for other tools, when a secret for a site is dropped, and when an agent changed the `.git` file.

For example, one run of a ticket:

```ts
import type { Archon } from '../src/archon.ts';
import type { Author } from '../src/git.ts';
import { openTicket, type SandboxOptions, updateTicket } from '../src/sandbox/ticket-sandbox.ts';
import type { Ref } from '../src/state/tickets.ts';

/** Runs a workflow on a ticket and brings its branch up to date. Returns whether the tests have to run again. */
export async function runOn(options: SandboxOptions, archon: Archon, ticket: Ref, title: string, workflow: string, author: Author) {
  const { folder } = await openTicket(options, ticket, { repo: 'github.com/acme/webshop', title });
  const run = await archon.run(['workflow', 'run', workflow, '--cwd', folder, '--no-worktree'], 60 * 60_000);
  if (run.code !== 0) throw new Error(`${workflow} failed: ${run.stderr}`);
  const update = await updateTicket(options, ticket, author);
  if (update.result === 'conflict') throw new Error(`Conflict with the base branch in ${update.files.join(', ')}`);
  return update.result === 'updated';
}
```

What a caller has to do:

- **No host step beside an agent step.** A host step after an agent step finds the sandbox stopped and the `.git` file checked. One that runs at the same time does not.
- **Run Archon with** `--cwd <folder> --no-worktree`, with the folder of `openTicket` or `openTriage`. In any other folder an agent step fails.
- **Do not count on an earlier conversation.** It is gone when the sandbox was made again. Keep what matters in files.
- **Commit before `updateTicket`**, as for `updateWorktree`.
- **Treat the files in the worktree as an agent's**: [worktrees.md](worktrees.md), "Look at a worktree safely".

## What a program in it can reach

| | |
|---|---|
| Files of this Mac | The worktree, and nothing else. The `.git` file of the worktree is replaced by one for a git repo inside the sandbox, so `git status` and `git diff` work there. It has the files of the branch as one commit, and not the history |
| Sites, for everything | `api.anthropic.com` |
| Sites, for reading | The registries of the stacks the repo uses, see below, and what `.wozka/sandbox.yaml` adds |
| During the installation of tools | The sites of their makers, for reading. No agent runs then |
| Not | Any other site or address, servers on your Mac and in your network, the connectors of your claude.ai account, your SSH agent and your skills. The same holds when your own sbx rules allow a site |

For reading means `GET` and `HEAD`. Publishing a package is blocked, and so is `npm audit`, because it sends the list of packages. `npm install` works, and only its audit is left out.

**Tested at every start**, before anything of the ticket runs. The step fails unless sbx's log shows that these attempts from inside were blocked, each through the proxy and past it:

- a site that is not on the list
- the address of the claude.ai connectors
- a small server that the factory opens on your Mac for this
- Claude's own address, only past the proxy

A few attempts do not prove that nothing can get out. The other rules are read back from sbx and compared.

**What stays open:**

- An address that is read can carry data out: a secret can be part of a `GET` to a registry.
- A method that sbx has no name for gets through to a registry that your own sbx rules allow for everything, as sbx's policy "Balanced" does.
- Names can be looked up under a wildcard that your sbx rules allow: [README](../README.md#what-a-sandbox-can-reach).
- An agent can use your Claude plan for anything, and the figures for its tokens come from inside the sandbox.
- An agent has root in its sandbox, and can get past the replaced `.git` file. The factory therefore checks the real one after each step and before each start. When it was changed, it is restored, the step fails and the sandbox is removed.

## Agent steps

Archon starts `bin/claude` in the factory's folder in the place of Claude Code. That runs the real one in the sandbox whose worktree it was started in, and passes on what the two say. A Claude Code that you have installed is never started.

- Agents work in the mode `auto`, also when a workflow asks for the one that skips all permission checks. An organization can forbid that one.
- Of Archon's environment, only a fixed list of variables gets in. A file outside the worktree in the arguments, such as a settings file, makes the step fail.
- Two steps of one ticket take turns.
- When a run is cancelled or Archon is killed, the sandbox is stopped.
- The tokens are recorded per ticket and model.

## Tools

The factory recognises the stack from the files on the base branch, in any folder except `node_modules` and `vendor`:

| Stack | Recognised by | Installed | Registries |
|---|---|---|---|
| Node | `package.json` | Node with npm. pnpm or Yarn when `packageManager` or a lockfile asks for it | `registry.npmjs.org`, `registry.yarnpkg.com` |
| Bun | `bun.lock`, `bun.lockb` | Bun and Node | As Node |
| Python | `pyproject.toml`, `requirements.txt`, `uv.lock` | Python and uv | `pypi.org`, `files.pythonhosted.org` |
| Java | `pom.xml`, `build.gradle`, `settings.gradle`, also with `.kts` | Java. Maven or Gradle when there is no `mvnw` or `gradlew` | `repo.maven.apache.org`, `repo1.maven.org`, `plugins.gradle.org`, `plugins-artifacts.gradle.org`, `services.gradle.org` |

A version comes from the first of these files in the root of the repo. Otherwise it is the default in `pins.json`:

| Tool | Files |
|---|---|
| Node | `.nvmrc`, `.node-version`, `.tool-versions`, `engines.node` in `package.json` |
| pnpm, Yarn | `packageManager` in `package.json`, `.tool-versions` |
| Bun | `.bun-version`, `.tool-versions`, `packageManager` |
| Python | `.python-version`, `.tool-versions`, `requires-python` in `pyproject.toml` |
| uv, Maven, Gradle | `.tool-versions` |
| Java | `.java-version`, `.sdkmanrc`, `.tool-versions`, the release in `pom.xml` |

Java is Azul's build (Zulu) unless a file names Corretto, because most other makers publish only on GitHub.

### When a repo needs more

Put `.wozka/sandbox.yaml` on the base branch:

```yaml
sites:
  - npm.acme.example              # for reading
  - host: api.staging.acme.example
    access: full                  # an agent can send code and data there
  - host: maven.acme.example
    internal: true                # its address is in your own network
tools:
  node: "22"
  java: "21"
```

It counts only when you approved exactly this content, and every change needs a new approval. There is no command for that yet, so a repo with this file gets no sandbox today.

Only full names are possible, with a port when it is not 443 (`npm.acme.example:8443`). A site of Claude, this Mac, and a site for which your sbx has a credential of yours are refused. The last would let an agent act as you.

## Secrets

Builds and tests of a ticket get a secret only when the caller of `openTicket` names it. The factory keeps the name and never the value, which it reads from the macOS keychain at every start. A name such as `PATH` or one that begins with `NODE_` is refused, because it changes how programs work.

| | With a site | Without a site |
|---|---|---|
| In the variable | A placeholder | The value |
| Can an agent read it? | No. sbx puts the value into the headers of requests to that one site, outside the sandbox | **Yes.** It can also write it into a file or a commit |
| Can an agent use it? | **Yes**, for everything the site lets it do. Only for reading, unless the caller asks for more | Yes, at every site it can reach |
| Use it for | A token for a private registry | A value that a test needs and that opens nothing important |

Anything an agent can use, it can misuse. Give it a token that can do little, and never one of your own that opens more than this repo.

A secret for a site needs a name in upper case and at least 8 characters. It works in the headers that sbx fills in, such as `Authorization` and `X-Api-Key`, and not in an address or a body. The other kind stays in the sandbox for as long as a program or file there keeps it.

## `wozka shell`

```bash
wozka shell 12 --port 3000
```

opens a shell in the sandbox of ticket 12, with the files, tools, sites and secrets an agent has. This is the safe way to look at, run and test the code of a ticket. When two repos have a ticket 12, name it as `github.com/acme/webshop/12`.

- `--port` opens a port of the sandbox on `localhost`, at the number the command shows, until you leave the shell. The application has to listen on `0.0.0.0`. Many listen only on `localhost` by themselves, and need an option such as `--host 0.0.0.0`.
- While an agent works on the ticket, there is no shell. When a step starts, it closes the shell. Saved files stay.
- Leaving the shell ends what it left in the background. A program started there with `sudo` has to be ended first.

**Do not open the worktree in an editor or a terminal of your Mac while an agent works.** An agent can change where git looks for its data, and git can then start a program it has planted. Many editors and shell prompts run git by themselves. Between steps the `.git` file is checked, but the other files are still an agent's.
