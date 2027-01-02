// The workflow files of a commit in the factory's clone, by the rules for those read from GitHub: design decision 3 of
// judge-each-push. With a real git repo on the stand-in for GitHub. What a push does with them is in `commit-push.test.ts`.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from 'bun:test';
import { workflowsAt } from '../src/ci/at-push.ts';
import { layoutOf } from '../src/layout.ts';
import { Clone } from '../src/worktree/clone.ts';
import { put, workflow } from './ci-at.ts';
import { tempDir } from './helpers.ts';
import { type StandInGitHub, standInGitHub, TOKEN } from './stand-in-github.ts';

setDefaultTimeout(60_000);
const FOLDER = '.github/workflows';
let gitHub: StandInGitHub;
beforeEach(async () => void (gitHub = await standInGitHub()));
afterEach(() => gitHub.stop());

/** The files of `main` after this change of it: the problem of each, or that it was read. */
async function files(change: Parameters<typeof put>[1]): Promise<Record<string, string>> {
  const commit = await put(gitHub, change);
  const options = { tokens: async () => TOKEN, remote: () => ({ url: gitHub.url, lfsUrl: gitHub.lfsUrl, protocol: 'http' as const }) };
  return await Clone.use(layoutOf(tempDir()), 'github.com/acme/webshop', options, async clone => {
    await clone.fetch('main');
    return Object.fromEntries((await workflowsAt(clone, commit)).map(file => [file.name, 'problem' in file ? file.problem : file.text]));
  });
}

test('no folder, and one with other files', async () => {
  expect(await files({ 'README.md': 'x' })).toEqual({});
  expect(await files({ '.github/CODEOWNERS': 'x', '.github/workflowsx/a.yml': 'x', 'sub/.github/workflows/a.yml': 'x' })).toEqual({});
});

test('each file ending in .yml or .yaml with its text, and no other', async () => {
  const text = workflow();
  expect(await files({ [`${FOLDER}/a.yml`]: text, [`${FOLDER}/b é.YAML`]: `${text}# é\n`, [`${FOLDER}/notes.md`]: 'x', [`${FOLDER}/old/c.yml`]: 'x' })).toEqual({ 'a.yml': text, 'b é.YAML': `${text}# é\n` });
});

test('escape: a link, a submodule, a file over 1 MB and one that is no text cannot be read; control: one under 1 MB', async () => {
  const fine = `#${'x'.repeat(900_000)}\n`;
  expect(await files({ [`${FOLDER}/big.yml`]: `#${'x'.repeat(1_000_000)}\n`, [`${FOLDER}/fine.yml`]: fine, [`${FOLDER}/link.yml`]: '->../../test.yml', [`${FOLDER}/module.yml`]: `@${'a'.repeat(40)}` })).toEqual({
    'big.yml': 'it is larger than 1 MB', 'fine.yml': fine, 'link.yml': 'it is no file', 'module.yml': 'it is no file',
  });
});

test('escape: a file that is no text in UTF-8', async () => {
  expect(await files({ [`${FOLDER}/a.yml`]: new Uint8Array([0x6f, 0xff, 0xfe]) })).toEqual({ 'a.yml': 'it is no text in UTF-8' });
});

test('escape: a link or something else in the place of a folder', async () => {
  expect(await files({ [FOLDER]: '->../ci' })).toEqual({ [FOLDER]: 'it is no folder' });
  expect(await files({ [FOLDER]: `@${'a'.repeat(40)}` })).toEqual({ [FOLDER]: 'it is no folder' });
  expect(await files({ [FOLDER]: undefined, '.github': '->ci' })).toEqual({ '.github': 'it is a link' });
});
