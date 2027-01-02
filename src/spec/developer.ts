import type { Database } from 'bun:sqlite';
import { TERMINAL_KEY } from '../state/events.ts';
import type { Ref } from '../state/tickets.ts';
import { visibleName } from '../visible.ts';
import type { Clone } from '../worktree/clone.ts';
import { STORY_BUILD_WORKFLOW } from './input.ts';
import { isChangeName, recordDeveloperSpecIn, type SpecRecord } from './records.ts';

// A spec the developer wrote: docs/stories.md, design decisions 2 to 4 of developer-spec. Everything is decided from the
// factory's own git, never from a file of a worktree or the text of a pull request, and nothing of the branch is run.

/** The one folder of a repo that a commit of a spec and a push to a spec branch may change. */
export const SPEC_FOLDER = 'openspec/';
/** Where OpenSpec keeps its changes. */
export const CHANGES = 'openspec/changes';
/** The most that the files of a developer's change may hold together. The agents read it whole. */
export const SPEC_CAP = 1024 * 1024;

/** What the light check found: the change when there is exactly one, and what is missing, in fixed texts. */
export interface SpecCheck {
  change?: string | undefined;
  problems: string[];
}

/**
 * Whether the files a branch changes make a developer's spec: every one under `openspec/changes/`, or under `openspec/`
 * when the base branch has no `openspec/` yet, as a repo needs its setup in the same branch.
 */
export function isSpecChange(names: readonly string[], baseHasOpenSpec: boolean): boolean {
  const inside = baseHasOpenSpec ? `${CHANGES}/` : SPEC_FOLDER;
  return names.length > 0 && names.every(name => name.startsWith(inside));
}

/**
 * Whether the commit's changes against its merge base with `base` make a developer's spec, from the clone. Both commits
 * must be in it.
 */
export async function isSpecCommit(clone: Clone, base: string, commit: string): Promise<boolean> {
  const changed = await clone.git.text(['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', `${base}...${commit}`]);
  const names = changed.split('\0').filter(name => name !== '');
  const there = await clone.git.run(['cat-file', '-e', `${base}:openspec`], { accept: [0, 1, 128] });
  return isSpecChange(names, there.code === 0);
}

/** The entries directly under `openspec/changes/` of a commit, by name, with their kind in git. */
async function changesAt(clone: Clone, at: string): Promise<Map<string, string>> {
  const listed = await clone.git.text(['ls-tree', '-z', at, `${CHANGES}/`]);
  return new Map(
    listed
      .split('\0')
      .filter(Boolean)
      .map(line => {
        const [info = '', path = ''] = line.split('\t');
        return [path.slice(CHANGES.length + 1), info.split(' ')[1]!] as const;
      })
  );
}

/** What `commit` adds directly under `openspec/changes/` since `from`, `archive` left out, with each kind in git. */
async function addedChanges(clone: Clone, from: string, commit: string): Promise<[string, string][]> {
  const before = await changesAt(clone, from);
  return [...(await changesAt(clone, commit))].filter(([name]) => name !== 'archive' && !before.has(name));
}

/** A name from git as a comment or a line may show it: only a plain name, never anything else. */
const shown = (name: string): string => (isChangeName(name) ? `\`${name}\`` : 'a folder whose name is not plain');

/**
 * The OpenSpec change that the ticket's commits add: the one folder directly under `openspec/changes/` that is there in
 * `commit` and not where it branched from the latest base branch, `archive` left out. Its name is data, never run.
 * Throws, naming what is wrong, for none, several, or what is no change.
 */
export async function changeOf(clone: Clone, commit: string, base: string): Promise<string> {
  await clone.fetch(base);
  const from = (await clone.git.text(['merge-base', await clone.fetched(base), commit])).trim();
  const added = await addedChanges(clone, from, commit);
  const wrong = added.filter(([name, kind]) => kind !== 'tree' || !isChangeName(name));
  if (wrong.length > 0) {
    throw new Error(`Under ${CHANGES}/, the spec adds what is no OpenSpec change: ${wrong.map(([name]) => visibleName(name)).join(', ')}. Only a folder with a plain name is one. Nothing was pushed.`);
  }
  if (added.length !== 1) {
    const found = added.length === 0 ? 'none' : added.map(([name]) => name).join(', ');
    throw new Error(`The spec has to add exactly one OpenSpec change under ${CHANGES}/, and adds ${found}. Nothing was pushed.`);
  }
  return added[0]![0];
}

/**
 * Throws, naming the files, when one of the commits that a push to the spec branch would add to GitHub changes a file outside
 * `openspec/`, also when a later one takes it back: a commit that is there can be read and run. `have` are the commits that
 * GitHub has, whose own are not judged again. A merge is compared with each of its parents.
 */
export async function assertSpecCommits(clone: Clone, commit: string, have: readonly string[]): Promise<void> {
  const added = (await clone.git.text(['rev-list', '--reverse', commit, '--not', ...have])).split('\n').filter(line => line !== '');
  const outside: string[] = [];
  for (const one of added) {
    const names = (await clone.git.text(['diff-tree', '-r', '-m', '--no-renames', '--name-only', '--no-commit-id', '-z', '--root', one])).split('\0');
    for (const name of new Set(names.filter(name => name !== '' && !name.startsWith(SPEC_FOLDER)))) outside.push(`  ${visibleName(name)} (in commit ${one.slice(0, 7)})`);
  }
  if (outside.length > 0) throw new Error(`A spec branch holds only the spec, but commits that are not on GitHub yet change files outside ${SPEC_FOLDER}, so nothing was pushed:\n${outside.join('\n')}\nA later commit that takes them back is not enough. The commits themselves have to go from the ticket's branch.`);
}

/**
 * The light check of a developer's spec, on the factory's clone only: design decision 4 of developer-spec. `base` and
 * `commit` must be in the clone. Exactly one change folder with a plain name is added under `openspec/changes/`, no other
 * change is touched, and the change holds `proposal.md` and `tasks.md` with an open task, no link or submodule, and at most
 * `SPEC_CAP` in all. What is wrong comes back as fixed texts, with names from git only when they are plain. Without
 * `openTask`, for a handoff after a failed build, `tasks.md` need not have an open task.
 */
export async function checkSpec(clone: Clone, base: string, commit: string, { openTask = true }: { openTask?: boolean } = {}): Promise<SpecCheck> {
  const from = (await clone.git.text(['merge-base', base, commit])).trim();
  const added = await addedChanges(clone, from, commit);
  const problems: string[] = [];
  const odd = added.filter(([name, kind]) => kind !== 'tree' || !isChangeName(name));
  for (const [name] of odd) {
    problems.push(isChangeName(name) ? `${shown(name)} under \`${CHANGES}/\` is no folder.` : `The branch adds a folder whose name is not plain under \`${CHANGES}/\`. A change's name has letters, digits, \`-\`, \`_\` and \`.\`, and starts with a letter or a digit.`);
  }
  const changes = added.filter(entry => !odd.includes(entry)).map(([name]) => name);
  if (changes.length === 0 && odd.length === 0) problems.push(`The branch adds no change under \`${CHANGES}/\`.`);
  if (changes.length > 1) problems.push(`The branch adds ${changes.length} changes: ${changes.map(shown).join(', ')}. A spec is exactly one change.`);
  if (changes.length !== 1 || odd.length > 0) return { problems };
  const change = changes[0]!;
  const folder = `${CHANGES}/${change}`;

  // Every other change, `archive` included, stays as the base branch has it.
  const touched = (await clone.git.text(['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', from, commit, '--', `${CHANGES}/`]))
    .split('\0')
    .filter(name => name !== '')
    .map(name => name.slice(CHANGES.length + 1).split('/')[0]!)
    .filter(name => name !== change);
  const others = [...new Set(touched)];
  if (others.length > 0) problems.push(`The branch also changes ${others.length === 1 ? 'another change' : 'other changes'}: ${others.map(shown).join(', ')}. A spec changes only its own.`);

  // `-l` gives sizes; a link's target and a submodule's content are never read.
  const files = (await clone.git.text(['ls-tree', '-r', '-l', '-z', commit, '--', `${folder}/`]))
    .split('\0')
    .flatMap(line => {
      const [, mode, size, path] = /^(\d+) \w+ [0-9a-f]+ +(-|\d+)\t([\s\S]+)$/.exec(line) ?? [];
      return mode === undefined ? [] : [{ mode, size: size === '-' ? 0 : Number(size), name: path!.slice(folder.length + 1) }];
    });
  const name = (file: string) => (file.split('/').every(part => isChangeName(part)) ? `\`${file}\`` : 'a file whose name is not plain');
  for (const file of files.filter(({ mode }) => mode === '120000')) problems.push(`${name(file.name)} is a link. A spec holds only files.`);
  for (const file of files.filter(({ mode }) => mode === '160000')) problems.push(`${name(file.name)} is a submodule. A spec holds only files.`);
  const total = files.reduce((sum, { size }) => sum + size, 0);
  const big = total > SPEC_CAP;
  if (big) problems.push(`The change holds ${(total / SPEC_CAP).toFixed(1)} MB, over the cap of 1 MB.`);
  const plain = (file: string) => files.some(({ mode, name }) => name === file && (mode === '100644' || mode === '100755'));
  if (!plain('proposal.md')) problems.push('The change has no `proposal.md`.');
  if (!plain('tasks.md')) problems.push('The change has no `tasks.md`.');
  else if (openTask && !big) {
    const tasks = await clone.git.text(['cat-file', 'blob', `${commit}:${folder}/tasks.md`]);
    if (!/^\s*[-*] \[ \]/m.test(tasks)) problems.push('The change has no open task: `tasks.md` has no line `- [ ]`.');
  }
  return { change, problems };
}

/**
 * Records a developer's spec at the start of its build, in the transaction that admits the run: design decision 3 of
 * developer-spec. Its branch is never the factory's. With `again`, a handoff from the terminal after a failed build moves
 * the commit of the open record.
 */
export function beginDeveloperSpecIn(
  db: Database,
  ticket: Ref,
  spec: { repo: string; branch: string; commit: string; change: string; thread?: string | undefined; sourceRef?: string | undefined },
  { again = false }: { again?: boolean } = {}
): SpecRecord {
  return recordDeveloperSpecIn(db, ticket, { ...spec, then: STORY_BUILD_WORKFLOW }, { again });
}

/** Whether the ticket's spec is a developer's. */
export const isDeveloperSpec = (record: SpecRecord | undefined): boolean => record?.byDeveloper === true;

/** Whether the ticket's spec is a developer's from the terminal: one with no spec pull request. */
export const isTerminalSpec = (record: SpecRecord | undefined): boolean => record?.byDeveloper === true && record.thread === undefined;

/** Whether the ticket is a spec from the terminal, by its key `spec-<name>`, which no issue or pull request can have. */
export const isTerminalTicket = ({ key }: Ref): boolean => TERMINAL_KEY.test(key) && !key.includes('..');

/** The key of the ticket of a spec from the terminal. */
export const terminalKey = (name: string): string => `spec-${name}`;
