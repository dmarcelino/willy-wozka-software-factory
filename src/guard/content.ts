import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Layout } from '../layout.ts';
import type { Clone } from '../worktree/clone.ts';

/** The folder of a repo from which Archon takes settings and workflows. They can start programs on this machine. */
export const ARCHON_FOLDER = '.archon';

const MOST_FILES = 1_000;
const MOST_BYTES = 10_000_000;

export interface ContentFile {
  /** From the root of the repo, such as `.archon/config.yaml`. */
  name: string;
  executable: boolean;
  bytes: Buffer;
  sha256: string;
}

/** Everything in the folder, as it was at one moment. */
export interface Content {
  /** In the order of the bytes of their names. Never empty. */
  files: ContentFile[];
  /** The same for the same files, wherever they are. For `approve` and `isApproved`. */
  fingerprint: string;
}

/** Why the content cannot be approved. `name` is as it is in the repo, so make it visible before showing it. */
export interface Problem {
  name: string;
  problem: string;
}

/** Undefined when there are no files, because then there is nothing to approve. */
export type Found = Content | Problem | undefined;

export const isProblem = (found: Found): found is Problem => found !== undefined && 'problem' in found;

class Unusable extends Error {
  constructor(readonly file: string, readonly problem: string) {
    super(problem);
  }
}

/** Reads the `.archon/` of the folder `root`. Follows no link, and opens nothing but plain files. */
export function readContent(root: string): Found {
  return found(() => {
    const stat = readable(ARCHON_FOLDER, () => lstatSync(join(root, ARCHON_FOLDER), { throwIfNoEntry: false }));
    if (stat === undefined) return undefined;
    const names = readable(ARCHON_FOLDER, () => readdirSync(root));
    // The disk knows which names it takes for the same. No rule for upper and lower case is as certain.
    if (!names.includes(ARCHON_FOLDER)) {
      const other = names.find(name => readable(ARCHON_FOLDER, () => lstatSync(join(root, name))).ino === stat.ino) ?? ARCHON_FOLDER;
      throw new Unusable(other, `This disk takes it for ${ARCHON_FOLDER}. Give it that name`);
    }
    if (!stat.isDirectory()) throw new Unusable(ARCHON_FOLDER, stat.isSymbolicLink() ? 'It is a link. Put the files in its place' : 'It is not a folder');
    return contentOf(filesIn(root));
  });
}

/**
 * The same for the `.archon/` of a commit. It writes those files into a scratch folder, as git writes them into a
 * worktree, because rules for line endings and Git LFS make them differ from what is in the commit.
 */
export async function readCommit(clone: Clone, commit: string, { tmp }: Pick<Layout, 'tmp'>): Promise<Found> {
  const names = await foundIn(clone, commit);
  if (names === undefined || 'problem' in names) return names;
  // Only one of two names that the disk takes for the same would be written.
  await clone.assertNamesFit(commit);
  mkdirSync(tmp, { recursive: true, mode: 0o700 });
  const scratch = mkdtempSync(join(tmp, 'archon-content-'));
  try {
    await clone.writeFiles(commit, names.names, join(scratch, 'files'));
    const content = readContent(join(scratch, 'files'));
    // Files that are gone would look like a repo that has none, or fewer. An update empties this folder, for example.
    const read = content !== undefined && 'files' in content ? content.files.map(({ name }) => name.normalize('NFC')) : [];
    if (!isProblem(content) && !Bun.deepEquals(read.toSorted(), names.names.map(name => name.normalize('NFC')).toSorted())) {
      throw new Error(`The files in ${ARCHON_FOLDER}/ of ${clone.repo} could not be checked, because they changed while they were read. Try again.`);
    }
    return content;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The names of the files in the folder of a commit. */
async function foundIn(clone: Clone, commit: string): Promise<{ names: string[] } | Problem | undefined> {
  const root = await clone.entries(commit);
  const other = root.find(({ name }) => name !== ARCHON_FOLDER && folded(name) === ARCHON_FOLDER);
  if (other !== undefined) return { name: other.name, problem: `A disk can take it for ${ARCHON_FOLDER}. Give it that name` };
  const folder = root.find(({ name }) => name === ARCHON_FOLDER);
  if (folder === undefined) return undefined;
  if (folder.kind !== 'folder') return { name: ARCHON_FOLDER, problem: WHY_NOT[folder.kind] };
  const files = await clone.entries(commit, ARCHON_FOLDER);
  const bad = files.find(({ kind }) => kind !== 'file');
  if (bad !== undefined) return { name: bad.name, problem: WHY_NOT[bad.kind as keyof typeof WHY_NOT] };
  if (files.length > MOST_FILES) return { name: ARCHON_FOLDER, problem: TOO_MANY };
  return { names: files.map(({ name }) => name) };
}

const WHY_NOT = {
  file: 'It is not a folder',
  link: 'It is a link. Put the files in its place',
  submodule: 'It is a submodule. Put the files in its place',
};
const TOO_MANY = `It holds more than ${MOST_FILES.toLocaleString('en')} files, which is more than anybody can check`;
const TOO_LARGE = `It holds more than ${MOST_BYTES / 1_000_000} MB, which is more than anybody can check`;

/** Two names with the same result can be one name for a disk. */
const folded = (name: string): string => name.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '').toLowerCase();

function found(read: () => Found): Found {
  try {
    return read();
  } catch (error) {
    if (error instanceof Unusable) return { name: error.file, problem: error.problem };
    throw error;
  }
}

function filesIn(root: string): ContentFile[] {
  const files: ContentFile[] = [];
  let [folders, bytes] = [0, 0];
  const walk = (folder: string) => {
    if (++folders > MOST_FILES) throw new Unusable(ARCHON_FOLDER, `It holds more than ${MOST_FILES.toLocaleString('en')} folders`);
    for (const entry of readable(folder, () => readdirSync(join(root, folder)))) {
      const name = `${folder}/${entry}`;
      // Git cannot keep it, so it could not be shown again later.
      if (folded(entry) === '.git') throw new Unusable(name, 'Git keeps its own data under this name');
      const stat = readable(name, () => lstatSync(join(root, name)));
      if (stat.isDirectory()) {
        walk(name);
        continue;
      }
      if (stat.isSymbolicLink()) throw new Unusable(name, WHY_NOT.link);
      if (!stat.isFile()) throw new Unusable(name, 'It is not a plain file');
      if (files.length === MOST_FILES) throw new Unusable(ARCHON_FOLDER, TOO_MANY);
      bytes += stat.size;
      if (bytes > MOST_BYTES) throw new Unusable(ARCHON_FOLDER, TOO_LARGE);
      files.push(readable(name, () => readFile(root, name)));
    }
  };
  walk(ARCHON_FOLDER);
  return files;
}

function readFile(root: string, name: string): ContentFile {
  // Should it have become a link or a pipe since it was looked at, this neither follows nor waits.
  const file = openSync(join(root, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(file);
    if (!stat.isFile()) throw new Unusable(name, 'It is not a plain file');
    if (stat.size > MOST_BYTES) throw new Unusable(ARCHON_FOLDER, TOO_LARGE);
    const bytes = readFileSync(file);
    return { name, executable: (stat.mode & 0o111) !== 0, bytes, sha256: sha256(bytes) };
  } finally {
    closeSync(file);
  }
}

function readable<T>(name: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof Unusable) throw error;
    const { code } = error as NodeJS.ErrnoException;
    if (code === undefined) throw error;
    // Never the error itself: it has the name as the agent wrote it.
    throw new Unusable(name, code === 'EACCES' ? 'It cannot be read' : code === 'ENAMETOOLONG' ? 'Its path is too long' : `It cannot be read (${code})`);
  }
}

function contentOf(files: ContentFile[]): Content | undefined {
  if (files.length === 0) return undefined;
  const sorted = files.toSorted((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)));
  // With the length of each name in front, no name can look like the end of one entry and the start of another.
  const entries = sorted.map(({ name, executable, bytes, sha256 }) => `${Buffer.byteLength(name)} ${name} ${executable ? 'x' : '-'} ${bytes.length} ${sha256}\n`);
  return { files: sorted, fingerprint: sha256(`wozka archon-folder 1\n${entries.join('')}`) };
}

const sha256 = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');
