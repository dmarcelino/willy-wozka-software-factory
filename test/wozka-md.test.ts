// What a `WOZKA.md` holds and for whom, and which files count (spec factory-instructions): its sections, nested files, the
// developer's own, and what is left out. How agents get it: test/instructions-file.test.ts.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GitError } from '../src/git.ts';
import { layoutOf } from '../src/layout.ts';
import { fetchBase } from '../src/worktree/clone.ts';
import { DEVELOPER, INSTRUCTIONS_CHARACTERS, type Instructions, readInstructions, WOZKA_MD_BYTES } from '../src/wozka-md/files.ts';
import { sectionsOf } from '../src/wozka-md/sections.ts';
import { AUTHOR, commit, commitRaw, newUpstream } from './git-repos.ts';
import { tempDir } from './helpers.ts';

const REPO = 'github.com/acme/webshop';

describe('sections say who a text is for', () => {
  test('one file for all: the general text, triage, pull requests and a worker', () => {
    expect(sectionsOf('Prices are in cents.\n\n# Shop\n\nMore.\n\n## Triage\n\nAsk for the browser.\n\n## Pull requests\n\nName the shop.\n\n## Worker: review-change\n\nCheck the VAT.\n')).toEqual({
      text: 'Prices are in cents.\n\n# Shop\n\nMore.', triage: 'Ask for the browser.', pullRequests: 'Name the shop.', workers: { 'review-change': 'Check the VAT.' },
    });
  });

  test('the same heading twice counts together, in order; other sections in between stay their own', () => {
    expect(sectionsOf('## Triage\nOne.\n## Worker: a\nA.\n## Triage\nTwo.\n## Worker: a\nB.\n')).toEqual({ triage: 'One.\n\nTwo.', workers: { a: 'A.\n\nB.' } });
  });

  test('another heading after one belongs to it, of any level; before the first it is for everyone', () => {
    expect(sectionsOf('## Style\nShort.\n## Triage\nAsk.\n## Style\nLong.\n# Top\n### Triage\nDeep.\n')).toEqual({ text: '## Style\nShort.', triage: 'Ask.\n## Style\nLong.\n# Top\n### Triage\nDeep.' });
  });

  test.each([
    ['## pull requests ##', 'pullRequests'], ['##   PULL   REQUESTS', 'pullRequests'], ['   ## Pull requests  ', 'pullRequests'], ['##\tPull requests', 'pullRequests'], ['## TRIAGE #', 'triage'],
  ])('written in another way: %j', (heading, part) => {
    expect(sectionsOf(`${heading}\nText.\n`)).toEqual({ [part]: 'Text.' });
  });

  test.each(['## worker: Review-Change', '## Worker:review-change', '## Worker : review-change ##'])('a worker written in another way: %j', heading => {
    expect(sectionsOf(`${heading}\nText.\n`)).toEqual({ workers: { 'review-change': 'Text.' } });
  });

  test.each(['##Triage', '# Triage', '### Triage', '    ## Triage', '## Triage hints', '## Worker:', '## Workers: a', '## Pull request', 'Triage\n------'])('no audience heading: %j', line => {
    expect(sectionsOf(`${line}\nText.`)).toEqual({ text: `${line}\nText.` });
  });

  test.each([
    ['```md\n## Triage\n```'], ['~~~\n## Triage\n~~~'], ['````\n```\n## Triage\n```\n````'], ['```\n~~~\n## Triage\n```'], ['  ```\n## Triage\n  ```  '], ['```\n``` x\n## Triage\n```'],
  ])('a heading in a code block is text: %j', block => {
    expect(sectionsOf(`Before.\n${block}\nAfter.\n## Triage\nAsk.\n`)).toEqual({ text: `Before.\n${block}\nAfter.`, triage: 'Ask.' });
  });

  test.each([
    ['- ```sh\n  ## Triage\n  ```'], ['* ~~~\n  ## Triage\n  ~~~'], ['10. ```sh\n    bun test\n    ```'], ['  - ```sh\n    bun test\n    ```'], ['- 1. ```sh\n     bun test\n     ```'], ['-\t```sh\n\tbun test\n\t```'],
    ['- ```sh\n\n  ## Triage\n\n  ```\n- next'], ['- ```sh\n  bun test'],
  ])('a code block that opens on the line of a list item ends with it: %j', block => {
    expect(sectionsOf(`${block}\n## Triage\nAsk.\n## Worker: bugfix\nTest.\n`)).toEqual({ text: block, triage: 'Ask.', workers: { bugfix: 'Test.' } });
  });

  test('control: a line of code in a sentence opens no block', () => {
    expect(sectionsOf('``` a ``` b\n## Triage\nAsk.\n')).toEqual({ text: '``` a ``` b', triage: 'Ask.' });
  });

  test('line endings of Windows, and a mark at the start of the file', () => {
    expect(sectionsOf('\uFEFF## Triage\r\nOne.\r\nTwo.\r\n## Worker: a\r\nA.\r\n')).toEqual({ triage: 'One.\nTwo.', workers: { a: 'A.' } });
  });

  test('an empty file, blank lines, and headings with nothing under them say nothing', () => {
    for (const text of ['', '\n \n\t\n', '## Triage\n\n## Worker: a\n']) expect(sectionsOf(text)).toEqual({});
  });

  test('a worker with a name that means something to JavaScript is a name', () => {
    expect(JSON.stringify(sectionsOf('## Worker: __proto__\nA.\n## Worker: constructor\nB.\n'))).toBe('{"workers":{"__proto__":"A.","constructor":"B."}}');
  });

  test('a line made to take long does not', () => {
    const began = performance.now();
    for (const line of [`## a${' '.repeat(60_000)}b`, `## ${'# '.repeat(30_000)}`, `## ${'#'.repeat(60_000)}x`, `\`\`\`${' '.repeat(60_000)}x`, `${'- '.repeat(30_000)}x`, '\n'.repeat(60_000)]) sectionsOf(line);
    expect(performance.now() - began).toBeLessThan(2_000);
  });
});

describe('docs/wozka-md.md', () => {
  const doc = readFileSync(join(import.meta.dir, '..', 'docs', 'wozka-md.md'), 'utf8');

  test('its example is read as the doc says', () => {
    const example = /````markdown\n([\s\S]*?)````/.exec(doc)![1]!;
    const shown = JSON.parse(/```json\n([\s\S]*?)```/.exec(doc)![1]!) as Instructions;
    const { triage, ...work } = sectionsOf(example);
    expect(triage).toContain('billing');
    expect(shown.instructions.find(({ from, folder }) => from === REPO && folder === '.')).toEqual({ from: REPO, folder: '.', ...work });
  });

  test('its limits are those of the code', () => {
    expect(doc).toContain(`larger than ${WOZKA_MD_BYTES / 1024} KB`);
    expect(doc).toContain(`${INSTRUCTIONS_CHARACTERS.toLocaleString('en')} characters`);
  });
});

/** A repo on its server and the factory's clone of it. `write` commits on the base branch. */
async function repoAt(files: Record<string, string>) {
  const upstream = await newUpstream(files);
  const layout = layoutOf(join(tempDir(), 'factory'));
  mkdirSync(layout.home);
  const options = { layout, remote: () => ({ url: upstream.url, lfsUrl: 'http://127.0.0.1:9/lfs', protocol: 'file' as const }) };
  return {
    upstream, layout, options,
    personal: (text: string | Uint8Array) => writeFileSync(layout.instructions, text),
    read: async (audience: 'work' | 'triage' = 'work', path = '') => {
      const { commit } = await fetchBase(layout, REPO, options);
      return await readInstructions(options, [{ repo: REPO, commit, path }], audience);
    },
  };
}

describe('nested files apply to their folder', () => {
  test('each with its folder, from the root to the deepest, by name within a depth', async () => {
    const at = await repoAt({ 'services/billing/WOZKA.md': 'Refunds.', 'WOZKA.md': 'Cents.', 'docs/WOZKA.md': 'Plain words.', 'services/billing/eu/WOZKA.md': 'VAT.', 'app/x/WOZKA.md': 'X.', 'README.md': 'example' });
    expect(await at.read()).toEqual({
      instructions: [
        { from: REPO, folder: '.', text: 'Cents.' }, { from: REPO, folder: 'docs', text: 'Plain words.' }, { from: REPO, folder: 'app/x', text: 'X.' },
        { from: REPO, folder: 'services/billing', text: 'Refunds.' }, { from: REPO, folder: 'services/billing/eu', text: 'VAT.' },
      ],
      notes: [],
    });
  });

  test('another spelling and other names do not count', async () => {
    const at = await repoAt({ 'wozka.md': 'a', 'docs/Wozka.md': 'b', 'MYWOZKA.md': 'c', 'WOZKA.md.bak': 'd', 'WOZKA.md.d/x.md': 'e' });
    expect(await at.read()).toEqual({ instructions: [], notes: [] });
  });

  test('the section for triage is only there for a triage', async () => {
    const at = await repoAt({ 'WOZKA.md': 'All.\n## Triage\nAsk.\n', 'a/WOZKA.md': '## Triage\nOnly this.\n' });
    expect((await at.read('work')).instructions).toEqual([{ from: REPO, folder: '.', text: 'All.' }]);
    expect((await at.read('triage')).instructions).toEqual([{ from: REPO, folder: '.', text: 'All.', triage: 'Ask.' }, { from: REPO, folder: 'a', triage: 'Only this.' }]);
  });

  test('a repo in a folder: its files have that folder before theirs', async () => {
    const at = await repoAt({ 'WOZKA.md': 'Root.', 'src/WOZKA.md': 'Source.' });
    expect((await at.read('work', 'libs/api')).instructions.map(({ folder }) => folder)).toEqual(['libs/api', 'libs/api/src']);
  });
});

describe("a developer's personal file counts least", () => {
  test('both there: the personal one first, named as the developer\'s', async () => {
    const at = await repoAt({ 'WOZKA.md': 'Cents.', 'a/WOZKA.md': 'A.' });
    at.personal('British English.\n## Triage\nAsk me.\n');
    expect((await at.read()).instructions).toEqual([{ from: DEVELOPER, folder: '.', text: 'British English.' }, { from: REPO, folder: '.', text: 'Cents.' }, { from: REPO, folder: 'a', text: 'A.' }]);
    expect((await at.read('triage')).instructions[0]).toEqual({ from: DEVELOPER, folder: '.', text: 'British English.', triage: 'Ask me.' });
  });

  test('only the personal one', async () => {
    const at = await repoAt({ 'README.md': 'example' });
    at.personal('British English.');
    expect((await at.read()).instructions).toEqual([{ from: DEVELOPER, folder: '.', text: 'British English.' }]);
  });
});

describe('unusable files are left out and said', () => {
  test('a link, in the repo and as the personal file: named, never followed, and the others count', async () => {
    const at = await repoAt({ 'WOZKA.md': 'Cents.', 'other.md': 'Behind the link.' });
    mkdirSync(join(at.upstream.dir, 'docs'));
    symlinkSync('../other.md', join(at.upstream.dir, 'docs', 'WOZKA.md'));
    await commit(at.upstream.dir, {});
    const outside = join(tempDir(), 'mine.md');
    writeFileSync(outside, 'Behind the link.');
    symlinkSync(outside, at.layout.instructions);
    expect(await at.read()).toEqual({
      instructions: [{ from: REPO, folder: '.', text: 'Cents.' }],
      notes: ["The developer's own WOZKA.md was left out: it is a link.", 'docs/WOZKA.md was left out: it is a link.'],
    });
  });

  test('not UTF-8, in the repo and as the personal file', async () => {
    const at = await repoAt({ 'README.md': 'example' });
    writeFileSync(join(at.upstream.dir, 'WOZKA.md'), new Uint8Array([0x61, 0xff, 0x62]));
    await commit(at.upstream.dir, {});
    at.personal(new Uint8Array([0x61, 0xff, 0x62]));
    expect(await at.read()).toEqual({ instructions: [], notes: ['WOZKA.md was left out: it is not text in UTF-8.', "The developer's own WOZKA.md was left out: it is not text in UTF-8."] });
  });

  test('larger than 64 KB; control: exactly 64 KB counts', async () => {
    const at = await repoAt({ 'WOZKA.md': 'a'.repeat(WOZKA_MD_BYTES), 'b/WOZKA.md': 'b'.repeat(WOZKA_MD_BYTES + 1) });
    const { instructions, notes } = await at.read();
    expect(instructions.map(({ folder, text }) => [folder, text!.length])).toEqual([['.', 65_536]]);
    expect(notes).toEqual(['b/WOZKA.md was left out: it is larger than 64 KB.']);
    at.personal('c'.repeat(WOZKA_MD_BYTES + 1));
    expect((await at.read()).notes[0]).toBe("The developer's own WOZKA.md was left out: it is larger than 64 KB.");
  });

  test('a folder in the place of the personal file', async () => {
    const at = await repoAt({ 'WOZKA.md': 'Cents.' });
    mkdirSync(at.layout.instructions);
    expect((await at.read()).notes).toEqual(["The developer's own WOZKA.md was left out: it is not a plain file."]);
  });

  test('150,000 characters: the root\'s is kept, the deepest go first, and all of them are named', async () => {
    const text = (letter: string) => letter.repeat(30_000);
    const at = await repoAt({ 'WOZKA.md': text('r'), 'a/WOZKA.md': text('a'), 'b/WOZKA.md': text('b'), 'a/b/WOZKA.md': text('c'), 'a/b/c/WOZKA.md': 'short' });
    at.personal(text('p'));
    const { instructions, notes } = await at.read();
    expect(instructions.map(({ from, folder }) => [from, folder])).toEqual([[DEVELOPER, '.'], [REPO, '.'], [REPO, 'a']]);
    expect(instructions.reduce((sum, { text }) => sum + text!.length, 0)).toBeLessThanOrEqual(INSTRUCTIONS_CHARACTERS);
    expect(notes).toEqual(['b/WOZKA.md, a/b/WOZKA.md, a/b/c/WOZKA.md were left out: all instructions together may have 100,000 characters.']);
  });

  test('the personal file goes before the root\'s', async () => {
    const at = await repoAt({ 'WOZKA.md': 'r'.repeat(60_000), 'a/WOZKA.md': 'a' });
    at.personal('p'.repeat(60_000));
    const { instructions, notes } = await at.read();
    expect(instructions.map(({ from }) => from)).toEqual([REPO]);
    expect(notes).toEqual(["The developer's own WOZKA.md, a/WOZKA.md were left out: all instructions together may have 100,000 characters."]);
  });

  test('several repos to choose from: the root\'s of each is kept before the personal file; when those alone are too much, the last by name goes', async () => {
    const at = await repoAt({ 'WOZKA.md': 'r'.repeat(40_000), 'a/WOZKA.md': 'a' });
    at.personal('p'.repeat(60_000));
    const { commit } = await fetchBase(at.layout, REPO, at.options);
    const among = (...paths: string[]) => readInstructions(at.options, paths.map(path => ({ repo: REPO, commit, path })), 'triage');
    const two = await among('acme--app', 'acme--api');
    expect(two.instructions.map(({ folder }) => folder)).toEqual(['acme--api', 'acme--app']);
    expect(two.notes).toEqual(["The developer's own WOZKA.md, acme--api/a/WOZKA.md, acme--app/a/WOZKA.md were left out: all instructions together may have 100,000 characters."]);
    const three = await among('c', 'b', 'a');
    expect(three.instructions.map(({ folder }) => folder)).toEqual(['a', 'b']);
    expect(three.notes[0]).toStartWith("c/WOZKA.md, the developer's own WOZKA.md,");
    // The root's of a submodule is one in a folder.
    const inner = await readInstructions(at.options, [{ repo: REPO, commit, path: '' }, { repo: REPO, commit, path: 'libs/api', submodule: true }], 'work');
    expect(inner.instructions.map(({ from, folder }) => [from, folder])).toEqual([[DEVELOPER, '.'], [REPO, '.']]);
  });

  test('a folder whose name has accents, in either way to write them, counts as any other', async () => {
    const at = await repoAt({ 'WOZKA.md': 'Cents.' });
    await commitRaw(at.upstream.dir, { 'cafe\u0301/WOZKA.md': 'Two signs.', 'th\u00e9/WOZKA.md': 'One sign.' });
    expect(await at.read()).toEqual({ instructions: [{ from: REPO, folder: '.', text: 'Cents.' }, { from: REPO, folder: 'cafe\u0301', text: 'Two signs.' }, { from: REPO, folder: 'th\u00e9', text: 'One sign.' }], notes: [] });
  });

  test('a name with control characters is made visible in the notes', async () => {
    const at = await repoAt({ 'README.md': 'example' });
    await commitRaw(at.upstream.dir, { 'a\u001b[31m/WOZKA.md': 'x'.repeat(WOZKA_MD_BYTES + 1) });
    expect((await at.read()).notes).toEqual(['a\\u{1b}[31m/WOZKA.md was left out: it is larger than 64 KB.']);
  });

  test('in a folder whose name is not UTF-8: named, and the others count', async () => {
    const at = await repoAt({ 'WOZKA.md': 'Cents.' });
    // The bytes of the name go to git by its standard input, as no argument can hold them here.
    const git = (args: string[], stdin?: Uint8Array) => {
      const { success, stdout, stderr } = Bun.spawnSync(['/usr/bin/git', '-C', at.upstream.dir, '-c', `user.name=${AUTHOR.name}`, '-c', `user.email=${AUTHOR.email}`, ...args], { ...(stdin && { stdin }), env: { HOME: tempDir(), PATH: '/usr/bin:/bin' } });
      if (!success) throw new Error(stderr.toString());
      return stdout.toString().trim();
    };
    const id = git(['rev-parse', 'HEAD:WOZKA.md']);
    git(['update-index', '-z', '--index-info'], Buffer.concat([Buffer.from(`100644 ${id}\tcaf`), Buffer.from([0xe9]), Buffer.from('/WOZKA.md\0')]));
    git(['commit', '--quiet', '-m', 'a name in Latin-1']);
    expect(await at.read()).toEqual({ instructions: [{ from: REPO, folder: '.', text: 'Cents.' }], notes: ['caf\uFFFD/WOZKA.md was left out: it is in a folder with a name that cannot be read as UTF-8.'] });
  });

  test('git that cannot say what the commit holds is no unusable file: it throws', async () => {
    const at = await repoAt({ 'WOZKA.md': 'Cents.' });
    await at.read();
    await expect(readInstructions(at.options, [{ repo: REPO, commit: 'f'.repeat(40), path: '' }], 'work')).rejects.toBeInstanceOf(GitError);
    await expect(readInstructions(at.options, [{ repo: 'github.com/acme/gone', commit: 'f'.repeat(40), path: '' }], 'work')).rejects.toThrow('no clone');
  });
});
