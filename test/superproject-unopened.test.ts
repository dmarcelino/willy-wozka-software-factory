// A merge while another repo of the ticket has a change that never got a pull request, as when GitHub refused the second one:
// the ticket goes on, and nothing of that change is lost (spec superproject-pull-requests, "The ticket ends with its last
// pull request"). Beside test/superproject-end.test.ts.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openPullRequest } from '../src/host-steps/host-steps.ts';
import { runsOf } from '../src/state/runs.ts';
import { API, PLATFORM, TICKET, TITLE } from './superproject-at.ts';
import { stopSuperproject } from './superproject-at-github.ts';
import { CHANGES, inReview, isBack, isGone, type InReview } from './superproject-close-at.ts';
import { until } from './triage-at.ts';

setDefaultTimeout(120_000);
afterEach(stopSuperproject);

const script = (at: InReview, text: string) => writeFileSync(join(at.archon.home, 'steps', 'build'), text);
const builds = (at: InReview) => runsOf(at.store, TICKET).filter(({ workflow }) => workflow === 'build').map(({ state }) => state);
const open = (at: InReview) => openPullRequest(at.options, TICKET, { text: at.text('pull-request.md', 'Export orders') });

/** Ticket 12 in `build`: both repos are pushed, the API has its pull request, GitHub refused the superproject's, and the run failed. */
async function halfOpened() {
  const at = await inReview({});
  await at.propose(CHANGES, { open: false });
  at.platform.intercept = request => (request.method === 'POST' && new URL(request.url).pathname.endsWith('/pulls') ? new Response('oops', { status: 500 }) : undefined);
  await expect(open(at)).rejects.toThrow();
  at.platform.intercept = undefined;
  script(at, 'exit 1');
  await at.engine.start({ event: at.event(), workflow: 'build', wish: { repo: PLATFORM, title: TITLE } });
  await at.pass();
  expect([at.stage(), builds(at), at.api.pulls.length, at.platform.pulls.length]).toEqual(['build', ['failed'], 1, 0]);
  return at;
}

describe('a merge while another repo has a change without a pull request', () => {
  test('the ticket stays in build and wozka watch names the repo; a comment starts the work again, and the ticket ends with the second pull request', async () => {
    const at = await halfOpened();
    await at.merge(API);
    await at.pass();
    expect([at.stage(), at.issue().state, at.events('merged')]).toEqual(['build', 'open', ['done']]);
    expect(await isBack(at)).toBe(true);
    expect(await at.onGitHub(PLATFORM)).not.toBe('');
    expect(at.read('docs/orders.md')).toBe('orders\n');
    expect(at.out.at(-1)).toContain(`in ${PLATFORM} has no pull request yet`);
    expect(at.out.at(-1)).toContain('A comment');
    // Read again: it stays so.
    await at.pass();
    expect([at.stage(), builds(at)]).toEqual(['build', ['failed']]);

    script(at, 'true');
    at.platform.act.comment(12, 'Go on', 'ana');
    await at.pass();
    expect(builds(at)).toEqual(['failed', 'succeeded']);
    expect(await open(at)).toMatchObject({ pulls: [{ repo: PLATFORM, created: true }] });
    expect(at.api.pulls).toHaveLength(1);
    expect(at.stage()).toBe('review');
    await at.poll();
    await at.merge(PLATFORM);
    await at.pass();
    expect([at.stage(), at.issue().state]).toEqual(['ended', 'closed']);
    await isGone(at);
  });

  test('a run that works meanwhile is not cancelled', async () => {
    const at = await halfOpened();
    script(at, `touch "${at.mark('fixing')}"; while [ ! -f "${at.mark('go')}" ]; do sleep 0.05; done`);
    at.platform.act.comment(12, 'Go on', 'ana');
    await at.start();
    await until(at.isFixing);
    await at.merge(API);
    await at.start();
    expect(at.err.filter(line => line.includes('is cancelled'))).toEqual([]);
    at.go();
    await at.dispatcher.settled();
    expect(builds(at)).toEqual(['failed', 'succeeded']);
    await at.pass();
    expect([at.stage(), at.events('merged')]).toEqual(['build', ['done']]);
  });

  test('a person closes the issue then: the ticket ends, and the change goes', async () => {
    const at = await halfOpened();
    await at.merge(API);
    await at.pass();
    at.platform.act.close(12, 'ana');
    await at.pass();
    expect(at.stage()).toBe('ended');
    await isGone(at);
  });

  test('control: in build with a merged draft and no other change, the ticket ends', async () => {
    const at = await inReview({ 'libs/api/src/api.ts': 'new\n' }, { draft: true });
    expect(at.stage()).toBe('build');
    await at.merge(API);
    await at.pass();
    expect([at.stage(), at.issue().state]).toEqual(['ended', 'closed']);
  });
});
