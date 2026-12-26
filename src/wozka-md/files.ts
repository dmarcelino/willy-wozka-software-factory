import { closeSync, constants, fstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Layout } from '../layout.ts';
import type { Store } from '../state/store.ts';
import type { Ref } from '../state/tickets.ts';
import { worktreesOf } from '../state/worktrees.ts';
import { visibleName } from '../visible.ts';
import { removeInputFile, writeInputFile } from '../work/input.ts';
import { Clone, type CloneOptions, FileUnusable } from '../worktree/clone.ts';
import { type Sections, sectionsOf } from './sections.ts';

// Where instructions for the factory come from, and how agents get them: docs/wozka-md.md. A repo's `WOZKA.md` files are
// read from the factory's own git, at a commit of the base branch, and never from a worktree.

export const WOZKA_MD = 'WOZKA.md';
/** What agents read, in `.wozka/in/` at work and in `../input/` in a triage. */
export const INSTRUCTIONS_FILE = 'instructions.json';
/** No `WOZKA.md` may be larger. */
export const WOZKA_MD_BYTES = 64 * 1024;
/** All that agents are given has at most this many characters. */
export const INSTRUCTIONS_CHARACTERS = 100_000;

/** One `WOZKA.md`, as agents get it. */
export interface Instruction extends Sections {
  /** `the developer`, or the repo, such as `github.com/acme/webshop`. */
  from: string;
  /** Where it applies, from the folder the agent starts in, and below: `.` for all. */
  folder: string;
}

export interface Instructions {
  /** From the one that counts least to the one that counts most. */
  instructions: Instruction[];
  /** What was left out, a line each. */
  notes: string[];
}

/**
 * A repo whose files count, at a commit of its base branch. `path` is its folder, `''` for the only one or the superproject.
 * The files of a submodule are those of a folder. Any other repo has a root of its own.
 */
export interface Source {
  repo: string;
  commit: string;
  path: string;
  submodule?: boolean | undefined;
}

export interface InstructionsOptions extends CloneOptions {
  layout: Pick<Layout, 'repos' | 'instructions' | 'credentials'>;
  store: Store;
}

export const DEVELOPER = 'the developer';

/** What may be read: where it is, and its text once it is needed. A text throws a `FileUnusable`. */
interface Candidate {
  from: string;
  folder: string;
  /** For the developer and the agent. */
  shown: string;
  read: () => Promise<string>;
  /** Whether it is in the root of a repo that is no submodule. */
  root: boolean;
}

const depthOf = (folder: string): number => (folder === '.' ? 0 : folder.split('/').length);
const byDepth = (one: Candidate, other: Candidate): number => depthOf(one.folder) - depthOf(other.folder) || (one.folder < other.folder ? -1 : one.folder > other.folder ? 1 : 0);

/**
 * The instructions of the developer and of these repos. The sections for triage are only there for a triage. A file that
 * cannot be used is left out with a note, and so is what is too much: the files deepest in the tree first. Throws when git
 * cannot say what a commit holds.
 */
export async function readInstructions(options: Omit<InstructionsOptions, 'store'>, sources: readonly Source[], audience: 'work' | 'triage'): Promise<Instructions> {
  const { layout } = options;
  const ofRepos: Candidate[] = [];
  for (const { repo, commit, path, submodule = false } of sources) {
    const files = await Clone.reader(layout, repo, options).files(commit);
    for (const name of files.names.keys()) {
      if (name !== WOZKA_MD && !name.endsWith(`/${WOZKA_MD}`)) continue;
      const full = path === '' ? name : `${path}/${name}`;
      ofRepos.push({
        from: repo, folder: full === WOZKA_MD ? '.' : full.slice(0, -WOZKA_MD.length - 1), shown: visibleName(full), root: name === WOZKA_MD && !submodule,
        read: async () => {
          // A name that is not UTF-8 is only known with this sign in it, and git would not find the file by that.
          if (name.includes('\uFFFD')) throw new FileUnusable(name, repo, 'is in a folder with a name that cannot be read as UTF-8');
          return await files.read(name, WOZKA_MD_BYTES);
        },
      });
    }
  }
  ofRepos.sort(byDepth);
  const personal: Candidate = { from: DEVELOPER, folder: '.', shown: `the developer's own ${WOZKA_MD}`, root: false, read: async () => readPersonal(layout.instructions) };
  // In the order in which they are kept: the root's of each repo, then the developer's, then deeper and deeper.
  const [roots, nested] = [ofRepos.filter(({ root }) => root), ofRepos.filter(({ root }) => !root)];
  const kept: Instruction[] = [];
  const notes: string[] = [];
  const tooMuch: string[] = [];
  let characters = 0;
  for (const { from, folder, shown, read } of [...roots, personal, ...nested]) {
    if (tooMuch.length > 0) {
      tooMuch.push(shown);
      continue;
    }
    let sections: Sections;
    try {
      sections = sectionsOf(await read());
    } catch (error) {
      if (error instanceof NotThere) continue;
      if (!(error instanceof FileUnusable)) throw error;
      notes.push(`${capital(shown)} was left out: it ${error.why}.`);
      continue;
    }
    if (audience === 'work') delete sections.triage;
    const size = [sections.text, sections.triage, sections.pullRequests, ...Object.values(sections.workers ?? {})].reduce((sum, text) => sum + (text?.length ?? 0), 0);
    if (size === 0) continue;
    if (characters + size > INSTRUCTIONS_CHARACTERS) {
      tooMuch.push(shown);
      continue;
    }
    characters += size;
    kept.push({ from, folder, ...sections });
  }
  if (tooMuch.length > 0) notes.push(`${capital(tooMuch.join(', '))} ${tooMuch.length === 1 ? 'was' : 'were'} left out: all instructions together may have ${INSTRUCTIONS_CHARACTERS.toLocaleString('en')} characters.`);
  // The developer's own counts least. Sorting keeps the rest as it is.
  kept.sort((one, other) => Number(other.from === DEVELOPER) - Number(one.from === DEVELOPER));
  return { instructions: kept, notes };
}

const capital = (text: string): string => (text.startsWith('the ') ? `T${text.slice(1)}` : text);

class NotThere extends Error {}

/** The developer's own file: a plain one, read without following a link. */
function readPersonal(path: string): string {
  const wrong = (why: string) => new FileUnusable(path, DEVELOPER, why);
  let file: number;
  try {
    // Without O_NONBLOCK, a pipe in its place would wait for a writer for ever.
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT') throw new NotThere();
    throw wrong(code === 'ELOOP' ? 'is a link' : `cannot be read (${code})`);
  }
  try {
    const stat = fstatSync(file);
    if (!stat.isFile()) throw wrong('is not a plain file');
    if (stat.size > WOZKA_MD_BYTES) throw wrong(`is larger than ${WOZKA_MD_BYTES / 1024} KB`);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file));
    } catch {
      throw wrong('is not text in UTF-8');
    }
  } finally {
    closeSync(file);
  }
}

/**
 * What applies to the work on a ticket: the files of its repo and of each submodule it may change, at the latest commit of
 * the base branch that was fetched. A submodule that is only read can be a stranger's, and nothing changes there.
 */
export async function instructionsFor(options: InstructionsOptions, ticket: Ref): Promise<Instructions> {
  const sources: Source[] = [];
  for (const { repo, base, path, readOnly } of worktreesOf(options.store, ticket)) {
    if (!readOnly) sources.push({ repo, path, submodule: path !== '', commit: await Clone.reader(options.layout, repo, options).fetched(base) });
  }
  return await readInstructions(options, sources, 'work');
}

const isEmpty = ({ instructions, notes }: Instructions): boolean => instructions.length === 0 && notes.length === 0;
const jsonOf = (instructions: Instructions): string => `${JSON.stringify(instructions, null, 2)}\n`;

/**
 * Before each agent step at work, with the sandbox stopped: writes `.wozka/in/instructions.json`, or removes what is in its
 * place when there are none. An agent can write there, so the file of the step before counts for nothing.
 */
export async function writeInstructions(options: InstructionsOptions, ticket: Ref, folder: string): Promise<void> {
  const found = await instructionsFor(options, ticket);
  if (isEmpty(found)) removeInputFile(folder, INSTRUCTIONS_FILE);
  else writeInputFile(folder, INSTRUCTIONS_FILE, jsonOf(found));
}

/** Writes those for a triage into its input folder, which nobody in the sandbox can write to and which was just emptied. Returns the notes. */
export async function writeTriageInstructions(options: Omit<InstructionsOptions, 'store'>, sources: readonly Source[], folder: string): Promise<string[]> {
  const found = await readInstructions(options, sources, 'triage');
  if (!isEmpty(found)) writeFileSync(join(folder, INSTRUCTIONS_FILE), jsonOf(found), { mode: 0o600 });
  return found.notes;
}
