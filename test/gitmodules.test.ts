// Where a superproject has its submodules (spec superproject-worktrees). Escape tests are marked: each has its control.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Git } from '../src/git.ts';
import { layoutOf } from '../src/layout.ts';
import { Clone } from '../src/worktree/clone.ts';
import { type Places, placesOf, repoOfAddress } from '../src/worktree/gitmodules.ts';
import { AUTHOR, newUpstream } from './git-repos.ts';
import { tempDir } from './helpers.ts';

setDefaultTimeout(60_000);

const PLATFORM = 'github.com/acme/platform';
const API = 'github.com/acme/platform-api';
const APP = 'github.com/acme/platform-app';
const SECRETS = 'github.com/acme/secrets';
const PINNED = '1'.repeat(40);

const entry = (path: string, url: string, name = path) => `[submodule "${name}"]\n\tpath = ${path}\n\turl = ${url}\n`;

/** What the superproject has at the latest commit of `main`: this `.gitmodules`, and submodules in these folders. */
async function read(gitmodules: string | undefined, folders: readonly string[], listed: readonly string[]): Promise<Places> {
  const upstream = await newUpstream();
  const git = new Git(join(upstream.dir, '.git'), { worktree: upstream.dir });
  if (gitmodules !== undefined) {
    writeFileSync(join(upstream.dir, '.gitmodules'), gitmodules);
    await git.text(['add', '--all']);
  }
  for (const folder of folders) {
    mkdirSync(join(upstream.dir, folder), { recursive: true });
    await git.text(['update-index', '--add', '--cacheinfo', `160000,${PINNED},${folder}`]);
  }
  await git.text(['commit', '--quiet', '--allow-empty', '-m', 'submodules'], { author: AUTHOR });
  const layout = layoutOf(tempDir());
  return await Clone.use(layout, PLATFORM, { remote: () => ({ url: upstream.url, lfsUrl: 'http://127.0.0.1:9/lfs', protocol: 'file' }) }, async clone => {
    await clone.fetch('main');
    return await placesOf(clone, await clone.fetched('main'), listed);
  });
}
const refusal = (...args: Parameters<typeof read>): Promise<string> => read(...args).then(() => { throw new Error('It was not refused'); }, (error: Error) => error.message);

describe('only listed submodules are used', () => {
  const both = entry('libs/api', '../platform-api.git') + entry('libs/app', `https://${APP}.git`);

  test('in the order of .gitmodules, whatever the order and the case of the list', async () => {
    expect(await read(both, ['libs/api', 'libs/app'], ['github.com/Acme/Platform-App', API])).toEqual({
      places: [{ repo: API, path: 'libs/api' }, { repo: 'github.com/Acme/Platform-App', path: 'libs/app' }], empty: [],
    });
  });

  test('escape: a submodule that is not listed', async () => {
    const text = both + entry('libs/secrets', `https://${SECRETS}.git`);
    const folders = ['libs/api', 'libs/app', 'libs/secrets'];
    expect(await read(text, folders, [API, APP])).toEqual({ places: [{ repo: API, path: 'libs/api' }, { repo: APP, path: 'libs/app' }], empty: ['libs/secrets'] });
    // Control: once the developer lists it, it counts.
    expect((await read(text, folders, [API, APP, SECRETS])).places).toContainEqual({ repo: SECRETS, path: 'libs/secrets' });
  });

  test('without a list, every folder stays empty, also with a .gitmodules that git cannot read', async () => {
    expect(await read(both, ['libs/api', 'libs/app'], [])).toEqual({ places: [], empty: ['libs/api', 'libs/app'] });
    expect(await read(undefined, ['libs/api'], [])).toEqual({ places: [], empty: ['libs/api'] });
  });
});

describe('the places come from the commit', () => {
  test('an address in each form that names the repo on GitHub, and no other', () => {
    for (const address of [
      `https://${API}.git`, `https://${API}`, `https://${API}/`, 'https://GitHub.com/acme/platform-api.git', 'git@github.com:acme/platform-api.git',
      'ssh://git@github.com/acme/platform-api.git', '../platform-api.git', '../platform-api', './../platform-api/', '../../acme/platform-api.git',
    ]) expect([address, repoOfAddress(address, PLATFORM)]).toEqual([address, API]);
    for (const address of [
      '', 'platform-api', '/srv/platform-api.git', 'file:///srv/acme/platform-api', 'http://github.com/acme/platform-api', 'https://gitlab.com/acme/platform-api.git', 'https://github.com.attacker.example/acme/platform-api',
      'https://user@github.com/acme/platform-api', 'https://github.com/acme/platform-api/more', '../../../acme/platform-api', '../..', './platform-api', 'ext::sh -c id', '-u./x', 'https://github.com/acme/..',
    ]) expect([address, repoOfAddress(address, PLATFORM)]).toEqual([address, undefined]);
  });

  test('escape: a file of the developer', async () => {
    const file = join(tempDir(), 'private');
    writeFileSync(file, entry('libs/api', '../platform-api.git'));
    expect(await refusal(`[include]\n\tpath = ${file}\n`, ['libs/api'], [API])).toContain(`does not have the submodule ${API}`);
    // Control: the same entry in the file itself is used.
    expect((await read(entry('libs/api', '../platform-api.git'), ['libs/api'], [API])).places).toEqual([{ repo: API, path: 'libs/api' }]);
  });
});

describe('a place that cannot be used', () => {
  const at = (path: string) => entry(path, '../platform-api.git', 'api');

  test('one that is not there, is there twice, or is no submodule in the commit', async () => {
    expect(await refusal(undefined, [], [API])).toContain(`${PLATFORM} does not have the submodule ${API}`);
    expect(await refusal(entry('libs/app', '../platform-app.git'), ['libs/app'], [APP, API])).toContain(`does not have the submodule ${API}`);
    expect(await refusal(entry('a', '../platform-api.git') + entry('b', `git@github.com:acme/platform-api.git`), ['a', 'b'], [API])).toContain('names it twice');
    expect(await refusal(entry('a', '../platform-api.git', 'one') + entry('a', '../platform-app.git', 'two'), ['a'], [API, APP])).toContain('another listed submodule has too');
    expect(await refusal(at('libs/api'), ['libs/other'], [API])).toContain('no submodule in the same commit');
    expect(await refusal(`[submodule "api"]\n\turl = ../platform-api.git\n`, ['libs/api'], [API])).toContain('no path');
    expect(await refusal('[submodule "api"\n', ['libs/api'], [API])).toContain('.gitmodules');
  });

  test('escape: a path that leaves the folder, or that means something to git, GitHub or the factory', async () => {
    for (const path of ['../other', '/etc', 'libs/../../other', './libs/api', 'libs//api', '.archon', '.Archon/api', 'libs/.git', '.wozka/in', '.github/api', '.g\u200cit/api', 'libs/a:b']) {
      const message = await refusal(at(path), ['libs/api'], [API]);
      expect(message).toContain(`The submodule ${API} of ${PLATFORM} cannot be used, so nothing was made`);
      expect(message).toContain(path.replace('\u200c', '\\u{200c}'));
      expect(message).toMatch(/leaves the worktree|means something|cannot take/);
    }
    // Control.
    expect((await read(at('libs/api'), ['libs/api'], [API])).places).toEqual([{ repo: API, path: 'libs/api' }]);
  });
});
