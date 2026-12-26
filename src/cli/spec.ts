import { existsSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { dropTicket } from '../close/close.ts';
import { type Project, projectAt, readMachineConfig } from '../config/machine.ts';
import { safeMessage } from '../control/errors.ts';
import { type Source, sourceIn } from '../control/source.ts';
import { assertSpecAllowedIn, assertStartAllowedIn } from '../control/limits.ts';
import { watchRuns } from '../control/watching.ts';
import { ArchonEngine } from '../engine/archon-engine.ts';
import type { Engine } from '../engine/engine.ts';
import { findGitLfs } from '../git.ts';
import { type HostStepOptions, jiraKeyOf } from '../host-steps/host-steps.ts';
import { jiraFor } from '../jira/connect.ts';
import { ensureIssue } from '../jira/required.ts';
import { ISSUE_KEY } from '../jira/types.ts';
import { storedSecrets } from '../credentials/secrets.ts';
import { credentialStore } from '../credentials/store.ts';
import { archonProgram, claudeProgram, type Layout } from '../layout.ts';
import { secretsIn } from '../outgoing/secrets.ts';
import { Outgoing } from '../outgoing/text.ts';
import type { SandboxDriver } from '../sandbox/driver.ts';
import { gitFileFor, hasGitFile } from '../sandbox/git-file.ts';
import { SandboxLocks } from '../sandbox/locks.ts';
import { SbxDriver } from '../sandbox/sbx-driver.ts';
import { inTheWay, nameOf } from '../sandbox/shell.ts';
import { endTicket, openTicket } from '../sandbox/ticket-sandbox.ts';
import { findSbx } from '../sbx.ts';
import { beginDeveloperSpecIn, CHANGES, checkSpec, terminalKey } from '../spec/developer.ts';
import { assertNoPullRequest, openSpecNamed, specNamed, specNameOf } from '../spec/open.ts';
import { findSpec } from '../spec/records.ts';
import { recordEventIn } from '../state/events.ts';
import { claimOf, type JiraIssueRef, linkedIssueOf, linkIssueIn, openWorkOfIssueIn, projectKeyOf } from '../state/jira.ts';
import { latestRun } from '../state/runs.ts';
import { findSandbox } from '../state/sandboxes.ts';
import { openStore, type Store } from '../state/store.ts';
import { findTicket, forgetTicketIn, moveTicketIn, recordTicketIn, type Ref } from '../state/tickets.ts';
import { findWorktree, type PartRecord, type WorktreeRecord, worktreesOf } from '../state/worktrees.ts';
import { Told } from '../told.ts';
import { visibleName } from '../visible.ts';
import { Clone } from '../worktree/clone.ts';
import { commitWorktree } from '../worktree/commit.ts';
import { checkRepos, superprojectOf } from '../work/submodules.ts';
import { assertOnBranch, changesIn, submodulesOf, within, WrongBranch } from '../worktree/worktrees.ts';
import { factoryIn, repoNamed } from './approvals.ts';
import { type CliContext, type Command, type Description, UsageError } from './command.ts';

// `wozka spec`: a spec the developer writes in a worktree of the factory and hands over from the terminal, design
// decision 7 of developer-spec and docs/stories.md. Host commands never trust the worktree: nothing in it is run, no link
// in it is followed, and what is handed over is decided from the factory's own git and records.

const NAME = 'spec';
/** The message of the commit that `hand-off` makes. */
export const HAND_OFF_MESSAGE = "Hand over the developer's spec";

/** What each action takes. */
const ACTIONS: Readonly<Record<string, readonly string[]>> = { start: ['repo', 'name'], 'hand-off': ['name'], drop: ['name'] };

const DESCRIPTION: Description = {
  name: NAME,
  summary: 'Write a spec yourself in a worktree of the factory, and hand it over to be built',
  details:
    'Actions:\n' +
    '  start <repo> <name>   Make a worktree on the branch wozka/spec-<name>, from the latest base branch, with its sandbox, and print its folder. ' +
    'Write the OpenSpec change there, under openspec/changes/, on this machine or in its sandbox with: wozka shell spec-<name>\n' +
    "  hand-off <name>       Commit what changed under openspec/, check that the spec is complete enough, and hand it over: wozka watch then builds it and opens the code pull request. " +
    'Only plain files under openspec/ are taken. After a failed build, the same starts the build again\n' +
    '  drop <name>           End a spec whose code pull request does not exist yet, and remove its worktree, sandbox and local branch\n\n' +
    'A name is plain, such as export-orders, at most 40 characters, and is never used again in that repo. Once the code pull request is open, ask for changes with a comment there. ' +
    'Nothing reads a ticket for such a spec: the spec is the whole request. More: docs/stories.md.',
  arguments: [
    { name: 'action', help: 'start, hand-off or drop' },
    { name: 'arguments', help: 'Those of the action, as above. For hand-off and drop, when two repos have a spec of that name: github.com/acme/webshop/export-orders' },
  ],
  options: {
    json: { type: 'boolean', help: 'Answer in JSON' },
    ticket: { type: 'string', value: 'key', help: "For start: link this issue of the project's Jira to the work, such as PLAT-7. Its commits and pull request then name it" },
  },
};

/** What tests give in the place of GitHub, sbx, the credential store and Archon. */
export interface SpecElsewhere extends Pick<HostStepOptions, 'remote' | 'tokens' | 'appKeys' | 'address' | 'keychain' | 'jiraTokens' | 'jiraAddress'> {
  driver?: SandboxDriver | undefined;
  engine?: Pick<Engine, 'forget'> | undefined;
}

/** Only tests take a repo, sbx and Archon from elsewhere. */
export const specCommand = (elsewhere: SpecElsewhere = {}): Command => ({
  ...DESCRIPTION,
  async run(argv, context) {
    let parsed;
    try {
      parsed = parseArgs({ args: [...argv], options: { json: { type: 'boolean' }, ticket: { type: 'string' } }, strict: true, allowPositionals: true });
    } catch (error) {
      throw new UsageError((error as Error).message, NAME);
    }
    const [action, ...args] = parsed.positionals;
    if (action === undefined) throw new UsageError('Missing argument <action>: start, hand-off or drop', NAME);
    const expected = Object.hasOwn(ACTIONS, action) ? ACTIONS[action]! : undefined;
    if (expected === undefined) throw new UsageError(`There is no action '${action}'. The actions are start, hand-off and drop`, NAME);
    const missing = expected[args.length];
    if (missing !== undefined) throw new UsageError(`Missing argument <${missing}> of ${action}`, NAME);
    if (args.length > expected.length) throw new UsageError(`Unexpected argument '${args[expected.length]}'`, NAME);

    const run: Run = { context, elsewhere, json: parsed.values.json === true, source: sourceIn(context.env) };
    const key = parsed.values.ticket;
    if (key !== undefined && action !== 'start') throw new UsageError(`--ticket is for start only: ${action} keeps the issue that the spec has`, NAME);
    if (key !== undefined && !ISSUE_KEY.test(key.toUpperCase())) throw new UsageError(`'${visibleName(key)}' is no key of an issue in Jira, such as PLAT-7`, NAME);
    const act = async () => {
      if (action === 'start') return await start(run, repoNamed(args[0]!, NAME), specNamed(args[1]!), key?.toUpperCase());
      return await withStore(run, async (store, layout) => {
        const ticket = openSpecNamed(store, args[0]!);
        return action === 'hand-off' ? await handOff(run, layout, store, ticket) : await drop(run, layout, store, ticket);
      });
    };
    if (run.source.via === 'terminal') return await act();
    try {
      return await act();
    } catch (error) {
      // The MCP server reads nothing but this.
      context.out(JSON.stringify({ error: safeMessage(error) }));
      return 1;
    }
  },
});

export const spec = specCommand();

export interface Run {
  context: CliContext;
  elsewhere: SpecElsewhere;
  json: boolean;
  /** The MCP server runs `start` and `hand-off` as processes of their own, and says so: docs/mcp.md. */
  source: Source;
}

/** What went wrong in a call, in words that whoever asked may read. */
const said = ({ source }: Run, error: unknown): string => (source.via === 'mcp' ? safeMessage(error) : (error as Error).message);

async function withStore(run: Run, work: (store: Store, layout: Layout) => Promise<number>): Promise<number> {
  const layout = factoryIn(run.context.env);
  // Opening the store would make one.
  if (!existsSync(layout.state)) throw new Told(`There is no factory with a spec in ${layout.home}`);
  const store = openStore(layout);
  try {
    return await work(store, layout);
  } finally {
    store.close();
  }
}

function optionsFor({ context: { env }, elsewhere }: Run, layout: Layout, store: Store, signal?: AbortSignal): HostStepOptions {
  const { remote, tokens, appKeys, address, keychain, driver, jiraTokens, jiraAddress } = elsewhere;
  return {
    layout, store, signal, remote, tokens, appKeys, address, keychain, jiraTokens, jiraAddress,
    driver: driver ?? new SbxDriver({ program: findSbx(env.PATH) }),
    gitLfs: findGitLfs(env.PATH),
  };
}

/** Lets Ctrl-C stop what waits for git or sbx, as the host steps do. */
async function stoppable<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const stopping = new AbortController();
  const stop = () => stopping.abort();
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(name, stop);
  try {
    return await work(stopping.signal);
  } finally {
    for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.off(name, stop);
  }
}

// start

/** The issue that `--ticket` names, as Jira shows it to the developer, or an error before anything is made. */
async function existingIssue(options: HostStepOptions, project: Project, repo: string, key: string): Promise<JiraIssueRef> {
  const { tracker } = project;
  if (tracker === undefined) throw new Told(`The project of ${repo} has no Jira tracker in ${options.layout.config}, so --ticket cannot name an issue of it: docs/jira.md. Nothing was made.`);
  const other = (found: string) => new Told(`${found} is not of the Jira project ${tracker.project} of ${tracker.site}, which is the one of ${repo}. Nothing was made.`);
  if (projectKeyOf({ key }) !== tracker.project) throw other(key);
  const found = await jiraFor(options, tracker.site).issue(key);
  if (found === undefined) throw new Told(`${tracker.site} shows no issue ${key} to your account. Nothing was made.`);
  // It can have moved to another project since: Jira then answers with its new key.
  if (projectKeyOf(found) !== tracker.project) throw other(`${key} is now ${found.key}, which`);
  return { site: tracker.site, issueId: found.id, key: found.key };
}

/** A spec whose start was interrupted while its issue was created: it has nothing else yet, and is started again. */
function isWaitingForIssue(store: Store, ticket: Ref): boolean {
  return findTicket(store, ticket)?.stage === 'spec' && findWorktree(store, ticket) === undefined && latestRun(store, ticket) === undefined && (claimOf(store, ticket) ?? linkedIssueOf(store, ticket)) !== undefined;
}

/** The issue that the project requires, before anything else is made. Refused, the spec's name is free again. */
async function requiredIssue(run: Run, options: HostStepOptions, ticket: Ref, name: string): Promise<JiraIssueRef | undefined> {
  const { store } = options;
  try {
    return (await ensureIssue(options, ticket, { change: name })).issue;
  } catch (error) {
    const message = said(run, error);
    // Unknown whether Jira created it: the ticket and its claim stay, so that the same command finds the issue.
    if (claimOf(store, ticket) !== undefined) throw new Told(`The spec ${name} was not started, as this project requires a ticket in Jira. ${message}\nRun the same command again later: it looks for the issue first.`);
    store.transaction(db => forgetTicketIn(db, ticket));
    throw new Told(`The spec ${name} was not started, as this project requires a ticket in Jira. ${message}\nNothing was made.`);
  }
}

async function start(run: Run, repoText: string, name: string, key?: string): Promise<number> {
  const { context: { env, out }, json } = run;
  const layout = factoryIn(env);
  const project = projectAt(readMachineConfig(layout.config), repoText);
  const repo = project?.repos.find(other => other.toLowerCase() === repoText.toLowerCase());
  const superproject = superprojectOf(layout, repoText);
  if (superproject !== undefined) throw new Told(`${repoText} is a submodule of ${superproject} in the machine configuration, so a spec for it belongs there: wozka spec start ${superproject} ${name}. Nothing was made.`);
  if (project === undefined || repo === undefined) throw new Told(`${repoText} is not a project of the machine configuration, ${layout.config}. Add it there first: docs/configuration.md. Nothing was made.`);
  const ticket: Ref = { tracker: repo, key: terminalKey(name) };
  const store = openStore(layout);
  try {
    const given = key === undefined ? undefined : await stoppable(signal => existingIssue(optionsFor(run, layout, store, signal), project, repo, key));
    const submodules = project.submodules === undefined ? undefined : await stoppable(async signal => {
      try {
        return await checkRepos(optionsFor(run, layout, store, signal), undefined, repo);
      } catch (error) {
        throw new Told(`The spec ${name} was not started: ${said(run, error)}\nNothing was made.`);
      }
    });
    // Before an issue is created for it: a start that cannot succeed would leave one behind each time.
    if (given === undefined && project.tickets?.required === true) await stoppable(async signal => {
      await optionsFor(run, layout, store, signal).driver.assertReady();
      if (signal.aborted) throw new Told(`The start of the spec ${name} was stopped. Nothing was made.`);
    });
    // A ticket is recorded once: the name of one that ended is taken too. Its folder and branch see no case.
    if (given !== undefined || !isWaitingForIssue(store, ticket)) store.transaction(db => {
      const used = db.query<{ key: string }, [string, string]>('SELECT key FROM ticket WHERE lower(tracker) = lower(?) AND lower(key) = lower(?)').get(ticket.tracker, ticket.key);
      assertSpecAllowedIn(db, run.source);
      if (used !== null) throw new Told(`${repo} has a ticket ${used.key} already, and a name is used once. Pick another name. Nothing was made.`);
      const work = given === undefined ? undefined : openWorkOfIssueIn(db, given.site, given.issueId);
      if (work !== undefined) throw new Told(`${given!.key} is worked on already, by ticket ${work.key} of ${work.tracker}, which is in ${work.stage}. It can be linked once that has ended. Nothing was made.`);
      recordTicketIn(db, ticket);
      moveTicketIn(db, ticket, 'triage', 'spec');
      if (given !== undefined) linkIssueIn(db, ticket, given);
    });
    const issue = given ?? (await stoppable(signal => requiredIssue(run, optionsFor(run, layout, store, signal), ticket, name)));
    const worktree = await stoppable(async signal => {
      const options = optionsFor(run, layout, store, signal);
      try {
        // It leaves the sandbox stopped.
        return await openTicket(options, ticket, { repo, title: '', secrets: [], ...(submodules !== undefined && { submodules }) });
      } catch (error) {
        let after = `Its worktree and sandbox were removed, and ticket ${ticket.key} of ${ticket.tracker} ended, so start again with another name.${issue === undefined ? '' : ` The issue ${issue.key} stays in Jira: name it with --ticket.`}`;
        try {
          await endTicket({ ...options, signal: undefined }, ticket);
        } catch (problem) {
          after = `Removing its worktree and sandbox failed too, and ticket ${ticket.key} of ${ticket.tracker} ended: ${said(run, problem)}`;
        }
        store.transaction(db => moveTicketIn(db, ticket, 'spec', 'ended'));
        throw new Told(`The spec ${name} was not started: ${said(run, error)}\n${after}`);
      }
    });
    if (json) out(JSON.stringify({ repo: ticket.tracker, ticket: ticket.key, branch: worktree.branch, folder: worktree.folder, ...(issue !== undefined && { issue: issue.key }) }, null, 2));
    else {
      out(worktree.folder);
      if (issue !== undefined) out(`${given === undefined ? 'Its issue in Jira, which this project requires' : 'It is linked to the issue'}: https://${issue.site}/browse/${issue.key}`);
      out(`Write the OpenSpec change of spec ${name} there, under ${CHANGES}/, on this machine or in its sandbox: wozka shell ${ticket.key}`);
      out(`Then hand it over: wozka spec hand-off ${name}`);
    }
    return 0;
  } finally {
    store.close();
  }
}

// hand-off and drop refuse the same things first

async function assertNoRun(layout: Layout, store: Store, ticket: Ref, nothing: string): Promise<void> {
  if (latestRun(store, ticket)?.state !== 'running' && !(await new SandboxLocks(layout, ticket, 'work').isActive())) return;
  throw new Told(`${inTheWay(nameOf(ticket), 'run')}. ${nothing}`);
}

// hand-off


async function handOff(run: Run, layout: Layout, store: Store, ticket: Ref): Promise<number> {
  const { context: { out }, json } = run;
  const name = specNameOf(ticket);
  assertNoPullRequest(store, ticket, 'Comment on it to ask for a change. Nothing was committed.');
  await assertNoRun(layout, store, ticket, 'Nothing was committed.');
  const known = findWorktree(store, ticket);
  if (known === undefined) throw new Told(`Spec ${name} has no worktree. Nothing was committed.`);
  // Asked before anything is committed, and again with the record.
  store.transaction(db => assertStartAllowedIn(db, run.source));

  return await stoppable(async signal => {
    const options = optionsFor(run, layout, store, signal);
    // Nobody may use the sandbox meanwhile, and a run that begins waits for these.
    const unlock = await new SandboxLocks(layout, ticket, 'work').tryIdle();
    if (typeof unlock === 'string') throw new Told(`${inTheWay(nameOf(ticket), unlock)}. Nothing was committed.`);
    let committed: string | undefined;
    let left: string[] = [];
    let handed: { commit: string; change: string; again: boolean };
    try {
      const box = findSandbox(store, ticket, 'work');
      if (box !== undefined) await options.driver.stop(box.name);
      const folder = join(layout.worktrees, known.folder);
      const parts = worktreesOf(store, ticket);
      // Of each repo first: git of the superproject may meet what is in a submodule's folder.
      for (const part of parts) assertGitFile(layout, part, join(folder, part.path), name);
      const names = await changedInAll(layout, options, parts, folder);
      // After a failed build, its files outside openspec/ are the build's own: they stay for the next one.
      const again = openDeveloperSpec(store, ticket) !== undefined;
      const taken = again ? names.filter(file => file.startsWith(SPEC_FOLDER)) : names;
      left = names.filter(file => !taken.includes(file));
      assertOnlySpec(folder, taken);
      if (taken.length > 0) committed = await commitSpec(layout, options, ticket, name, again ? SPEC_FOLDER : undefined);
      handed = await record(run, options, ticket, known, committed);
    } finally {
      unlock();
    }

    const watching = watchRuns(layout);
    if (json) out(JSON.stringify({ repo: ticket.tracker, ticket: ticket.key, change: handed.change, commit: handed.commit, committed: committed !== undefined, again: handed.again, watching }, null, 2));
    else {
      out(`Spec ${name} was handed over: the change ${handed.change}, at commit ${handed.commit.slice(0, 12)}.${committed === undefined ? ' Nothing new was to commit.' : ''}`);
      if (left.length > 0) out(`These files outside openspec/, from the failed build, were not committed and stay in the worktree for the build:\n${shownNames(left)}`);
      out(watching ? 'wozka watch runs, and starts its build.' : 'wozka watch is not running: the build starts when it runs.');
    }
    return 0;
  });
}

/** Refuses when the `.git` file is not as the factory made it, and never restores it: the shell does that. */
/** Whether the folder is there with the `.git` file that the factory made, so that git may run in it. */
function isAsMade(layout: Layout, known: WorktreeRecord, folder: string): boolean {
  const data = existsSync(folder) ? Clone.reader(layout, known.repo).worktreeData(folder) : undefined;
  return data !== undefined && hasGitFile(folder, gitFileFor(data));
}

function assertGitFile(layout: Layout, known: WorktreeRecord, folder: string, name: string): void {
  if (isAsMade(layout, known, folder)) return;
  throw new Told(
    `The file ${join(folder, '.git')} is not as the factory made it, so a program in the worktree or its sandbox changed it. Nothing was committed, and the file was left as it is. ` +
      `Find out what changed it. wozka shell spec-${name} puts it back, and removes the sandbox.`
  );
}

/**
 * The names that changed in the worktree, as the commit of the worktree takes them, from git through the factory's entry
 * point. Not the texts for host steps and the factory's input, which no commit takes. Git looks into no submodule.
 */
async function changedNames(layout: Layout, options: HostStepOptions, known: WorktreeRecord, folder: string): Promise<string[]> {
  return await Clone.use(layout, known.repo, options, async clone => {
    const git = clone.worktree(folder);
    await assertOnBranch(git, folder, known.branch);
    // The names a commit takes: not a file that only looks changed, and also one that only the disk spells otherwise.
    return [...new Set((await changesIn(git, folder)).map(line => line.slice(3)))].sort();
  });
}

/** The same for each repo of the ticket, with the names as from the superproject. */
async function changedInAll(layout: Layout, options: HostStepOptions, parts: readonly PartRecord[], folder: string): Promise<string[]> {
  const names: string[] = [];
  for (const part of parts) names.push(...(await changedNames(layout, options, part, join(folder, part.path))).map(name => within(part.path, name)));
  return names;
}

/** What the commits of a repo's branch changed since the base branch. */
async function committedNames(clone: Clone, base: string, commit: string): Promise<string[]> {
  return (await clone.git.text(['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', `${base}...${commit}`])).split('\0').filter(Boolean);
}

const SPEC_FOLDER = 'openspec/';

/** At most 10 names, one on each line, as they can be shown. */
function shownNames(names: readonly string[]): string {
  const more = names.length > 10 ? `\n  and ${names.length - 10} more` : '';
  return `${names.slice(0, 10).map(file => `  ${visibleName(file)}`).join('\n')}${more}`;
}

/** The open record of a developer's spec, which a first handoff made: a handoff after it is one after a failed build. */
function openDeveloperSpec(store: Store, ticket: Ref) {
  const spec = findSpec(store, ticket);
  return spec !== undefined && !spec.closed && spec.byDeveloper && spec.change !== undefined ? spec : undefined;
}

/**
 * Refuses, naming them, every name outside `openspec/`, and every one that is no plain file and not gone: a link, a
 * folder that is a repo, a file with a second name, or behind a link in the place of a folder. Follows no link.
 */
function assertOnlySpec(folder: string, names: readonly string[]): void {
  const outside = names.filter(name => !name.startsWith('openspec/'));
  const odd = names.filter(name => name.startsWith('openspec/') && !isPlainOrGone(folder, name));
  const parts: string[] = [];
  const list = (found: readonly string[]) => found.map(name => `  ${visibleName(name)}`).join('\n');
  if (outside.length > 0) parts.push(`Only files under openspec/ are handed over, and these are outside it:\n${list(outside)}`);
  if (odd.length > 0) parts.push(`Only plain files are handed over, and these are links or no plain files:\n${list(odd)}`);
  if (parts.length > 0) throw new Told(`${parts.join('\n')}\nNothing was committed. Undo them in the worktree, or move them away, and hand the spec over again.`);
}

function isPlainOrGone(folder: string, name: string): boolean {
  if (name.endsWith('/')) return false;
  const parts = name.split('/');
  for (let i = 1; i < parts.length; i++) {
    const found = lstatSync(join(folder, ...parts.slice(0, i)), { throwIfNoEntry: false });
    // The folder is gone, and the file with it.
    if (found === undefined) return true;
    if (!found.isDirectory()) return false;
  }
  const found = lstatSync(join(folder, name), { throwIfNoEntry: false });
  // A second name would let the content come from elsewhere on this machine.
  return found === undefined || (found.isFile() && found.nlink === 1);
}

/** Commits what changed, as the machine configuration's author. Returns the commit, or undefined when nothing was new. */
async function commitSpec(layout: Layout, options: HostStepOptions, ticket: Ref, name: string, under: string | undefined): Promise<string | undefined> {
  const author = readMachineConfig(layout.config).author;
  if (author === undefined) {
    throw new Told(`The factory has no author for its commits, so spec ${name} was not committed. Name one with \`author\` (a name and an email address) in ${layout.config}: docs/configuration.md. Nothing was committed.`);
  }
  const secrets = await secretsIn(findSandbox(options.store, ticket, 'work')?.secrets ?? [], options.keychain ?? storedSecrets(credentialStore(layout)));
  const result = await commitWorktree({ ...options, onStep: undefined }, ticket, { author, message: Outgoing.message(HAND_OFF_MESSAGE, jiraKeyOf(options, ticket)), secrets, under });
  return result.result === 'committed' ? result.commit : undefined;
}

/**
 * On the first handoff, the light check of the branch's last commit against the latest base branch, and then the record
 * and the event in one transaction. After a failed build, with the record there, the light check again without an open
 * task and of the same change, then the event, and the record's commit moved to a new commit. A failed check keeps the
 * commit and records nothing.
 */
async function record({ source }: Run, options: HostStepOptions, ticket: Ref, known: WorktreeRecord, committed: string | undefined): Promise<{ commit: string; change: string; again: boolean }> {
  const { layout, store } = options;
  const name = specNameOf(ticket);
  const spec = openDeveloperSpec(store, ticket);
  const again = spec !== undefined;
  // Commits made by hand in a submodule: a spec holds none.
  const inSubmodules: string[] = [];
  for (const part of again ? [] : submodulesOf(store, ticket)) {
    const names = await Clone.use(layout, part.repo, options, async clone => await committedNames(clone, await clone.fetched(part.base), `refs/heads/${part.branch}`));
    inSubmodules.push(...names.map(name => within(part.path, name)));
  }
  const { commit, problems, change } = await Clone.use(layout, known.repo, options, async clone => {
    const commit = again ? (committed ?? spec.pushedCommit!) : await clone.commitOf(`refs/heads/${known.branch}`);
    await clone.fetch(known.base);
    const base = await clone.fetched(known.base);
    // After a failed build, the build may have ticked every task, and committed its code.
    const check = await checkSpec(clone, base, commit, { openTask: !again });
    if (again) {
      if (check.change !== undefined && check.change !== spec.change) check.problems.push(`The spec is now the change ${check.change}, and was ${spec.change}. A spec stays one change.`);
      return { commit, ...check };
    }
    // Commits made in the worktree by hand: a spec holds nothing else.
    const changed = await committedNames(clone, base, commit);
    const outside = [...changed.filter(file => !file.startsWith('openspec/')), ...inSubmodules];
    if (outside.length > 0) check.problems.push(`The branch also changes files outside openspec/: ${outside.map(visibleName).join(', ')}. A spec changes only files under openspec/.`);
    return { commit, ...check };
  });
  if (problems.length > 0 || change === undefined) {
    const kept = committed === undefined ? '' : ' What was committed stays on the branch.';
    throw new Told(`Spec ${name} cannot be built yet:\n${problems.map(problem => `  - ${problem}`).join('\n')}\nNothing was handed over.${kept} Fix it in the worktree, and hand it over again.`);
  }
  store.transaction(db => {
    assertStartAllowedIn(db, source);
    if (!again) beginDeveloperSpecIn(db, ticket, { repo: known.repo, branch: known.branch, commit, change });
    else if (committed !== undefined) beginDeveloperSpecIn(db, ticket, { repo: spec.repo, branch: spec.branch, commit, change }, { again: true });
    recordHandedOver(db, ticket, commit, source);
  });
  return { commit, change, again };
}

/** The event from which `wozka watch` starts the build: its thread is the ticket's own key. */
function recordHandedOver(db: Parameters<Parameters<Store['transaction']>[0]>[0], ticket: Ref, commit: string, { via }: Source): void {
  for (let at = Date.now(); ; at++) {
    const event = { tracker: ticket.tracker, key: `handed-over-${at}`, ticket, thread: ticket.key, kind: 'handed-over', actor: null, happenedAt: new Date(at).toISOString(), commit, via } as const;
    if (recordEventIn(db, event)) return;
  }
}

// drop

/**
 * What a drop throws away: the folder, the names that changed in it and were not committed, the branch's last commit, and
 * whether a build pushed the branch. `changed` is undefined when the folder is gone or is not as the factory made it, so
 * that git cannot be asked: that is no reason not to drop it.
 */
export async function removedByDrop(run: Run, layout: Layout, store: Store, ticket: Ref): Promise<{ folder: string; branch: string; commit: string; pushed: boolean; changed: string[] | undefined } | undefined> {
  assertNoPullRequest(store, ticket, 'Close the pull request to end the spec. Nothing was removed.');
  const known = findWorktree(store, ticket);
  if (known === undefined) return undefined;
  return await stoppable(async signal => {
    const options = optionsFor(run, layout, store, signal);
    const folder = join(layout.worktrees, known.folder);
    const parts = worktreesOf(store, ticket);
    const changed = !parts.every(part => isAsMade(layout, part, join(folder, part.path))) ? undefined : await changedInAll(layout, options, parts, folder).catch(error => {
      signal.throwIfAborted();
      if (error instanceof WrongBranch) return undefined;
      throw error;
    });
    return { folder, branch: known.branch, commit: await Clone.reader(layout, known.repo).commitOf(`refs/heads/${known.branch}`), pushed: await wasPushed(layout, parts), changed };
  });
}

/** Ends the spec. `wozka requests confirm` does the same for a session that asked for it. */
export async function drop(run: Run, layout: Layout, store: Store, ticket: Ref): Promise<number> {
  const { context: { env, out, err }, elsewhere, json } = run;
  const name = specNameOf(ticket);
  assertNoPullRequest(store, ticket, 'Close the pull request to end the spec. Nothing was removed.');
  await assertNoRun(layout, store, ticket, 'Nothing was removed.');
  // A shell is not closed for this: the developer may still be in it.
  const unlock = await new SandboxLocks(layout, ticket, 'work').tryIdle();
  if (typeof unlock === 'string') throw new Told(`${inTheWay(nameOf(ticket), unlock)}. Nothing was removed.`);
  unlock();

  return await stoppable(async signal => {
    const options = optionsFor(run, layout, store, signal);
    const pushed = await wasPushed(layout, worktreesOf(store, ticket));
    // Archon has folders of the ticket only once a run used it.
    const engine = latestRun(store, ticket) === undefined ? { forget: async () => [] } : (elsewhere.engine ?? engineFor(layout, store, env, err));
    const said: string[] = [];
    const closed = await dropTicket({ ...options, engine, say: line => said.push(line) }, ticket, { pushed });
    if (json) out(JSON.stringify({ repo: ticket.tracker, ticket: ticket.key, result: closed.result, branch: closed.branch }, null, 2));
    else {
      out(`Spec ${name} was dropped: ticket ${ticket.key} of ${ticket.tracker} ended, and its worktree, sandbox and local branch are gone.`);
      for (const line of said) out(line);
    }
    return 0;
  });
}

/** Whether the factory pushed the ticket's branch in one of its repos: each clone keeps where it last pushed or fetched each branch. */
async function wasPushed(layout: Layout, parts: readonly WorktreeRecord[]): Promise<boolean> {
  for (const { repo, branch } of parts) {
    try {
      await Clone.reader(layout, repo).fetched(branch);
      return true;
    } catch {
      // Not in this one.
    }
  }
  return false;
}

/** Archon of the active release, as `wozka watch` has it, for its folders of the ticket. */
function engineFor(layout: Layout, store: Store, env: Record<string, string | undefined>, err: (line: string) => void): Pick<Engine, 'forget'> {
  const sbx = findSbx(env.PATH);
  return new ArchonEngine({
    layout, store, driver: new SbxDriver({ program: sbx }), gitLfs: findGitLfs(env.PATH), sbx, warn: err, raiseAgain: false,
    // It only forgets folders here. What starts runs is `wozka watch`, which looks at the CI of each repo.
    ciAllowsRepo: () => false,
    archon: { program: archonProgram(layout.current), home: layout.archonHome, launch: layout.launch, tmp: layout.tmp, claude: claudeProgram(layout) },
  });
}
