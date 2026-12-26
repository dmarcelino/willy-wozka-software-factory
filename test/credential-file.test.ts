// Credentials in private files: src/credentials/file.ts. Escape tests are marked: each has its control.
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CredentialFiles } from '../src/credentials/file.ts';
import { tempDir, writeProgram } from './helpers.ts';

const [SERVICE, ACCOUNT, WHAT, VALUE] = ['wozka-github', 'github.com/acme/webshop', 'made-up token', 'made-up-value'] as const;
const messageOf = (call: () => unknown) => {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('It was not refused');
};
/** A folder for files that is not there yet. */
function made() {
  const root = join(tempDir(), 'credentials');
  const files = new CredentialFiles(root);
  return {
    root, files, folder: join(root, SERVICE), path: join(root, SERVICE, 'github.com%2Facme%2Fwebshop'),
    read: () => files.read(SERVICE, ACCOUNT, WHAT), write: (value: string = VALUE) => files.write(SERVICE, ACCOUNT, value, WHAT),
  };
}
const modeOf = (path: string) => (statSync(path).mode & 0o777).toString(8);

test('a value is written, read as it is, replaced and removed', () => {
  const { files, folder, path, read, write } = made();
  expect(read()).toBeUndefined();
  expect(write()).toBe(path);
  expect(read()).toBe(VALUE);
  write('another "one" ü');
  expect(read()).toBe('another "one" ü');
  expect(files.read(SERVICE, 'github.com/acme/api', WHAT)).toBeUndefined();
  expect(readdirSync(folder)).toEqual(['github.com%2Facme%2Fwebshop']);
  expect(files.remove(SERVICE, ACCOUNT)).toBeUndefined();
  expect(files.remove(SERVICE, ACCOUNT)).toBeUndefined();
  expect([read(), readdirSync(folder)]).toEqual([undefined, []]);
});

describe('only the developer can read it', () => {
  const before = process.umask();
  afterEach(() => void process.umask(before));

  test.each([0o002, 0o000, 0o277])('with a umask of %o', umask => {
    const { root, folder, path, read, write } = made();
    process.umask(umask);
    write();
    write('another');
    process.umask(before);
    expect([root, folder, path].map(modeOf)).toEqual(['700', '700', '600']);
    expect(read()).toBe('another');
  });

  test('escape: readable by others, the file or a folder of it; control: with rights for the developer only it is used', () => {
    const { root, folder, path, read, write } = made();
    write();
    for (const [place, wrong, right] of [[path, 0o640, 0o600], [path, 0o604, 0o600], [path, 0o620, 0o600], [folder, 0o750, 0o700], [root, 0o701, 0o700]] as const) {
      chmodSync(place, wrong);
      for (const message of [messageOf(read), messageOf(() => write('another'))]) {
        expect(message).toContain(`${place} can be read or changed by other accounts, so it was not used`);
        expect(message).toContain(`chmod ${right.toString(8)} ${place}\n`);
        expect(message).toContain('so replace it: make a new one where it came from');
        expect(message).not.toContain(VALUE);
      }
      // It is not repaired by itself.
      expect(modeOf(place)).toBe(wrong.toString(8));
      chmodSync(place, right);
      expect(read()).toBe(VALUE);
    }
  });

  test('escape: a link in its place, or in the place of a folder; control: a plain file there is read', () => {
    const elsewhere = made();
    elsewhere.write('of-another');
    for (const place of ['path', 'folder', 'root'] as const) {
      const at = made();
      at.write();
      expect(at.read()).toBe(VALUE);
      rmSync(at[place], { recursive: true });
      symlinkSync(elsewhere[place], at[place]);
      for (const call of [at.read, at.write]) expect(messageOf(call)).toContain(`${at[place]} is a link`);
      if (place !== 'path') expect(at.files.remove(SERVICE, ACCOUNT)?.why).toContain('is a link');
      expect(elsewhere.read()).toBe('of-another');
      // The link itself can be removed, and leads nowhere.
      if (place === 'path') expect([at.files.remove(SERVICE, ACCOUNT), at.read()]).toEqual([undefined, undefined]);
      expect(elsewhere.read()).toBe('of-another');
    }
  });

  test('something else in its place is refused, and does not hold the call', () => {
    const { folder, path, read, write } = made();
    write();
    rmSync(path);
    mkdirSync(path);
    expect(messageOf(read)).toContain('is a link or something else');
    rmSync(path, { recursive: true });
    expect(Bun.spawnSync(['/usr/bin/mkfifo', '-m', '600', path]).exitCode).toBe(0);
    expect(messageOf(read)).toContain('is a link or something else');
    expect(readdirSync(folder)).toHaveLength(1);
  });
});

test('what is no credential is refused without its content: empty, more than one line, or larger than 64 KB', () => {
  const { path, read, write } = made();
  write();
  for (const [content, says] of [['', 'is empty or has a line break'], ['made\nup', 'is empty or has a line break'], ['made-up'.repeat(10_000), 'is larger than 64 KB']] as const) {
    writeFileSync(path, content);
    const message = messageOf(read);
    expect(message).toContain(says);
    expect(message).not.toContain('made\nup');
  }
  expect(messageOf(() => write('x'.repeat(65_537)))).toContain('is longer than 64 KB');
});

test('names that lead elsewhere, or that a disk does not take, are refused', () => {
  const { root, files } = made();
  for (const account of ['', '.', '..', 'x'.repeat(201), '/'.repeat(67)]) {
    for (const call of [() => files.read(SERVICE, account, WHAT), () => files.write(SERVICE, account, VALUE, WHAT)]) expect(messageOf(call)).toBe('The made-up token has a name that is not stored');
  }
  for (const service of ['..', '../x', 'a/b', '', 'A b']) expect(messageOf(() => files.read(service, 'a', WHAT))).toContain('has a name that is not stored');
  expect(existsSync(root)).toBe(false);
  // Control: such parts inside of a name stay a name.
  files.write(SERVICE, '../../x', VALUE, WHAT);
  expect(readdirSync(join(root, SERVICE))).toEqual(['..%2F..%2Fx']);
});

describe('interrupted', () => {
  const file = JSON.stringify(join(import.meta.dir, '..', 'src', 'credentials', 'file.ts'));
  /** Another process that writes these two values in turns until it is ended. */
  const writer = (root: string, values: [string, string]) =>
    writeProgram(join(tempDir(), 'writer.ts'), `import { CredentialFiles } from ${file};
const files = new CredentialFiles(${JSON.stringify(root)});
for (let i = 0; ; i++) {
  files.write('${SERVICE}', '${ACCOUNT}', i % 2 === 0 ? ${JSON.stringify(values[0])} : ${JSON.stringify(values[1])}, 'x');
  if (i === 0) console.log('started');
}
`);

  test('a writer that is killed at any moment leaves the old value or the new one, whole, and what it left is removed later', async () => {
    const { root, folder, read, write } = made();
    const values: [string, string] = ['a'.repeat(60_000), 'b'.repeat(60_000)];
    for (let round = 0; round < 8; round++) {
      const running = Bun.spawn([process.execPath, '--no-env-file', writer(root, values)], { stdout: 'pipe', stderr: 'inherit' });
      await running.stdout.getReader().read();
      await Bun.sleep(round * 3);
      running.kill('SIGKILL');
      await running.exited;
      expect(values).toContain(read()!);
    }
    write();
    expect(read()).toBe(VALUE);
    expect(readdirSync(folder)).toHaveLength(1);
  }, 60_000);

  test('what an ended writer left does not count, and what a running one writes stays', () => {
    const { files, folder, read, write } = made();
    write();
    const name = 'github.com%2Facme%2Fwebshop';
    // No process has the first number.
    const [ended, running, ofAnother] = [`.next-99999999-${name}`, `.next-${process.ppid}-${name}`, '.next-99999999-other'];
    for (const left of [ended, running, ofAnother]) writeFileSync(join(folder, left), 'half', { mode: 0o600 });
    expect(read()).toBe(VALUE);
    write('another');
    expect(readdirSync(folder).sort()).toEqual([running, ofAnother, name].sort());
    expect(files.remove(SERVICE, ACCOUNT)).toBeUndefined();
    expect(readdirSync(folder)).toEqual([ofAnother]);
  });

  test('a new file never takes the place of what is there under its name', () => {
    const { folder, path, read, write } = made();
    write();
    const next = join(folder, `.next-${process.pid}-github.com%2Facme%2Fwebshop`);
    const outside = join(tempDir(), 'outside');
    writeFileSync(outside, 'of-another');
    symlinkSync(outside, next);
    write('another');
    expect([read(), readFileSync(outside, 'utf8'), lstatSync(path).isFile()]).toEqual(['another', 'of-another', true]);
  });
});

test('what cannot be deleted is named with the reason', () => {
  const { files, folder, path, write } = made();
  write();
  chmodSync(folder, 0o500);
  try {
    expect(files.remove(SERVICE, ACCOUNT)).toEqual({ path, why: 'EACCES' });
  } finally {
    chmodSync(folder, 0o700);
  }
});
