// What the one sandbox of a superproject's ticket needs for all its repos: docs/superprojects.md, "The sandbox".
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import pins from '../pins.json';
import { safeMessage } from '../src/control/errors.ts';
import { NotApproved } from '../src/guard/guard.ts';
import { EXTRAS_FILE } from '../src/sandbox/extras.ts';
import { needsOfAll } from '../src/sandbox/needs.ts';
import { needsOf, type ToolVersion } from '../src/sandbox/presets.ts';
import type { RepoFiles } from '../src/worktree/clone.ts';
import { API, APP, PLATFORM } from './superproject-at.ts';
import { superprojectBox } from './superproject-box.ts';
import { exampleTools, openSites } from './ticket-factory.ts';

setDefaultTimeout(120_000);

const FILES = (files: Record<string, string>): RepoFiles => ({ names: new Map(Object.keys(files).map(name => [name, 'file'] as const)), read: async name => files[name]! });
type Repo = Record<string, string>;

/** The needs of the superproject and two submodules, from their files. `asked` is what the superproject's approved file asks for. */
const all = async ([platform, api, app]: [Repo, Repo, Repo], asked: ToolVersion[] = []) =>
  await needsOfAll(await Promise.all([[PLATFORM, platform], [API, api], [APP, app]].map(async ([repo, files], index) => {
    const read = FILES(files as Repo);
    return { repo: repo as string, files: read, needs: await needsOf(read, index === 0 ? asked : []) };
  })));
const versions = async (...args: Parameters<typeof all>) => Object.fromEntries((await all(...args)).tools.map(({ tool, version }) => [tool, version]));
const refused = async (...args: Parameters<typeof all>) => (await all(...args).then(() => undefined, (error: Error) => error))!.message;
const node = (version: string): Repo => ({ 'package.json': '{}', '.nvmrc': version });
const java = (version: string): Repo => ({ 'pom.xml': '<project/>', '.java-version': version });

describe('versions that differ are not guessed', () => {
  test('two versions of Java: refused, with both repos, files and versions, and what decides', async () => {
    const message = await refused([{}, java('17'), java('21')]);
    expect(message).toContain('versions of java');
    expect(message).toContain(`17 in ${API} (.java-version)`);
    expect(message).toContain(`21 in ${APP} (.java-version)`);
    expect(message).toContain(`${PLATFORM} can name the one to use, in ${EXTRAS_FILE}`);
    expect(message).not.toContain('zulu');
  });

  test('the superproject decides, in its approved file or in a version file, also for a tool it does not use itself', async () => {
    expect(await versions([{}, java('17'), java('21')], [{ tool: 'java', version: 'zulu-21', from: EXTRAS_FILE }])).toMatchObject({ java: 'zulu-21' });
    expect(await versions([{ '.nvmrc': '22' }, node('20'), node('24')])).toMatchObject({ node: '22' });
    // One that no repo uses is not installed for it.
    expect(await versions([{ '.nvmrc': '22' }, {}, {}])).toEqual({});
  });

  test('a longer form of the same version counts, and 2 is no short form of 20', async () => {
    expect(await versions([{}, node('20'), node('20.11.1')])).toMatchObject({ node: '20.11.1' });
    expect(await versions([{}, node('20.11.1'), node('20')])).toMatchObject({ node: '20.11.1' });
    expect(await refused([{}, node('20.1'), node('20.11.1')])).toContain('20.1 in');
    expect(await refused([{}, node('2'), node('20')])).toContain('versions of node');
  });

  test('a repo that names none takes the version of one that does, and without any it is the factory\'s', async () => {
    expect(await versions([{ 'package.json': '{}' }, node('20.11.1'), { 'package.json': '{}' }])).toMatchObject({ node: '20.11.1' });
    expect(await versions([{}, { 'package.json': '{}' }, { 'package.json': '{}' }])).toEqual({ node: pins.tools.node });
  });

  test('two kinds of Yarn without a version: refused as well', async () => {
    const yarn = { 'package.json': '{}', 'yarn.lock': '' };
    expect(await refused([{}, yarn, { ...yarn, '.yarnrc.yml': '' }])).toContain(`${pins.tools.yarn} in ${API}`);
  });

  test('refused for a ticket: no sandbox is made', async () => {
    const at = await superprojectBox({ [API]: java('17'), [APP]: java('21') });
    await expect(at.open()).rejects.toThrow('versions of java that do not agree');
    expect(await at.sbx.sandboxes()).toEqual([]);
  });
});

test('Java in one submodule and Node in the other: the tools and the registries of both', async () => {
  const { web, mise } = await exampleTools();
  const at = await superprojectBox({ [API]: { 'pom.xml': '<project/>' }, [APP]: { 'package.json': '{}' } }, { web }, { mise });
  await at.open();
  const env = at.place();
  expect(env.work!.parts.map(({ repo }) => repo)).toEqual([PLATFORM, API, APP]);
  expect(await openSites({ sbx: at.sbx, name: () => at.record()!.name })).toEqual(expect.arrayContaining(['repo.maven.apache.org', 'registry.npmjs.org']));
  expect((await all([{}, { 'pom.xml': '<project/>' }, { 'package.json': '{}' }])).presets).toEqual(['node', 'java']);
  expect(await versions([{}, { 'pom.xml': '<project/>' }, { 'package.json': '{}' }])).toEqual({ node: pins.tools.node, java: String(pins.tools.java), maven: pins.tools.maven });
});

describe('sites and tools that need approval', () => {
  const asks = (host: string) => `sites:\n  - host: ${host}\n`;
  const open = async (at: Awaited<ReturnType<typeof superprojectBox>>) => await at.open().then(() => undefined, (error: NotApproved) => error);

  test('escape: a submodule\'s sites, with only the superproject\'s file approved; control: once approved for that repo, it reaches them', async () => {
    const [own, inner] = [asks('other.acme.example'), asks('npm.acme.example')];
    const at = await superprojectBox({ [PLATFORM]: { [EXTRAS_FILE]: own }, [API]: { [EXTRAS_FILE]: inner } });
    at.approve(PLATFORM, own);
    // An approval of the same content for another repo does not count.
    at.approve(PLATFORM, inner);
    const error = await open(at);
    expect(error).toBeInstanceOf(NotApproved);
    expect(error!.message).toContain('npm.acme.example');
    expect(error!.message).toContain(`wozka approve ${API}`);
    expect(error!.message).not.toContain('other.acme.example');
    expect(await at.sbx.sandboxes()).toEqual([]);

    at.approve(API, inner);
    await at.open();
    const sites = await openSites({ sbx: at.sbx, name: () => at.record()!.name });
    expect(sites).toEqual(expect.arrayContaining(['npm.acme.example', 'other.acme.example']));
    expect(sites).not.toContain('example.com');
  });

  test('a refusal names every repo that waits, with its command, also for a session', async () => {
    const at = await superprojectBox({ [PLATFORM]: { [EXTRAS_FILE]: asks('a.acme.example') }, [API]: { [EXTRAS_FILE]: asks('b.acme.example') }, [APP]: { [EXTRAS_FILE]: asks('c.acme.example') } });
    const error = (await open(at))!;
    expect([error, ...error.others!].map(({ repo }) => repo)).toEqual([PLATFORM, API, APP]);
    for (const text of ['a.acme.example', 'b.acme.example', 'c.acme.example', `wozka approve ${API}`, `wozka approve ${APP}`]) expect(error.message).toContain(text);
    for (const repo of [API, APP]) expect(safeMessage(error)).toContain(`wozka approve ${repo}`);
    // What a file asks for is text of the repo.
    expect(safeMessage(error)).not.toContain('acme.example');
    expect((JSON.parse(JSON.stringify(error)) as NotApproved).others!.map(({ repo }) => repo)).toEqual([API, APP]);
  });

  test('a file that cannot be used names its repo', async () => {
    const at = await superprojectBox({ [API]: { [EXTRAS_FILE]: 'sites: 3\n' } });
    await expect(at.open()).rejects.toThrow(API);
    expect(await at.sbx.sandboxes()).toEqual([]);
  });
});
