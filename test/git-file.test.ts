import { describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { restoreGitFile } from '../src/sandbox/git-file.ts';
import { tempDir } from './helpers.ts';

const TEXT = 'gitdir: /factory/repos/webshop.git/worktrees/12\n';

function place() {
  const dir = tempDir();
  const [folder, tmp, elsewhere] = [join(dir, 'worktree'), join(dir, 'tmp'), join(dir, 'elsewhere')];
  for (const path of [folder, elsewhere]) mkdirSync(path);
  writeFileSync(join(elsewhere, 'file'), 'theirs');
  writeFileSync(join(folder, 'code.ts'), 'code');
  return { folder, tmp, elsewhere, git: join(folder, '.git') };
}

describe("the worktree's .git file", () => {
  test('is left alone when it is as it was written', async () => {
    const { folder, tmp, git } = place();
    writeFileSync(git, TEXT);
    const { mtimeMs, ino } = lstatSync(git);
    expect(await restoreGitFile(folder, TEXT, tmp)).toBe('same');
    expect(lstatSync(git)).toMatchObject({ mtimeMs, ino });
    expect(existsSync(tmp)).toBe(false);
  });

  const cases: Record<string, (at: ReturnType<typeof place>) => void> = {
    'another text': ({ git }) => writeFileSync(git, 'gitdir: /somewhere/else\n'),
    'another text of the same length': ({ git }) => writeFileSync(git, TEXT.replace('12', '13')),
    'one more line': ({ git }) => writeFileSync(git, `${TEXT}x\n`),
    'no file': () => {},
    'a folder with content': ({ git }) => {
      mkdirSync(join(git, 'hooks'), { recursive: true });
      writeFileSync(join(git, 'config'), '[core]\n');
    },
    'a folder that nobody may write to': ({ git }) => {
      mkdirSync(join(git, 'hooks'), { recursive: true });
      writeFileSync(join(git, 'hooks', 'x'), '');
      chmodSync(join(git, 'hooks'), 0o500);
      chmodSync(git, 0o500);
    },
    'a link to a file elsewhere': ({ git, elsewhere }) => symlinkSync(join(elsewhere, 'file'), git),
    'a link to a file with the right text': ({ git, elsewhere }) => {
      writeFileSync(join(elsewhere, 'copy'), TEXT);
      symlinkSync(join(elsewhere, 'copy'), git);
    },
    'a link to a folder elsewhere': ({ git, elsewhere }) => symlinkSync(elsewhere, git),
    'a link to nothing': ({ git }) => symlinkSync('/not/there', git),
    'a file that cannot be read': ({ git }) => {
      writeFileSync(git, TEXT);
      chmodSync(git, 0);
    },
    'a file with a second name': ({ git, folder }) => {
      writeFileSync(join(folder, 'other'), TEXT);
      linkSync(join(folder, 'other'), git);
    },
    'a pipe': ({ git }) => void Bun.spawnSync(['/usr/bin/mkfifo', git]),
  };
  test.each(Object.entries(cases))('is restored when there is %s', async (_, plant) => {
    const at = place();
    plant(at);
    const outside = () => readdirSync(at.elsewhere).map(name => [name, readFileSync(join(at.elsewhere, name), 'utf8'), lstatSync(join(at.elsewhere, name)).mtimeMs]);
    const before = outside();
    expect(await restoreGitFile(at.folder, TEXT, at.tmp)).toBe('restored');
    expect(lstatSync(at.git).isFile()).toBe(true);
    expect(lstatSync(at.git).nlink).toBe(1);
    expect(readFileSync(at.git, 'utf8')).toBe(TEXT);
    expect(outside()).toEqual(before);
    expect(readFileSync(join(at.folder, 'code.ts'), 'utf8')).toBe('code');
    expect(readdirSync(at.tmp)).toEqual([]);
    expect(await restoreGitFile(at.folder, TEXT, at.tmp)).toBe('same');
  });
});
