import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CodexSignIn } from '../agents.ts';
import { shorten } from '../archon.ts';
import type { Author } from '../git.ts';
import { type Missing, missingInWorktree, missingOnBase, NotApproved, type Subject } from '../guard/guard.ts';
import { type Secrets, storedSecrets } from '../credentials/secrets.ts';
import { credentialStore } from '../credentials/store.ts';
import type { Layout } from '../layout.ts';
import { allSandboxes, changeSandbox, findSandbox, forgetSandbox, recordSandbox, type SandboxKind, type SandboxRecord, type SecretName } from '../state/sandboxes.ts';
import { findTicket, type Ref } from '../state/tickets.ts';
import { findWorktree, type PartRecord, ticketIn, worktreesOf } from '../state/worktrees.ts';
import { type ReposInput, reposInput } from '../work/input.ts';
import { writeInstructions, writeTriageInstructions } from '../wozka-md/files.ts';
import { restoreInstructions, swapInstructions, type Swapped } from '../pull/instructions.ts';
import { visibleName } from '../visible.ts';
import { Clone, fetchBase } from '../worktree/clone.ts';
import { copyCommit } from '../worktree/copy.ts';
import { placesOf as placesOfSubmodules } from '../worktree/gitmodules.ts';
import { checkedRepo } from '../worktree/names.ts';
import {
  deleteFolder, ensureWorktree, existingFolder, FolderReplaced, notComplete, removeWorktree, resetPart, type Step as WorktreeStep, type Submodule, type UpdateOptions, type UpdateResult, updateWorktree, type Wanted, type Worktree, type WorktreeOptions,
} from '../worktree/worktrees.ts';
import type { SandboxDriver } from './driver.ts';
import { gitFileFor, restoreGitFile } from './git-file.ts';
import type { Download } from './gradle.ts';
import { type Ahead, SandboxLocks } from './locks.ts';
import { needsFor, together } from './needs.ts';
import ownGit from './own-git.sh' with { type: 'text' };
import { fingerprintOf, type Needs, registriesOf } from './presets.ts';
import { assertSecrets, sitesOf, valuesOf } from './secrets.ts';
import { CLAUDE_PROVIDER, CODEX_PROVIDERS, type Provider, type Site } from './sites.ts';
import { BOX_HOME, CODEX_INSTALL_SITES, codexRecipe, installCodex, installSites, installTools, RECIPE, type ToolchainOptions, toolVariables } from './toolchain.ts';

// The only file that calls the functions for worktrees. A test checks that, because the sandbox has to be stopped
// before git touches a worktree, and gone before a worktree is removed.

/** The points at which a test can interrupt a call, besides those of a worktree. */
export type BoxStep =
  | 'sandbox recorded' | 'sandbox made' | 'tools installed' | 'sites set' | 'sandbox ready' | 'sandbox tested' | 'sandbox stopped' | '.git file checked'
  | 'sandbox removed' | 'sandbox forgotten' | 'copy made' | 'instructions swapped' | 'instructions restored';

export interface SandboxOptions extends Omit<WorktreeOptions, 'layout' | 'onStep'> {
  layout: Layout;
  driver: SandboxDriver;
  /** The values of secrets. Only tests take another place than the credential store. */
  keychain?: Secrets | undefined;
  onStep?: ((step: BoxStep | WorktreeStep) => void) | undefined;
  /** Only tests take another download of Gradle or another mise. */
  download?: Download | undefined;
  mise?: ToolchainOptions['mise'];
  codex?: Parameters<typeof installCodex>[1]['codex'];
  /** What to call the sandbox. Only the smoke test says it, so that an update can clean up after it. */
  sandboxName?: string | undefined;
}

export interface TicketWish extends Wanted {
  /** What builds and tests in the sandbox can use. None unless the caller names it. Holds no values. */
  secrets?: readonly SecretName[] | undefined;
  /** Whether a step of the run is for Codex. A sandbox that has it keeps it, also for a run without such a step. */
  codex?: boolean | undefined;
}

/** A sandbox that has started and was tested. */
export interface OpenSandbox {
  name: string;
  folder: string;
  record: SandboxRecord;
  /** The variables for every program that is to work with the repo. Secret values among them. */
  env: Record<string, string>;
}

/** Where a ticket is worked on, or where it is triaged. */
export interface Place {
  ticket: Ref;
  kind: SandboxKind;
  folder: string;
  /** For work. A triage has no tools and no repo of its own. */
  work?: { repo: string; base: string; branch: string; parts: WorkPart[] };
}

/** One of the repos a ticket works on: docs/superprojects.md. */
export interface WorkPart {
  repo: string;
  /** Where it is in the ticket's folder: '' for the first, and a submodule's own path, such as `libs/api`. */
  path: string;
  /** The full path of its worktree. */
  folder: string;
  branch: string;
  base: string;
  /** Nothing of it is ever committed or pushed. */
  readOnly: boolean;
}

/** Another run of the ticket is active. Nothing was started. */
export class TicketBusy extends Error {
  constructor(readonly ticket: Ref) {
    super(`A run of ticket ${ticket.key} of ${ticket.tracker} is active already. Nothing was started.`);
  }
}

/** What the engine does while it holds the run: docs/engine.md. */
export interface RunHooks<T> {
  /** Once no other run can begin, before the ticket is opened. What it throws, `duringRun` throws, and opens nothing. */
  begin?: () => void | Promise<void>;
  /** With how the run ended, the check after it included, while still no other run can begin. */
  end?: (ended: { value: T; error?: undefined } | { error: Error }) => void;
}

/**
 * Opens the ticket, and lets `work` run Archon in its worktree. Until that has ended, there is no other run of the
 * ticket and no shell, so nothing but the steps of this run changes what the developer approved. Throws what
 * `openTicket` throws, also when the run itself left files that have to be approved, and a `TicketBusy` when another
 * run is active.
 */
export async function duringRun<T>(options: SandboxOptions, ticket: Ref, wanted: TicketWish, work: (worktree: Worktree) => Promise<T>, hooks: RunHooks<T> = {}): Promise<T> {
  // Before a lock is made for a ticket that is not recorded.
  findSandbox(options.store, ticket, 'work');
  const end = await activeOnly(options, ticket, 'work');
  try {
    await hooks.begin?.();
    let ended: { value: T; error?: undefined } | { error: Error };
    try {
      ended = { value: await openAndRun(options, ticket, wanted, work) };
    } catch (error) {
      ended = { error: error as Error };
    }
    hooks.end?.(ended);
    if (ended.error !== undefined) throw ended.error;
    return ended.value;
  } finally {
    end();
  }
}

async function openAndRun<T>(options: SandboxOptions, ticket: Ref, wanted: TicketWish, work: (worktree: Worktree) => Promise<T>): Promise<T> {
  const worktree = await openTicket(options, ticket, wanted);
  let failure: Error | undefined;
  let result: T | undefined;
  try {
    result = await work(worktree);
  } catch (error) {
    failure = error as Error;
  }
  const before = failure === undefined ? '' : `\n${failure.message}`;
  // Archon does not pass on why a step failed, so without this nobody would see what has to be approved.
  await exclusively(options, ticket, 'work', async () => {
    if (findWorktree(options.store, ticket) === undefined) return;
    assertUntouched(ticket, await settle(options, ticket, 'work'));
    await assertWorktree(options, ticket, `The run does not count as done. Its files stay in the worktree.${before}`);
  }).catch((error: Error) => {
    throw error instanceof NotApproved ? error : new Error(`${error.message}${before}`);
  });
  if (failure !== undefined) throw failure;
  return result as T;
}

/**
 * Returns the worktree of a ticket with its sandbox, and makes what is missing. Afterwards the sandbox is stopped, and
 * nothing in it runs. Every run begins with this call, because it also finishes or undoes what was interrupted. Throws
 * a `NotApproved`, and starts no sandbox, when the repo has files that the developer has to approve first.
 */
export async function openTicket(options: SandboxOptions, ticket: Ref, wanted: TicketWish): Promise<Worktree> {
  const { driver, store, layout } = options;
  const secrets = [...(wanted.secrets ?? [])];
  assertSecrets(secrets);
  return await exclusively(options, ticket, 'work', async () => {
    await driver.assertReady();
    // A folder that was replaced is made again below.
    await settle(options, ticket, 'work');
    const known = worktreesOf(store, ticket);
    const worktree = await ensureWorktree(options, ticket, wanted);
    // A new one was just fetched. For another one, the base branch can ask for other tools and sites by now: also for
    // one whose merge waited and was just undone.
    for (const { repo, base, state } of known) {
      if (['ready', 'merging', 'broken'].includes(state)) await Clone.use(layout, repo, options, clone => clone.fetch(base));
    }
    const refusals: NotApproved[] = [];
    for (const { repo, base, path } of worktreesOf(store, ticket)) {
      const clone = Clone.reader(layout, repo, options);
      const onBase = await missingOnBase({ layout, store, clone }, await clone.fetched(base));
      // Archon reads the `.archon/` of the first one alone, so that of a submodule has no effect and needs no approval.
      const missing = path === '' ? [...onBase, ...(await missingInWorktree({ layout, store, clone }, worktree.folder))] : onBase.filter(({ kind }) => kind === 'sandbox');
      if (missing.length > 0) refusals.push(new NotApproved({ repo, base, ...(path === '' && { ticket }) }, missing, 'Nothing was started.'));
    }
    if (refusals.length > 0) throw together(refusals);
    await inSandbox(options, placeOf(options, ticket), async () => {}, { secrets, withCodex: wanted.codex === true, checked: true });
    const { repo, base } = findWorktree(store, ticket)!;
    return { ...worktree, baseCommit: await Clone.reader(layout, repo, options).fetched(base) };
  });
}

/**
 * Stops the sandbox of the ticket, and merges the latest commit of the base branch into its branch. Throws a `NotApproved`
 * when the worktree then has files that the developer has to approve. The merge stays, so the tests have to run again.
 */
export async function updateTicket(options: SandboxOptions, ticket: Ref, author: Author, update: UpdateOptions = {}): Promise<UpdateResult> {
  return await exclusively(options, ticket, 'work', async () => {
    // A folder that was replaced is refused by the update itself.
    await settle(options, ticket, 'work');
    return await updateWithin(options, ticket, author, update);
  });
}

/**
 * The same, for a step that holds the worktree already with `withWork`: merges, and then checks the worktree's `.archon/`
 * against the approvals, also when a conflict was left in it.
 */
export async function updateWithin(options: SandboxOptions, ticket: Ref, author: Author, update: UpdateOptions = {}): Promise<UpdateResult> {
  const result = await updateWorktree(options, ticket, author, update);
  await assertWorktree(options, ticket, result.result === 'conflict' && result.waiting ? 'What was merged stays in the worktree until the next run undoes it.' : 'What was merged stays in the worktree.');
  return result;
}

/**
 * Stops the sandbox of the ticket, and takes one of its repos back to the latest commit of the base branch: `resetPart`,
 * for a pull request that was merged or closed while others are open. Doing it again gives the same.
 */
export async function resetTicketPart(options: SandboxOptions, ticket: Ref, path: string, how: { merged?: string | undefined } = {}): Promise<'reset' | 'kept'> {
  return await exclusively(options, ticket, 'work', async () => {
    await settle(options, ticket, 'work');
    return await resetPart(options, ticket, path, how);
  });
}

/**
 * Removes the sandbox of a ticket, and then its worktree with whatever was not pushed. Does nothing when
 * there is neither. Repeating it finishes what was interrupted.
 */
export async function endTicket(options: SandboxOptions, ticket: Ref): Promise<void> {
  await exclusively(options, ticket, 'work', async () => {
    await removeSandbox(options, ticket, 'work');
    await removeWorktree(options, ticket);
  });
}

/** The repo that a triage reads, or those it has to choose one of. A list of one is that repo. */
export type TriageWish =
  /** With `submodules`, the copy holds the latest base commit of each in its folder: docs/superprojects.md. */
  | { repo: string; base?: string | undefined; submodules?: readonly Submodule[] | undefined; repos?: undefined }
  | { repos: readonly string[]; repo?: undefined; base?: undefined; submodules?: undefined };

/** The copy of one of several repos. */
export interface TriageCopy {
  repo: string;
  /** Its folder, in the folder of the triage. */
  name: string;
  commit: string;
}

export interface Triage {
  /**
   * A copy of the base branch that nobody in the sandbox can write to. With several repos, the folder that holds a copy
   * of each, and nothing else.
   */
  folder: string;
  /** The commit of the copy. Missing with several repos. */
  commit?: string | undefined;
  /** The copies, when there are several. */
  copies?: TriageCopy[] | undefined;
  /** For a superproject with listed submodules: the repos whose code is in the copy, and the folders that are empty. */
  superproject?: ReposInput | undefined;
  /** The `WOZKA.md` files that could not be used, a line each. */
  leftOut?: string[] | undefined;
  /** The factory's input for the triage, beside the copy. Nobody in the sandbox can write to it. */
  input: string;
  /** Where the agent writes its answer, beside the copy. Empty when the triage begins. */
  answer: string;
}

/** The names of the folders beside a triage's copy, which its agent reaches as `../input` and `../answer`. */
export const TRIAGE_INPUT = 'input';
export const TRIAGE_ANSWER = 'answer';

/**
 * Makes a light sandbox for a triage, with a copy of the latest base branch, or of that of each repo when there are
 * several. It has no tools, no secrets, and reaches only Claude. One that is there for the same repos at the same
 * commits stays. Throws a `NotApproved` as `openTicket` does, for any of the repos, but not for a `.wozka/sandbox.yaml`
 * alone, which a triage does not use, nor for what a submodule has: nothing reads its `.archon/`. With the sandbox stopped, it empties the folder for the answer and lets `prepare`
 * write the input.
 */
export async function openTriage(options: SandboxOptions, ticket: Ref, wanted: TriageWish, prepare?: (triage: Triage) => void | Promise<void>): Promise<Triage> {
  const { driver, store, layout, onStep } = options;
  if ('secrets' in wanted) throw new Error('A triage gets no secrets. Nothing was started.');
  const places = placesOf(wanted);
  return await exclusively(options, ticket, 'triage', async () => {
    await driver.assertReady();
    await settle(options, ticket, 'triage');
    const sources: (TriageCopy & { base: string })[] = [];
    const refusals: NotApproved[] = [];
    for (const { repo, name } of places) {
      const { commit, base } = await fetchBase(layout, repo, options, wanted.base);
      // Archon reads the copy too. Nobody in the sandbox can write to that, so this is the only check.
      const missing = await missingOnBase({ layout, store, clone: Clone.reader(layout, repo, options) }, commit);
      if (missing.some(({ kind }) => kind === 'archon')) refusals.push(new NotApproved({ repo, base, named: wanted.base !== undefined }, missing, 'Nothing was started.'));
      sources.push({ repo, name, commit, base });
    }
    // Every repo is checked first, so that the developer can approve them all at once.
    const [refusal, ...others] = refusals;
    if (refusal !== undefined) throw Object.assign(refusal, others.length > 0 && { others });
    const known = findSandbox(store, ticket, 'triage');
    // Triage has no worktree, so where the submodules belong is read again each time.
    const { submodules = [] } = wanted;
    const listed = submodules.length === 0 ? undefined : await placesOfSubmodules(Clone.reader(layout, sources[0]!.repo, options), sources[0]!.commit, submodules.map(({ repo }) => repo));
    const inner: { repo: string; path: string; readOnly: boolean; commit: string }[] = [];
    for (const { repo, path } of listed?.places ?? []) {
      inner.push({ repo, path, readOnly: submodules.find(one => one.repo === repo)!.readOnly, commit: (await fetchBase(layout, repo, options)).commit });
    }
    // The repos too: a fork can have the same commit.
    const commits = [...sources.map(({ repo, commit }) => `${repo.toLowerCase()}@${commit}`), ...inner.map(({ repo, commit, path }) => `${repo.toLowerCase()}@${commit}:${path}`)].join(' ');
    // A sandbox of a version before triage had no input and named its other folder `empty`: it is made again.
    const whole = (name: string) => [copyFolder(layout, name), ...[...sources.map(({ name }) => name), ...inner.map(({ path }) => path)].map(within => join(copyFolder(layout, name), within)), inputFolder(layout, name), answerFolder(layout, name)].every(existsSync);
    if (known === undefined || known.commit !== commits || known.state !== 'ready' || !whole(known.name)) {
      await removeSandbox(options, ticket, 'triage');
      const name = newName(layout);
      recordSandbox(store, ticket, { kind: 'triage', name, tools: '', secrets: [], codex: false });
      onStep?.('sandbox recorded');
      if (sources.length > 1) mkdirSync(copyFolder(layout, name), { recursive: true, mode: 0o700 });
      for (const source of sources) await Clone.use(layout, source.repo, options, clone => copyCommit(clone, source.commit, join(copyFolder(layout, name), source.name)));
      for (const { repo, path, commit } of inner) await Clone.use(layout, repo, options, clone => copyCommit(clone, commit, join(copyFolder(layout, name), path), join(copies(layout), name, 'index')));
      changeSandbox(store, ticket, 'triage', { commit: commits });
      onStep?.('copy made');
    }
    const place = placeOfTriage(options, ticket)!;
    await inSandbox(options, place, async () => {}, { checked: true });
    // Stopped by now: nothing in the sandbox sees the folders change.
    const name = findSandbox(store, ticket, 'triage')!.name;
    const triage: Triage = {
      folder: place.folder, ...(sources.length === 1 ? { commit: sources[0]!.commit } : { copies: sources.map(({ repo, name, commit }) => ({ repo, name, commit })) }),
      ...(listed !== undefined && { superproject: reposInput([{ repo: sources[0]!.repo, path: '', readOnly: false }, ...inner], listed.empty) }),
      input: realpathSync(inputFolder(layout, name)), answer: realpathSync(answerFolder(layout, name)),
    };
    await emptyFolderAt(triage.answer);
    await emptyFolderAt(triage.input);
    const read = [...sources.map(({ repo, commit, name }) => ({ repo, commit, path: name })), ...inner.filter(({ readOnly }) => !readOnly).map(({ repo, commit, path }) => ({ repo, commit, path, submodule: true }))];
    const leftOut = await writeTriageInstructions(options, read, triage.input);
    if (leftOut.length > 0) triage.leftOut = leftOut;
    await prepare?.(triage);
    return triage;
  });
}

/**
 * The repos of a triage, each with the folder of its copy: the folder of the triage itself for the only one, and
 * `<owner>--<name>` in it for each of several, in lower case, as macOS sees no difference.
 */
function placesOf(wanted: TriageWish): { repo: string; name: string }[] {
  const repos = (wanted.repos ?? [wanted.repo]).map(checkedRepo);
  if (repos.length === 0) throw new Error('A triage needs a repo to read. Nothing was started.');
  if (repos.length === 1) return [{ repo: repos[0]!, name: '' }];
  // In this order the copy of `acme/api` is complete before that of `acme/api.index`, whose name its index has meanwhile.
  const places = repos.map(repo => ({ repo, name: repo.toLowerCase().split('/').slice(1).join('--') })).sort((one, other) => (one.name < other.name ? -1 : 1));
  const twice = places.find(({ name }, index) => places[index + 1]?.name === name);
  if (twice !== undefined) throw new Error(`Two repos of the triage would have the same folder ${twice.name}. Nothing was started.`);
  return places;
}

/**
 * Holds a triage run, as `duringRun` holds a run for work: with the ticket's triage lock, `begin` once no other triage
 * of it can begin, then `openTriage` (which throws `NotApproved` before `work` starts), `work`, and `end`. After `work`
 * the triage sandbox is stopped, and then `stopped` reads the answer: nothing in the sandbox changes it meanwhile. Throws a `TicketBusy` when a
 * triage or a run for work of the ticket is active.
 */
export async function duringTriage<T>(
  options: SandboxOptions,
  ticket: Ref,
  wanted: TriageWish,
  prepare: ((triage: Triage) => void | Promise<void>) | undefined,
  work: (triage: Triage) => Promise<T>,
  hooks: RunHooks<T> & { stopped?: (triage: Triage) => Promise<void> } = {}
): Promise<T> {
  findSandbox(options.store, ticket, 'triage');
  const end = await activeOnly(options, ticket, 'triage');
  try {
    await hooks.begin?.();
    let ended: { value: T; error?: undefined } | { error: Error };
    try {
      const triage = await openTriage(options, ticket, wanted, prepare);
      let value: T;
      try {
        value = await work(triage);
      } finally {
        await exclusively(options, ticket, 'triage', () => settle(options, ticket, 'triage'));
      }
      await hooks.stopped?.(triage);
      ended = { value };
    } catch (error) {
      ended = { error: error as Error };
    }
    hooks.end?.(ended);
    if (ended.error !== undefined) throw ended.error;
    return ended.value;
  } finally {
    end();
  }
}

/**
 * Takes the `active` lock of `kind` for a run, and checks the other kind after that: of two starts at the same moment,
 * at least one sees the other, so a ticket never has a triage and a run for work at once. Throws a `TicketBusy`.
 */
async function activeOnly({ layout }: Pick<SandboxOptions, 'layout'>, ticket: Ref, kind: SandboxKind): Promise<() => void> {
  const end = await new SandboxLocks(layout, ticket, kind).tryRun();
  if (end === undefined) throw new TicketBusy(ticket);
  if (await new SandboxLocks(layout, ticket, kind === 'work' ? 'triage' : 'work').isActive()) {
    end();
    throw new TicketBusy(ticket);
  }
  return end;
}

/** The copy of the ticket's triage, or the folder with its copies, when it has one. */
export function triageCopyOf(options: Pick<SandboxOptions, 'layout' | 'store'>, ticket: Ref): string | undefined {
  return placeOfTriage(options, ticket)?.folder;
}

/** Removes what is in a folder, and keeps the folder, which a sandbox may have mounted. Follows no link. */
async function emptyFolderAt(folder: string): Promise<void> {
  for (const entry of readdirSync(folder)) await deleteFolder(join(folder, entry));
}

/** Removes the light sandbox of a ticket and its copy. Does nothing when there is none. */
export async function endTriage(options: SandboxOptions, ticket: Ref): Promise<void> {
  await exclusively(options, ticket, 'triage', () => removeSandbox(options, ticket, 'triage'));
}

/** The ticket that is worked on or triaged in a folder, by its full path without links. Undefined for any other folder. */
export function findPlace(options: Pick<SandboxOptions, 'layout' | 'store'>, folder: string): Place | undefined {
  const { layout, store } = options;
  const open = (ticket: Ref) => (findTicket(store, ticket)?.stage ?? 'ended') !== 'ended';
  const within = (parent: string) => (existsSync(parent) && folder.startsWith(`${realpathSync(parent)}/`) ? folder.slice(realpathSync(parent).length + 1) : undefined);
  const name = within(layout.worktrees);
  if (name !== undefined) {
    const ticket = ticketIn(store, name);
    if (ticket !== undefined && open(ticket)) return placeOf(options, ticket);
  }
  const copy = within(copies(layout));
  const triage = copy === undefined ? undefined : allSandboxes(store).find(({ record }) => record.kind === 'triage' && copy === join(record.name, copyWithin(record.name)));
  return triage !== undefined && open(triage.ticket) ? placeOfTriage(options, triage.ticket) : undefined;
}

/**
 * Starts the sandbox of a ticket and tests it, lets `work` use it, stops it and checks the `.git` file. Waits for
 * another step, or throws a `BusyError` after `waitMs`, and closes an open shell. Throws when an agent changed the
 * file: that sandbox is then removed. Throws a `NotApproved` when the worktree then has files that the developer has
 * to approve, because Archon can read them again in the same run. The sandbox and the files stay. With `codex`, the sandbox
 * reaches the provider of Codex for that sign-in in the place of Claude's.
 */
export async function useSandbox<T>(
  options: SandboxOptions,
  place: Place,
  work: (sandbox: OpenSandbox) => Promise<T>,
  { waitMs, say, codex }: { waitMs?: number | undefined; say?: ((line: string) => void) | undefined; codex?: CodexSignIn | undefined } = {}
): Promise<T> {
  const use = async () => {
    await options.driver.assertReady(codex);
    // Before anything is swapped or made: a step for Codex that the check of the workflow did not see, or not for this run.
    if (codex !== undefined && findSandbox(options.store, place.ticket, place.kind)?.codex !== true) {
      throw new Error("The sandbox of this ticket was made without Codex, so the step was not run. Name `provider: codex` in the step: a `model` alone does not tell the factory");
    }
    // The files are right again. A folder is not, and nothing may start in it.
    const { replaced } = await settle(options, place.ticket, place.kind, { say });
    if (replaced !== undefined) throw replaced;
    // Before every step: the one before could write there. Before the swap, so that a failure leaves nothing swapped.
    if (place.kind === 'work') await writeInstructions(options, place.ticket, place.folder);
    // On a pull request ticket, the agent reads the base branch's instruction files: docs/sandboxes.md.
    const swapped = place.kind === 'work' ? await swapInstructions(options, place.ticket) : undefined;
    if (swapped !== undefined) options.onStep?.('instructions swapped');
    return await inSandbox(options, place, work, { checked: true, swapped, say, codex });
  };
  return await exclusively(options, place.ticket, place.kind, use, waitMs);
}

/** The same for a shell, which waits for nobody. Says who is in the way when there is somebody. What is not approved goes to `say`. */
export async function useForShell<T>(
  options: SandboxOptions,
  ticket: Ref,
  work: (sandbox: OpenSandbox, locks: SandboxLocks) => Promise<T>,
  say: (line: string) => void
): Promise<{ result: T } | Ahead | 'shell'> {
  const locks = new SandboxLocks(options.layout, ticket, 'work');
  const unlock = await locks.tryShell();
  if (typeof unlock === 'string') return unlock;
  try {
    const { replaced } = await settle(options, ticket, 'work');
    if (replaced !== undefined) throw replaced;
    // No run is active, and the next one begins with a check.
    return { result: await inSandbox(options, placeOf(options, ticket), sandbox => work(sandbox, locks), { onMissing: ({ message }) => say(message) }) };
  } finally {
    unlock();
  }
}

/**
 * Lets `read` look at the worktree of a ticket while nothing runs in its sandbox and no run of it is active. Waits for
 * nobody. Says who is in the way when there is somebody.
 */
export async function whileIdle<T>(
  options: SandboxOptions,
  ticket: Ref,
  read: (worktree: { repo: string; base: string; folder: string }) => Promise<T>
): Promise<{ result: T } | Ahead | 'shell'> {
  const unlock = await new SandboxLocks(options.layout, ticket, 'work').tryIdle();
  if (typeof unlock === 'string') return unlock;
  try {
    const { folder, work } = placeOf(options, ticket);
    assertUntouched(ticket, await settle(options, ticket, 'work'));
    return { result: await read({ repo: work!.repo, base: work!.base, folder }) };
  } finally {
    unlock();
  }
}

/** A ticket's worktree while nobody else uses it. */
export interface Work {
  folder: string;
  repo: string;
  base: string;
  branch: string;
  /** All repos of the ticket, the first one included: it has the path ''. One for a ticket without submodules. */
  parts: WorkPart[];
  /** What was passed into its sandbox. */
  secrets: readonly SecretName[];
}

/**
 * Lets a step on this machine use the worktree of a ticket while nothing runs in its sandbox. Waits for another step, or
 * throws a `BusyError` after `waitMs`, and closes an open shell. Does not look for an active run, because the step can be
 * part of one. Throws a `NotApproved` when the worktree has files that the developer has to approve.
 */
export async function withWork<T>(options: SandboxOptions, ticket: Ref, work: (place: Work) => Promise<T>, { waitMs }: { waitMs?: number | undefined } = {}): Promise<T> {
  return await exclusively(options, ticket, 'work', async () => {
    if ((findTicket(options.store, ticket)?.stage ?? 'ended') === 'ended') throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} has ended`);
    const { folder, work: place } = placeOf(options, ticket);
    assertUntouched(ticket, await settle(options, ticket, 'work'));
    await assertWorktree(options, ticket, 'Nothing was committed, pushed or posted.');
    return await work({ folder, ...place!, secrets: findSandbox(options.store, ticket, 'work')?.secrets ?? [] });
  }, waitMs);
}

/** What the sweeper did, and what it could not do, in words for the developer. */
export interface Swept {
  done: string[];
  failed: string[];
}

/**
 * Removes the sandboxes and copies of this factory that belong to no open ticket, and stops those that nobody uses.
 * Leaves alone what a step or a shell uses, and every sandbox of others. One failure does not stop the rest.
 */
export async function sweep(options: SandboxOptions): Promise<Swept> {
  const { driver, store, layout, onStep } = options;
  const swept: Swept = { done: [], failed: [] };
  const attempt = async (work: () => Promise<string | undefined>) => {
    try {
      const done = await work();
      if (done !== undefined) swept.done.push(done);
    } catch (error) {
      swept.failed.push((error as Error).message);
    }
  };
  // The list comes first: a sandbox is recorded before it is made, so one without a record is a leftover.
  const found = (await driver.list()).filter(({ name }) => isOwnName(layout, name));
  const records = allSandboxes(store);
  for (const { name } of found) {
    if (records.some(({ record }) => record.name === name)) continue;
    await attempt(async () => {
      await driver.remove(name);
      return `Removed the sandbox ${name}, which belongs to no ticket`;
    });
  }
  for (const { ticket, record } of records) {
    const { kind, name } = record;
    const of = `the sandbox ${name} of ticket ${ticket.key} of ${ticket.tracker}`;
    const unlock = new SandboxLocks(layout, ticket, kind).tryTake();
    if (unlock === undefined) continue;
    await attempt(async () => {
      try {
        // Another process can have replaced it since it was listed.
        if (findSandbox(store, ticket, kind)?.name !== name) return undefined;
        const box = found.find(box => box.name === name);
        if (findTicket(store, ticket)?.stage === 'ended') {
          await removeSandbox(options, ticket, kind);
          return `Removed ${of}, which has ended`;
        }
        if (box === undefined) {
          // The record stays with the names of the secrets, and the next step makes another sandbox.
          if (record.state === 'ready') changeSandbox(store, ticket, kind, { state: 'making' });
          return undefined;
        }
        if (record.state === 'making') {
          await driver.remove(name);
          return `Removed ${of}, which was not complete`;
        }
        if (!box.running) return undefined;
        const { files, replaced } = await settle(options, ticket, kind);
        if (replaced !== undefined) return `Stopped and removed ${of}. ${replaced.message}`;
        return `Stopped ${of}${files.length === 0 ? '' : `, restored the ${files.map(visibleName).join(' and ')} file an agent had changed, and removed the sandbox`}`;
      } finally {
        unlock();
      }
    });
  }
  const copied = existsSync(copies(layout)) ? readdirSync(copies(layout)).filter(name => isOwnName(layout, name)) : [];
  for (const name of copied) {
    if (allSandboxes(store).some(({ record }) => record.name === name)) continue;
    await attempt(async () => {
      await deleteFolder(join(copies(layout), name));
      return `Removed the copy ${name} of a triage`;
    });
  }
  onStep?.('.git file checked');
  return swept;
}

const copies = (layout: Layout): string => join(layout.sandboxes, 'triage');
// sbx needs a folder that programs can write to: a triage's agent writes its answer there.
// The last part of the sandbox's name is in it too: Archon names its project after this folder, and refuses one of two
// triages that start at the same moment when both have the same name.
const copyWithin = (name: string): string => `code-${name.slice(name.lastIndexOf('-') + 1)}`;
const copyFolder = (layout: Layout, name: string): string => join(copies(layout), name, copyWithin(name));
const answerFolder = (layout: Layout, name: string): string => join(copies(layout), name, TRIAGE_ANSWER);
const inputFolder = (layout: Layout, name: string): string => join(copies(layout), name, TRIAGE_INPUT);

/** The start of the names of this factory's sandboxes. It knows them by that also when its state store is lost. */
export function prefixOf({ home }: Layout): string {
  const path = existsSync(home) ? realpathSync(home) : home;
  return `wozka-${createHash('sha256').update(path).digest('hex').slice(0, 8)}-`;
}
const newName = (layout: Layout): string => `${prefixOf(layout)}${randomBytes(6).toString('hex')}`;
const isOwnName = (layout: Layout, name: string): boolean => name.startsWith(prefixOf(layout)) && /^[0-9a-f]{12}$/.test(name.slice(prefixOf(layout).length));

async function exclusively<T>(options: SandboxOptions, ticket: Ref, kind: SandboxKind, work: () => Promise<T>, waitMs?: number): Promise<T> {
  const { layout, store, driver, signal } = options;
  // Before a lock is made for a ticket that is not recorded.
  findSandbox(store, ticket, kind);
  const unlock = await new SandboxLocks(layout, ticket, kind).take(async () => {
    const name = findSandbox(store, ticket, kind)?.name;
    if (name !== undefined) await driver.stop(name);
  }, signal, waitMs);
  try {
    return await work();
  } finally {
    unlock();
  }
}

function placeOf({ layout, store }: Pick<SandboxOptions, 'layout' | 'store'>, ticket: Ref): Place {
  const known = findWorktree(store, ticket);
  if (known === undefined) throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} has no worktree`);
  const { repo, base, branch } = known;
  const all = worktreesOf(store, ticket);
  // One where a merge waits for its commit is complete: an agent resolves it, and the next run undoes what is left.
  const other = all.find(({ state }) => state !== 'ready' && state !== 'merging');
  if (other !== undefined) throw notComplete(ticket, other);
  const folder = realpathSync(join(layout.worktrees, known.folder));
  // Without looking for links in the path of a submodule: `settle` does, and refuses one.
  const parts = all.map(({ repo, path, branch, base, readOnly }): WorkPart => ({ repo, path, folder: join(folder, path), branch, base, readOnly }));
  return { ticket, kind: 'work', folder, work: { repo, base, branch, parts } };
}

function placeOfTriage({ layout, store }: Pick<SandboxOptions, 'layout' | 'store'>, ticket: Ref): Place | undefined {
  const record = findSandbox(store, ticket, 'triage');
  if (record === undefined || !existsSync(copyFolder(layout, record.name))) return undefined;
  return { ticket, kind: 'triage', folder: realpathSync(copyFolder(layout, record.name)) };
}

/** What a program in the sandbox did to the worktrees of a ticket that only the factory may do. */
interface Touched {
  /** The `.git` files that were not as the factory wrote them, by their names in the ticket's folder. They were restored. */
  files: string[];
  /** A submodule's folder was no folder any more. The next run makes it again, and until then no step can use the ticket. */
  replaced?: Error | undefined;
}

/**
 * Stops the sandbox, and checks the folder of each worktree and its `.git` file, before anything on this machine uses them.
 * Goes through all of them, whatever it finds in one. When a program had changed something, its sandbox is removed. On a
 * pull request ticket, puts the branch's instruction files back too: after a step, and after a kill between the swap and
 * the restore. `swapped` is what the swap before the step left, so that what an agent changed is said with `say`.
 */
async function settle(options: SandboxOptions, ticket: Ref, kind: SandboxKind, { swapped, say }: Instructions = {}): Promise<Touched> {
  const { driver, store, layout, onStep } = options;
  const record = findSandbox(store, ticket, kind);
  if (record !== undefined) await driver.stop(record.name);
  onStep?.('sandbox stopped');
  if (kind === 'triage') return { files: [] };
  const files: string[] = [];
  let replaced: Error | undefined;
  for (const part of worktreesOf(store, ticket)) {
    const folder = join(layout.worktrees, part.folder);
    if (part.path !== '') {
      // Not made yet, or being removed: no sandbox has seen it, or none is left.
      if (part.state === 'creating' || part.state === 'removing') continue;
      const found = replacedFolder(options, ticket, part);
      replaced ??= found;
      if (found !== undefined) continue;
    }
    const data = existsSync(folder) ? Clone.reader(layout, part.repo).worktreeData(folder) : undefined;
    // The first was not made yet, or is being removed.
    if (data === undefined && part.path === '') return { files };
    if (data !== undefined && (await restoreGitFile(folder, gitFileFor(data), layout.tmp)) === 'restored') files.push(join(part.path, '.git'));
  }
  onStep?.('.git file checked');
  const { changed, restored } = await restoreInstructions(options, ticket, swapped);
  if (restored) onStep?.('instructions restored');
  if (changed.length > 0) {
    const names = changed.map(visibleName).join(', ');
    say?.(
      swapped === undefined
        ? `Ticket ${ticket.key} of ${ticket.tracker}: ${names} held what a step that did not end left in the worktree. The pull request's versions are back.`
        : `Ticket ${ticket.key} of ${ticket.tracker}: the agent changed ${names}. During a step these hold the base branch's instruction files, so the change was not kept, and the pull request's versions are back.`
    );
  }
  if (files.length === 0 && replaced === undefined) return { files };
  // Without a sandbox there is no program that did it.
  if (record === undefined) return { files: [], replaced };
  await driver.remove(record.name);
  changeSandbox(store, ticket, kind, { state: 'making' });
  return { files, replaced };
}

/** Why the folder of a submodule cannot be used, or undefined. Looks through no link. It is then recorded as `broken`. */
function replacedFolder(options: SandboxOptions, ticket: Ref, part: PartRecord): Error | undefined {
  // There can be a folder again since it was found: what is in it is not the ticket's.
  if (part.state === 'broken') return notComplete(ticket, part);
  try {
    existingFolder(options, ticket, part);
    return undefined;
  } catch (error) {
    if (error instanceof FolderReplaced) return error;
    throw error;
  }
}

async function removeSandbox({ driver, store, layout, onStep }: SandboxOptions, ticket: Ref, kind: SandboxKind): Promise<void> {
  const record = findSandbox(store, ticket, kind);
  if (record === undefined) return;
  await driver.remove(record.name);
  onStep?.('sandbox removed');
  if (kind === 'triage') await deleteFolder(join(copies(layout), record.name));
  forgetSandbox(store, ticket, kind);
  onStep?.('sandbox forgotten');
}

interface Instructions {
  swapped?: Swapped | undefined;
  say?: ((line: string) => void) | undefined;
}

/** Throws for what `settle` found when nobody saw during which step it was, for example because that step was killed. */
function assertUntouched(ticket: Ref, { files, replaced }: Touched): void {
  const at = `the worktree of ticket ${ticket.key} of ${ticket.tracker}`;
  const rest = 'It was restored, and the sandbox was removed. The other files in the worktree are as they were.';
  const said = files.map(name =>
    name === '.git'
      ? `The .git file in ${at} was changed, which only a program with root in its sandbox should be able to do. ${rest}`
      : `The file ${visibleName(name)} in ${at} was changed, which a program in its sandbox can do with root, or by putting another folder in the place of the submodule's. ${rest}`
  );
  if (replaced !== undefined) said.push(replaced.message);
  if (said.length > 0) throw new Error(said.join('\n'));
}

interface Start {
  /** The secrets from now on. By default those that the ticket has. */
  secrets?: readonly SecretName[];
  /** The sandbox has to have Codex. By default it has it when it had it before. */
  withCodex?: boolean;
  /** The sign-in, when it is Codex that works in it. By default it is Claude Code. */
  codex?: CodexSignIn | undefined;
  /** `assertReady` was already called. */
  checked?: boolean;
  /** Gets what the developer has to approve after `work`. Without it, that is thrown. */
  onMissing?: (refusal: NotApproved) => void;
  /** What the swap of instruction files left before the step, and where to say what an agent changed of them. */
  swapped?: Swapped | undefined;
  say?: ((line: string) => void) | undefined;
}

/** Expects both locks to be held and the sandbox to be settled. */
async function inSandbox<T>(options: SandboxOptions, place: Place, work: (sandbox: OpenSandbox) => Promise<T>, start: Start = {}): Promise<T> {
  const { driver } = options;
  const { ticket, kind, folder } = place;
  if (!start.checked) await driver.assertReady();
  let failure: Error | undefined;
  let result: T | undefined;
  try {
    result = await work(await open(options, place, start));
  } catch (error) {
    failure = error as Error;
  }
  const { files, replaced } = await settle(options, ticket, kind, { swapped: start.swapped, say: start.say }).catch((error: Error) => {
    throw failure === undefined ? error : new Error(`${failure.message}\n${error.message}`);
  });
  if (files.length > 0 || replaced !== undefined) {
    const said = files.map(name => {
      const how = name === '.git' ? 'used root to change' : "with root, or by putting another folder in the place of the submodule's, changed";
      return (
        `A program in the sandbox of ticket ${ticket.key} of ${ticket.tracker} ${how} ${join(folder, name)} on this machine. The file was restored ` +
        'before anything used it, and the sandbox was removed. The other files in the worktree are as they were.'
      );
    });
    throw new Error([...said, ...(replaced === undefined ? [] : [replaced.message]), ...(failure === undefined ? [] : [failure.message])].join('\n'));
  }
  if (place.work !== undefined) {
    const before = failure === undefined ? '' : `\n${failure.message}`;
    const refusal = await assertWorktree(options, ticket, start.onMissing === undefined ? `The step does not count as done. Its files stay in the worktree.${before}` : 'Until then, no run of this ticket starts.').catch((error: Error) => error);
    if (refusal instanceof NotApproved && start.onMissing !== undefined) start.onMissing(refusal);
    else if (refusal instanceof NotApproved) throw refusal;
    else if (refusal !== undefined) throw new Error(`${refusal.message}${before}`);
  }
  if (failure !== undefined) throw failure;
  return result as T;
}

/** Throws a `NotApproved` for what the developer has to approve in the worktree. Nothing may run in the sandbox meanwhile. */
async function assertWorktree(options: SandboxOptions, ticket: Ref, consequence: string): Promise<void> {
  const { layout, store } = options;
  const { repo, base, folder } = findWorktree(store, ticket)!;
  const clone = Clone.reader(layout, repo, options);
  refuse({ repo, base, ticket }, await missingInWorktree({ layout, store, clone }, join(layout.worktrees, folder)), consequence);
}

function refuse(subject: Subject, missing: readonly Missing[], consequence: string): void {
  if (missing.length > 0) throw new NotApproved(subject, missing, consequence);
}

/** Starts the sandbox with its list of sites in force. Makes it first when there is none that fits. */
async function open(options: SandboxOptions, place: Place, start: Start): Promise<OpenSandbox> {
  const { driver, store, layout, keychain = storedSecrets(credentialStore(layout)), signal, onStep } = options;
  const { ticket, kind, folder, work } = place;
  const before = findSandbox(store, ticket, kind);
  const secrets = [...(start.secrets ?? before?.secrets ?? [])];
  assertSecrets(secrets);
  const values = await valuesOf(secrets, keychain);
  const { needs, sites: approved } = work === undefined ? { needs: NOTHING, sites: [] } : await needsFor(options, work.parts, ticket);
  const provider = start.codex === undefined ? CLAUDE_PROVIDER : CODEX_PROVIDERS[start.codex];
  const sites = [...provider.sites, ...registriesOf(needs.presets), ...approved, ...sitesOf(secrets)];
  // A secret that sbx keeps for a sandbox goes with it, so without that secret there has to be another sandbox.
  const kept = secrets.flatMap(({ name, site }) => (site === undefined ? [] : [[name, site]]));
  // What hides the `.git` files of submodules is fixed when it is made.
  const paths = work !== undefined && work.parts.length > 1 ? [work.parts.map(({ path }) => path)] : [];
  const codex = kind === 'work' && (start.withCodex === true || before?.codex === true);
  const tools = kind === 'triage' ? '' : fingerprintOf(needs, [RECIPE, kept, ...paths, ...(codex ? [codexRecipe()] : [])]);

  const fits = before?.state === 'ready' && before.tools === tools && (await driver.list()).some(({ name }) => name === before.name);
  if (!fits) await make(options, place, { needs, sites, provider, tools, secrets, codex, before });
  else if (!Bun.deepEquals(before.secrets, secrets)) changeSandbox(store, ticket, kind, { secrets });
  const record = findSandbox(store, ticket, kind)!;
  const { name } = record;

  // A port of a killed shell would open again.
  await driver.closePorts(name);
  await driver.setSites(name, sites, signal, provider);
  const env: Record<string, string> = toolVariables(needs.tools);
  for (const { name: variable, site, value } of values) {
    env[variable] = site === undefined ? value : await driver.keepSecret(name, { name: variable, host: site, value });
  }
  await driver.assertClosed(name, sites, signal, provider);
  onStep?.('sandbox tested');

  if (work !== undefined) {
    const commit = await commitsOf(layout, work.parts);
    if (record.commit !== commit) {
      await saveOwnGit(options, name, work.parts);
      changeSandbox(store, ticket, kind, { commit });
    }
  }
  return { name, folder, record: findSandbox(store, ticket, kind)!, env };
}

const NOTHING: Needs = { presets: [], tools: [], wrappers: [] };

/** The last commit of the ticket's branch, or of that in each of its repos, as one text to compare. */
async function commitsOf(layout: Layout, parts: readonly WorkPart[]): Promise<string> {
  const commits: string[] = [];
  for (const { repo, branch } of parts) commits.push(await Clone.reader(layout, repo).commitOf(`refs/heads/${branch}`));
  return commits.length === 1 ? commits[0]! : parts.map(({ repo }, index) => `${repo.toLowerCase()}@${commits[index]}`).join(' ');
}

interface Making {
  needs: Needs;
  sites: readonly Site[];
  provider: Provider;
  tools: string;
  secrets: SecretName[];
  codex: boolean;
  before: SandboxRecord | undefined;
}

async function make(options: SandboxOptions, place: Place, { needs, sites, provider, tools, secrets, codex, before }: Making): Promise<void> {
  const { driver, store, layout, download, mise, signal, onStep } = options;
  const { ticket, kind, folder, work } = place;
  if (before !== undefined) await driver.remove(before.name);
  // A copy for a triage has the name of its sandbox, and there are files in it already.
  const name = kind === 'triage' ? before!.name : (options.sandboxName ?? newName(layout));
  const commit = before?.commit ?? '';
  recordSandbox(store, ticket, { kind, name, tools, secrets, codex });
  if (kind === 'triage') changeSandbox(store, ticket, kind, { commit });
  // Until Claude Code in the new one is asked. Archon gives a step up for good that gets no answer while another one works.
  if (before !== undefined) changeSandbox(store, ticket, kind, { plugins: before.plugins });
  onStep?.('sandbox recorded');
  if (work === undefined) {
    // What an agent of an earlier sandbox wrote there is not for the next one.
    for (const made of [answerFolder(layout, name), inputFolder(layout, name)]) {
      await deleteFolder(made);
      mkdirSync(made, { mode: 0o700 });
    }
    await driver.make({ name, folder: realpathSync(answerFolder(layout, name)), readOnly: [folder, realpathSync(inputFolder(layout, name))] }, signal);
  } else {
    await driver.make({ name, folder, gitFiles: work.parts.map(({ path }, index) => ({ path, file: hidingFile(layout, work.parts, index) })) }, signal);
  }
  onStep?.('sandbox made');
  try {
    if (needs.tools.length + needs.wrappers.length > 0) {
      await driver.setSites(name, installSites(needs.tools), signal);
      await installTools(name, needs, { driver, downloads: join(layout.sandboxes, 'downloads'), download, mise, signal });
    }
    if (codex) {
      await driver.setSites(name, CODEX_INSTALL_SITES, signal);
      await installCodex(name, { driver, codex: options.codex, signal }).catch((error: Error) => {
        // Or a later run without a step for Codex would fail for it too.
        changeSandbox(store, ticket, kind, { codex: false });
        throw error;
      });
    }
    onStep?.('tools installed');
    await driver.setSites(name, sites, signal, provider);
    onStep?.('sites set');
    if (work !== undefined) {
      const current = await commitsOf(layout, work.parts);
      await saveOwnGit(options, name, work.parts);
      changeSandbox(store, ticket, kind, { commit: current });
    }
    changeSandbox(store, ticket, kind, { state: 'ready' });
    onStep?.('sandbox ready');
  } catch (error) {
    await driver.remove(name).catch((left: Error) => {
      throw new Error(`${(error as Error).message}\n${left.message}`);
    });
    throw error;
  }
}

/** Where a sandbox has its own git repo for one of the worktrees. For a ticket with one repo, where it always was. */
const ownRepo = (parts: readonly WorkPart[], index: number): string => `${BOX_HOME}/.wozka/git${parts.length === 1 ? '' : `/${index}`}`;

/** The file that a sandbox sees in the place of a worktree's `.git`. It leads to a repo in the sandbox. */
function hidingFile({ sandboxes }: Layout, parts: readonly WorkPart[], index: number): string {
  mkdirSync(sandboxes, { recursive: true, mode: 0o700 });
  const [file, text] = [join(sandboxes, parts.length === 1 ? 'git-file' : `git-file-${index}`), `gitdir: ${ownRepo(parts, index)}\n`];
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return file;
  const next = `${file}.${randomBytes(6).toString('hex')}`;
  writeFileSync(next, text, { mode: 0o444 });
  renameSync(next, file);
  return file;
}

async function saveOwnGit({ driver, signal }: SandboxOptions, name: string, parts: readonly WorkPart[]): Promise<void> {
  const repos = parts.flatMap(({ folder }, index) => [ownRepo(parts, index), folder]);
  const { code, stderr, timedOut } = await driver.exec(name, ['bash', '-c', ownGit, 'bash', ...repos], { folder: BOX_HOME, timeoutMs: 10 * 60_000, signal });
  if (code !== 0) throw new Error(`The sandbox could not get a git repo of its own: ${timedOut ? 'it took too long' : shorten(stderr, 500)}`);
}
