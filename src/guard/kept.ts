import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Layout } from '../layout.ts';
import type { ApprovalKind } from '../state/approvals.ts';
import type { Clone } from '../worktree/clone.ts';
import type { ContentFile } from './content.ts';

// What the developer approved stays in the factory's clone of the repo, as a tree with a ref of its own, so that the
// next question can show what changed. The state store may hold no content of a repo.

type Kept = Pick<ContentFile, 'name' | 'executable' | 'bytes'>;

const refOf = (kind: ApprovalKind, fingerprint: string): string => `refs/wozka/approved/${kind}/${fingerprint}`;

/** Writes files into the clone exactly as they are, and returns the id of their tree. Without a ref, git removes it in time. */
export async function writeTree(clone: Clone, files: readonly Kept[], { tmp }: Pick<Layout, 'tmp'>): Promise<string> {
  mkdirSync(tmp, { recursive: true, mode: 0o700 });
  const scratch = mkdtempSync(join(tmp, 'kept-'));
  const index = join(scratch, 'index');
  try {
    for (const part of parts(files)) {
      const paths = part.map(({ bytes }, i) => {
        const path = join(scratch, String(i));
        writeFileSync(path, bytes);
        return path;
      });
      const ids = (await clone.git.text(['hash-object', '-w', '--no-filters', ...paths])).trim().split('\n');
      const entries = part.flatMap(({ name, executable }, i) => ['--cacheinfo', `${executable ? '100755' : '100644'},${ids[i]},${name}`]);
      await clone.git.text(['update-index', '--add', ...entries], { index, exactNames: true });
    }
    return (await clone.git.text(['write-tree'], { index })).trim();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Git refuses a longer list of arguments than macOS allows. */
function parts<T>(all: readonly T[], size = 100): T[][] {
  return Array.from({ length: Math.ceil(all.length / size) }, (_, i) => all.slice(i * size, (i + 1) * size));
}

export async function keep(clone: Clone, kind: ApprovalKind, fingerprint: string, tree: string): Promise<void> {
  await clone.git.text(['update-ref', refOf(kind, fingerprint), tree]);
}

export async function forget(clone: Clone, kind: ApprovalKind, fingerprint: string): Promise<void> {
  await clone.deleteRef(refOf(kind, fingerprint));
}

/** The tree of an approved content, or undefined when the clone was made anew since. */
export async function keptTree(clone: Clone, kind: ApprovalKind, fingerprint: string): Promise<string | undefined> {
  const { code, stdout } = await clone.git.run(['rev-parse', '--quiet', '--verify', `${refOf(kind, fingerprint)}^{tree}`], { accept: [0, 1] });
  return code === 0 ? stdout.trim() : undefined;
}

export interface Change {
  name: string;
  what: 'added' | 'deleted' | 'changed';
  /** Set for a new file that can be run as a program, and when that changed. */
  executable?: boolean;
  /** What changed in the text, in the form that git shows it. Undefined when one of the two is no text. Empty when the text is the same. */
  diff: string | undefined;
}

/** The names of the files that differ between two trees. */
export async function changedNames(clone: Clone, before: string, after: string): Promise<string[]> {
  return (await clone.git.text(['diff-tree', '-r', '-z', '--name-only', '--no-renames', before, after])).split('\0').filter(name => name !== '');
}

/** What differs between two trees. No rule of the repo has a say in it. */
export async function compare(clone: Clone, before: string, after: string): Promise<Change[]> {
  const raw = (await clone.git.text(['diff-tree', '-r', '-z', '--raw', '--no-renames', '--no-abbrev', before, after])).split('\0');
  const changes: Change[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const [, oldMode, newMode, oldId, newId, status] = /^:(\d+) (\d+) ([0-9a-f]+) ([0-9a-f]+) ([ADMT])/.exec(raw[i]!) ?? [];
    if (status === undefined) throw new Error(`git diff-tree gave an answer that cannot be read: ${raw[i]}`);
    const name = raw[i + 1]!;
    const texts = await Promise.all([status !== 'A' && oldId!, status !== 'D' && newId!].filter(id => id !== false).map(id => isText(clone, id)));
    changes.push({
      name,
      what: status === 'A' ? 'added' : status === 'D' ? 'deleted' : 'changed',
      ...(status !== 'D' && (status === 'A' ? newMode === '100755' : oldMode !== newMode) && { executable: newMode === '100755' }),
      diff: texts.every(Boolean) ? await diffOf(clone, before, after, name) : undefined,
    });
  }
  return changes;
}

async function diffOf(clone: Clone, before: string, after: string, name: string): Promise<string> {
  // With --text, because a .gitattributes file could make git leave the file out as binary.
  const options = ['--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '--text'];
  const text = await clone.git.text(['--literal-pathspecs', 'diff', ...options, before, after, '--', name], { exactNames: true });
  const start = text.search(/^@@ /m);
  return start === -1 ? '' : text.slice(start);
}

async function isText(clone: Clone, id: string): Promise<boolean> {
  const text = await clone.git.text(['cat-file', 'blob', id]);
  // Bytes that are no UTF-8 were replaced, sometimes by as many others. Then this is not what the id was made from.
  const bytes = Buffer.from(text);
  const hash = new Bun.CryptoHasher(id.length === 64 ? 'sha256' : 'sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  return !text.includes('\0') && hash === id;
}
