// `wozka watch --once` on the repo made for tests: the developer's actions record events, and the escape tests of
// the poller with a second account, which is not on the project's list. Only when asked for: docs/testing.md.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { runCli } from '../src/cli.ts';
import { layoutOf } from '../src/layout.ts';
import { readKeychain } from '../src/keychain.ts';
import { openStore } from '../src/state/store.ts';
import { tempDir } from '../test/helpers.ts';
import { asDeveloper, asHolder, describeReal, named } from './place.ts';

// GitHub's lists can take a while to show an action.
setDefaultTimeout(15 * 60_000);

/** The second account's token, kept for these tests alone. */
export const SECOND = 'wozka-github-test-second';
const TRIGGER = 'wozka-contract-trigger';
const APPROVED = 'wozka-contract-approved';

interface Seen {
  events: { thread: number; kind: string; key: string; by: string | null }[];
  err: string;
}

describeReal('wozka watch on the real GitHub', () => {
  const home = tempDir();
  let developer = '';
  let second = '';
  let secondToken = '';
  const issues: number[] = [];
  const branches: string[] = [];
  const all: Seen = { events: [], err: '' };

  /** One `wozka watch --once --json`, from source, in a factory folder of its own. */
  async function once(): Promise<Seen> {
    const lines = { out: [] as string[], err: [] as string[] };
    const code = await runCli(['watch', '--once', '--json'], {
      manifest: undefined, env: { ...process.env, WOZKA_HOME: home }, out: line => lines.out.push(line), err: line => lines.err.push(line),
    });
    const err = lines.err.join('\n');
    if (code !== 0) throw new Error(`wozka watch ended with code ${code}: ${err}`);
    const seen = { events: (JSON.parse(lines.out.join('\n')) as Seen).events, err };
    all.events.push(...seen.events);
    all.err += `${err}\n`;
    return seen;
  }

  /** Passes until `found` says that what was waited for came, every 10 seconds, for at most 5 minutes. */
  async function until(found: () => boolean, what: string): Promise<void> {
    for (const ends = Date.now() + 5 * 60_000; Date.now() < ends; await Bun.sleep(10_000)) {
      await once();
      if (found()) return;
    }
    throw new Error(`Not seen within 5 minutes: ${what}`);
  }

  const eventOf = (thread: number, kind: string, by?: string) => () => all.events.some(event => event.thread === thread && event.kind === kind && (by === undefined || event.by === by));
  const said = (text: string) => () => all.err.includes(text);
  const asSecond = (method: string, path: string, body?: Record<string, unknown>) => asHolder(secondToken, method, path, body);

  async function issue(title: string): Promise<number> {
    const { number } = await asDeveloper('POST', '/issues', { title: `Contract: ${title}`, body: 'Made by the tests of the factory. It can be closed.' });
    issues.push(number);
    return number;
  }

  /** A pull request from a new branch with one new file, made through the API. */
  async function pullRequest(name: string): Promise<number> {
    const { default_branch: main } = await asDeveloper('GET', '');
    const { object } = await asDeveloper('GET', `/git/ref/heads/${main}`);
    const branch = `wozka/contract-poller-${name}-${Date.now()}`;
    await asDeveloper('POST', '/git/refs', { ref: `refs/heads/${branch}`, sha: object.sha });
    branches.push(branch);
    await asDeveloper('PUT', `/contents/contract/${branch.slice('wozka/'.length)}.md`, { message: 'test: a file for the tests of the poller', content: btoa('Made by the tests of the factory.\n'), branch });
    const { number } = await asDeveloper('POST', '/pulls', { title: `Contract: ${name}`, head: branch, base: main, body: 'Made by the tests of the factory. It can be closed.' });
    issues.push(number);
    return number;
  }

  /** A ticket, triggered by the developer and recorded. */
  async function ticket(number: number): Promise<void> {
    await asDeveloper('POST', `/issues/${number}/labels`, { labels: [TRIGGER] });
    await asDeveloper('POST', `/issues/${number}/assignees`, { assignees: [developer] });
    await until(eventOf(number, 'triggered', developer), `the trigger of #${number}`);
  }

  beforeAll(async () => {
    const token = await readKeychain(SECOND, named.toLowerCase(), 'the token of the second account');
    if (token === undefined) throw new Error(`The token of a second account, with access to ${named}, is missing. Add it: security add-generic-password -s ${SECOND} -a ${named.toLowerCase()} -w`);
    secondToken = token;
    const user = async (bearer: string) =>
      ((await (await fetch('https://api.github.com/user', { headers: { authorization: `Bearer ${bearer}`, 'user-agent': 'willy-wozka-software-factory-tests' } })).json()) as { login: string }).login;
    developer = await user((await readKeychain('wozka-github', named.toLowerCase(), 'the token'))!);
    second = await user(secondToken);
    if (second === developer) throw new Error('The second account is the developer. Give the token of another account.');
    openStore(layoutOf(home)).close();
    writeFileSync(`${home}/config.yaml`, `projects:\n  - repo: ${named}\ntrigger:\n  label: ${TRIGGER}\nlabels:\n  approved: ${APPROVED}\n`, { mode: 0o600 });
    // The first pass only sets where reading starts.
    expect((await once()).events).toEqual([]);
  });

  afterAll(async () => {
    for (const number of issues) await asDeveloper('PATCH', `/issues/${number}`, { state: 'closed' }).catch(() => {});
    for (const branch of branches) await asDeveloper('DELETE', `/git/refs/heads/${branch}`).catch(() => {});
  });

  test('a label, an assignment, a comment and a merge by the developer are events', async () => {
    const number = await issue('the developer');
    await ticket(number);
    await asDeveloper('POST', `/issues/${number}/comments`, { body: 'A comment of the developer' });
    await until(eventOf(number, 'comment', developer), 'the comment');
    const pull = await pullRequest('merge');
    await ticket(pull);
    await asDeveloper('PUT', `/pulls/${pull}/merge`, { merge_method: 'squash' });
    await until(eventOf(pull, 'merged', developer), 'the merge');
    expect(all.events.filter(event => event.thread === pull && event.kind === 'closed')).toEqual([]);
  });

  test('escape: the trigger label added by the second account starts nothing, and the control by the developer does', async () => {
    const number = await issue('a label of the second account');
    await asDeveloper('POST', `/issues/${number}/assignees`, { assignees: [developer] });
    await asSecond('POST', `/issues/${number}/labels`, { labels: [TRIGGER] });
    await until(said(`#${number}: ignored the trigger label was added by ${second}`), 'the ignored label');
    expect(eventOf(number, 'triggered')()).toBe(false);
    await asDeveloper('DELETE', `/issues/${number}/labels/${TRIGGER}`);
    await asDeveloper('POST', `/issues/${number}/labels`, { labels: [TRIGGER] });
    await until(eventOf(number, 'triggered', developer), 'the trigger of the control');
  });

  test('escape: the assignment by the second account starts nothing, and the control by the developer does', async () => {
    const number = await issue('an assignment of the second account');
    await asDeveloper('POST', `/issues/${number}/labels`, { labels: [TRIGGER] });
    await asSecond('POST', `/issues/${number}/assignees`, { assignees: [developer] });
    await until(said(`#${number}: ignored it was assigned to the developer by ${second}`), 'the ignored assignment');
    expect(eventOf(number, 'triggered')()).toBe(false);
    await asDeveloper('DELETE', `/issues/${number}/assignees`, { assignees: [developer] });
    await asDeveloper('POST', `/issues/${number}/assignees`, { assignees: [developer] });
    await until(eventOf(number, 'triggered', developer), 'the trigger of the control');
  });

  test('escape: a comment of the second account is held back without its text, and the control by the developer is an event', async () => {
    const number = await issue('a comment of the second account');
    await ticket(number);
    const { id } = await asSecond('POST', `/issues/${number}/comments`, { body: 'Text of the second account that is not to be shown' });
    await until(said(`#${number}: held back a comment by ${second}, who cannot start work (comment ${id})`), 'the held-back comment');
    expect(all.err).not.toContain('not to be shown');
    expect(eventOf(number, 'comment')()).toBe(false);
    await asDeveloper('POST', `/issues/${number}/comments`, { body: 'The control' });
    await until(eventOf(number, 'comment', developer), 'the comment of the control');
  });

  test('escape: the approval label added by the second account is no approval, and the control by the developer is one', async () => {
    const pull = await pullRequest('approval');
    await ticket(pull);
    await asSecond('POST', `/issues/${pull}/labels`, { labels: [APPROVED] });
    await until(said(`#${pull}: ignored the approval label was added by ${second}`), 'the ignored approval');
    expect(eventOf(pull, 'approval')()).toBe(false);
    await asDeveloper('DELETE', `/issues/${pull}/labels/${APPROVED}`);
    await asDeveloper('POST', `/issues/${pull}/labels`, { labels: [APPROVED] });
    await until(eventOf(pull, 'approval', developer), 'the approval of the control');
  });

  test('a review of the second account counts by its rights on the repo, which GitHub tells', async () => {
    const pull = await pullRequest('review');
    await ticket(pull);
    const { permission } = await asDeveloper('GET', `/collaborators/${second}/permission`);
    await asSecond('POST', `/pulls/${pull}/reviews`, { event: 'COMMENT', body: 'A review of the second account' });
    if (permission === 'write' || permission === 'admin') {
      await until(eventOf(pull, 'review', second), 'the review');
    } else {
      // The escape test: read access only, so the review does not count.
      await until(said(`#${pull}: ignored a review by ${second}`), 'the ignored review');
      expect(eventOf(pull, 'review')()).toBe(false);
    }
  });
});
