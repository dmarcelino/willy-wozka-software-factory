import type { FolderEntry, GitHub } from '../github/api.ts';
import { OTHER_CI } from './files.ts';
import { environmentsOf, type Finding, judge, type WorkflowFile } from './judge.ts';

// Reads the workflows of a repo's default branch with the repo's token, and has them judged: design decision 4 of
// gate-ci-secrets. A look that finds nothing changed costs three calls, of which two are conditional.

/** What a look at a repo found, and what the next one needs. */
export interface Look {
  base: string;
  /** The jobs that would give secrets to code nobody read. Empty: runs can start. */
  findings: Finding[];
  /** The environments of `findings` that GitHub did not show. */
  hidden: string[];
  /** The files of other CI systems. */
  others: string[];
  root: { etag?: string | undefined; entries: FolderEntry[] };
  workflows: { etag?: string | undefined; files: WorkflowFile[] };
  /** The texts of the files by the hash of their content. */
  texts: ReadonlyMap<string, string | undefined>;
}

/** Where GitHub takes workflows from. */
export const WORKFLOWS = '.github/workflows';
const MAX_SIZE = 1_000_000;
/** GitHub names no more entries of one folder, and does not say that there are more. */
const MAX_ENTRIES = 1_000;

/** Throws when GitHub gives no answer or refuses one: then nothing is known of the repo. */
export async function look(gitHub: GitHub, repo: string, last?: Look): Promise<Look> {
  const base = await gitHub.defaultBranch();
  const before = last?.base === base ? last : undefined;
  const top = await gitHub.folder('', base, before?.root.etag);
  // An empty repo has no root, and nothing to run.
  const root = top.modified ? { etag: top.etag, entries: listOf(top.entries) } : before!.root;
  const others = top.modified ? await othersIn(gitHub, base, root.entries) : before!.others;
  const texts = new Map(before?.texts);
  const workflows = await workflowsOf(gitHub, base, root.entries, texts, before?.workflows);

  const known = { base, defaultBranch: base, repo: repo.slice(repo.indexOf('/') + 1) };
  let findings = judge(workflows.files, { ...known, reviewed: new Set() });
  const hidden: string[] = [];
  // Asked for at each look: the rules of an environment are in no file.
  if (findings.length > 0) {
    const reviewed = new Set<string>();
    for (const name of environmentsOf(workflows.files)) {
      const found = await gitHub.environmentWaits(name);
      if (found === 'waits') reviewed.add(name.toLowerCase());
      if (found === 'hidden') hidden.push(name);
    }
    if (reviewed.size > 0) findings = judge(workflows.files, { ...known, reviewed });
  }
  const named = new Set(findings.map(finding => ('job' in finding ? finding.environment?.toLowerCase() : undefined)));
  return { base, findings, hidden: hidden.filter(name => named.has(name.toLowerCase())), others, root, workflows, texts };
}

const listOf = (entries: FolderEntry[] | 'none' | 'other'): FolderEntry[] => (Array.isArray(entries) ? entries : []);

async function workflowsOf(gitHub: GitHub, base: string, root: readonly FolderEntry[], texts: Map<string, string | undefined>, before: Look['workflows'] | undefined): Promise<Look['workflows']> {
  const above = root.find(({ name }) => name === '.github');
  if (above === undefined && root.length < MAX_ENTRIES) return { files: [] };
  if (above?.type === 'symlink') return { files: [LINKED] };
  const found = await gitHub.folder(WORKFLOWS, base, before?.etag);
  if (!found.modified) return before!;
  if (Array.isArray(found.entries) && found.entries.length >= MAX_ENTRIES) return { files: [{ name: `${WORKFLOWS}/`, problem: 'it holds more files than GitHub names' }] };
  const kept = new Set<string>();
  const files = await filesIn(found.entries, async sha => {
    if (!texts.has(sha)) texts.set(sha, await gitHub.fileText(sha));
    kept.add(sha);
    return texts.get(sha);
  });
  for (const sha of texts.keys()) if (!kept.has(sha)) texts.delete(sha);
  return Array.isArray(found.entries) ? { etag: found.etag, files } : { files };
}

/** What stands for the workflows when `.github` is a link. */
export const LINKED: WorkflowFile = { name: '.github', problem: 'it is a link' };

/**
 * The workflows of the folder for them, from GitHub or from a commit in the factory's clone: src/ci/at-push.ts. `textOf` gives
 * the content by its hash, and undefined for one that is no text in UTF-8.
 */
export async function filesIn(entries: readonly FolderEntry[] | 'none' | 'other', textOf: (sha: string) => Promise<string | undefined>): Promise<WorkflowFile[]> {
  if (entries === 'none') return [];
  if (entries === 'other') return [{ name: WORKFLOWS, problem: 'it is no folder' }];
  const files: WorkflowFile[] = [];
  for (const { name, type, size, sha } of entries) {
    if (!/\.ya?ml$/i.test(name)) continue;
    if (type !== 'file') files.push({ name, problem: 'it is no file' });
    else if (size > MAX_SIZE) files.push({ name, problem: 'it is larger than 1 MB' });
    else {
      const text = await textOf(sha);
      files.push(text === undefined ? { name, problem: 'it is no text in UTF-8' } : { name, text });
    }
  }
  return files;
}

/** The files of other CI systems that are there, with those in a folder of theirs by name. */
async function othersIn(gitHub: GitHub, base: string, root: readonly FolderEntry[]): Promise<string[]> {
  const found: string[] = [];
  const folders = new Map<string, FolderEntry[]>();
  for (const file of OTHER_CI.flatMap(({ files }) => files)) {
    // `inner`: empty for a folder of which each file counts.
    const [top, inner, ...deeper] = file.split('/');
    // What lies deeper, such as `.gitlab/ci/`, runs only when a file in the root names it.
    if (deeper.length > 0) continue;
    const entry = root.find(({ name, type }) => name.toLowerCase() === top!.toLowerCase() && (type === 'dir') === (inner !== undefined));
    if (entry === undefined) continue;
    if (inner === undefined) {
      found.push(entry.name);
      continue;
    }
    if (!folders.has(entry.name)) {
      const inside = await gitHub.folder(entry.name, base);
      folders.set(entry.name, inside.modified ? listOf(inside.entries) : []);
    }
    found.push(...folders.get(entry.name)!.filter(({ name }) => inner === '' || name.toLowerCase() === inner).map(({ name }) => `${entry.name}/${name}`));
  }
  return found;
}
