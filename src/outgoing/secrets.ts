import { createReadStream } from 'node:fs';
import type { Secrets } from '../credentials/secrets.ts';
import { valuesOf } from '../sandbox/secrets.ts';
import type { SecretName } from '../state/sandboxes.ts';
import { visibleName } from '../visible.ts';
import type { Clone } from '../worktree/clone.ts';
import type { Outgoing } from './text.ts';

/** The values that an agent could have seen. One for a site never enters the sandbox, so it is not among them. */
export type KnownSecrets = readonly { name: string; value: Buffer }[];

/** Throws when a value cannot be read: then nobody knows whether it is in a text. */
export async function secretsIn(secrets: readonly SecretName[], keychain: Secrets): Promise<KnownSecrets> {
  return (await valuesOf(secrets.filter(({ site }) => site === undefined), keychain)).map(({ name, value }) => ({ name, value: Buffer.from(value) }));
}

const INVISIBLE = /[\p{Cf}\u{FE00}-\u{FE0F}\u034F\u115F\u1160\u3164]/gu;

/** Throws when one of the secrets is in the text. `what` is how the error calls the text. */
export function assertNoSecret(secrets: KnownSecrets, { forms }: Outgoing, what: string): void {
  // Also without the invisible characters: a reader of the page would see the value.
  for (const form of forms.flatMap(form => [form, form.replace(INVISIBLE, '')])) {
    const found = nameIn(secrets, Buffer.from(form));
    if (found !== undefined) throw new SecretFound(found, what);
  }
}

export class SecretFound extends Error {
  constructor(readonly secret: string, readonly place: string) {
    super(
      `The value of the secret ${secret} is in ${place}, so nothing was committed, pushed or posted. ` +
        'When the value is an ordinary word that only happens to be there, give the secret another value.'
    );
  }
}

const nameIn = (secrets: KnownSecrets, content: Buffer): string | undefined => secrets.find(({ value }) => content.includes(value))?.name;

/** A file that names one in LFS, as the commits have it. Whether the repo keeps it there is not known. */
export interface Pointer {
  blob: string;
  sha256: string;
  file: string;
}

/**
 * Looks through everything that `commit` has and `known` does not: messages, names, files, and the files in LFS that are in
 * the clone. Throws when one of the secrets is there. Returns the files that look like a pointer to one in LFS.
 */
export async function searchCommits(clone: Clone, commit: string, known: readonly string[], secrets: KnownSecrets): Promise<Pointer[]> {
  const names = new Map<string, string>();
  for (const line of (await clone.git.text(['rev-list', '--objects', commit, '--not', ...known])).split('\n')) {
    if (line !== '') names.set(line.slice(0, line.indexOf(' ') < 0 ? undefined : line.indexOf(' ')), line.includes(' ') ? line.slice(line.indexOf(' ') + 1) : '');
  }
  const pointers: Pointer[] = [];
  const called = (id: string, type: string) => {
    const name = visibleName(names.get(id) ?? '');
    if (type === 'blob') return name;
    if (type === 'tree') return `the name of a file in ${name === '' ? 'the repo' : name}`;
    return `the message of commit ${id.slice(0, 12)}`;
  };
  for (const name of names.values()) {
    // A value with a slash can be spread over the names of folders.
    const found = nameIn(secrets, Buffer.from(name));
    if (found !== undefined) throw new SecretFound(found, 'the name of a file');
  }
  let object: { id: string; type: string; search: Search; start: Buffer } | undefined;
  const reader = new BatchReader({
    begin: (id, type) => void (object = { id, type, search: new Search(secrets), start: Buffer.alloc(0) }),
    content(chunk) {
      const { id, type, search } = object!;
      const found = search.in(chunk);
      if (found !== undefined) throw new SecretFound(found, called(id, type));
      if (object!.start.length < POINTER_LIMIT) object!.start = Buffer.concat([object!.start, chunk.subarray(0, POINTER_LIMIT)]);
    },
    end() {
      const { id, type, start } = object!;
      const sha256 = type === 'blob' && start.length < POINTER_LIMIT ? pointerIn(start.toString()) : undefined;
      if (sha256 !== undefined) pointers.push({ blob: id, sha256, file: names.get(id) ?? '' });
    },
  });
  if (names.size > 0) await clone.git.feed(['cat-file', '--batch'], `${[...names.keys()].join('\n')}\n`, chunk => reader.read(chunk));
  reader.assertDone(names.size);
  for (const { sha256, file } of pointers) {
    const path = clone.lfsFile(sha256);
    if (path === undefined || secrets.length === 0) continue;
    const search = new Search(secrets);
    for await (const chunk of createReadStream(path)) {
      const found = search.in(chunk as Buffer);
      if (found !== undefined) throw new SecretFound(found, visibleName(file));
    }
  }
  return pointers;
}

/** Git LFS itself takes no larger file for a pointer. */
const POINTER_LIMIT = 1024;

/** The file that a pointer of Git LFS names. Read as git-lfs does, which also takes one with other lines in between. */
function pointerIn(text: string): string | undefined {
  if (!/^version https?:\/\/(?:git-lfs\.github\.com\/spec\/v1|git-media\.io\/v\/2|hawser\.github\.com\/spec\/v1)\s*$/m.test(text)) return undefined;
  return /^oid sha256:([0-9a-f]{64})\s*$/m.exec(text)?.[1];
}

/** Looks for values in content that comes in pieces. */
class Search {
  private rest = Buffer.alloc(0);
  private readonly overlap: number;

  constructor(private readonly secrets: KnownSecrets) {
    this.overlap = Math.max(0, ...secrets.map(({ value }) => value.length - 1));
  }

  in(chunk: Buffer): string | undefined {
    if (this.secrets.length === 0) return undefined;
    const content = Buffer.concat([this.rest, chunk]);
    // A value can begin in one piece and end in the next.
    this.rest = Buffer.from(content.subarray(Math.max(0, content.length - this.overlap)));
    return nameIn(this.secrets, content);
  }
}

/** Reads the answer of `cat-file --batch`: for each object `<id> <type> <size>`, its content and a line break. */
class BatchReader {
  private head = '';
  private left: number | undefined;
  private count = 0;

  constructor(private readonly to: { begin(id: string, type: string): void; content(chunk: Buffer): void; end(): void }) {}

  read(chunk: Buffer): void {
    let from = 0;
    while (from < chunk.length) {
      if (this.left === undefined) {
        const end = chunk.indexOf(10, from);
        this.head += chunk.subarray(from, end < 0 ? undefined : end).toString('latin1');
        if (end < 0) return;
        from = end + 1;
        const [, id, type, size] = /^([0-9a-f]+) (commit|tree|blob|tag) (\d+)$/.exec(this.head) ?? [];
        if (size === undefined) throw new Error(`git cat-file gave an answer that cannot be read: ${this.head.slice(0, 200)}`);
        this.head = '';
        this.left = Number(size);
        this.to.begin(id!, type!);
      }
      const part = chunk.subarray(from, from + this.left);
      if (part.length > 0) this.to.content(part);
      from += part.length;
      this.left -= part.length;
      // After the content, the line break.
      if (this.left === 0 && from < chunk.length) {
        from++;
        this.left = undefined;
        this.count++;
        this.to.end();
      }
    }
  }

  assertDone(expected: number): void {
    if (this.left !== undefined || this.head !== '' || this.count !== expected) throw new Error('git cat-file did not show every object, so nothing was sent');
  }
}
