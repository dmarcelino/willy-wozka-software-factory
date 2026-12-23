// How a ticket with several repos ends when not all of its pull requests were merged. All merged:
// test/superproject-end.test.ts. A kill is what it leaves: the steps before it were done, and the ones after it were not.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { closeTicket, startOver } from '../src/close/close.ts';
import { eventsOf } from '../src/state/events.ts';
import { endRun, recordRunIn } from '../src/state/runs.ts';
import { moveTicket } from '../src/state/tickets.ts';
import { API, PLATFORM, TICKET } from './superproject-at.ts';
import { stopSuperproject } from './superproject-at-github.ts';
import { inReview, isGone, type InReview } from './superproject-close-at.ts';
import { until } from './triage-at.ts';

setDefaultTimeout(120_000);
afterEach(stopSuperproject);

const link = (repo: string, number = 101) => `https://${repo}/pull/${number}`;
/** A line of the comment on how each pull request ended. A link goes out with its address written out. */
const line = (repo: string, how: string) => `- [${link(repo)}](<${link(repo)}>): ${how}\n`;
const eventOf = (at: InReview, kind: string) => eventsOf(at.store, TICKET).filter(event => event.kind === kind).at(-1)!;

describe('some were merged and some were not', () => {
  test.each(['merge last', 'close last'])('%s: the ticket ends, the issue stays open, and one comment links each with how it ended', async order => {
    const at = await inReview();
    if (order === 'merge last') at.api.act.close(101, 'bob');
    else await at.merge(API);
    await at.pass();
    if (order === 'merge last') await at.merge(PLATFORM);
    else at.platform.act.close(101, 'bob');
    await at.pass();
    expect(at.stage()).toBe('ended');
    expect(at.issue().state).toBe('open');
    const [api, platform] = order === 'merge last' ? ['closed without a merge', 'merged'] : ['merged', 'closed without a merge'];
    expect(at.said(PLATFORM)).toHaveLength(1);
    expect(at.said(PLATFORM)[0]).toMatchObject({ number: 12 });
    expect(at.said(PLATFORM)[0]!.body).toContain(line(API, api!));
    expect(at.said(PLATFORM)[0]!.body).toContain(line(PLATFORM, platform!));
    await isGone(at);
  });

  test('killed after the comment was posted: the next pass ends the ticket with no second comment', async () => {
    const at = await inReview();
    at.api.act.close(101, 'bob');
    await at.pass();
    await at.merge(PLATFORM);
    await at.poll();
    await expect(closeTicket({ ...at.close, engine: { ...at.engine, forget: async () => { throw new Error('killed'); } } as never }, TICKET, [eventOf(at, 'merged')])).rejects.toThrow('killed');
    expect(at.said(PLATFORM)).toHaveLength(1);
    expect(at.stage()).toBe('review');
    await at.pass();
    expect(at.stage()).toBe('ended');
    expect(at.said(PLATFORM)).toHaveLength(1);
  });

  test('how one ended was not recorded, by an earlier version: it does not count as merged, and the comment says so', async () => {
    const at = await inReview();
    at.api.act.close(101, 'bob');
    await at.pass();
    at.store.transaction(db => db.run("UPDATE thread SET outcome = NULL WHERE tracker = ? AND key = '101'", [API]));
    await at.merge(PLATFORM);
    await at.pass();
    expect(at.stage()).toBe('ended');
    expect(at.issue().state).toBe('open');
    expect(at.said(PLATFORM)[0]!.body).toContain(line(API, 'closed, and how is not known'));
  });
});

describe('none was merged', () => {
  test('the ticket starts over, and one comment on the issue links all', async () => {
    const at = await inReview();
    at.api.act.close(101, 'bob');
    await at.pass();
    at.platform.act.close(101, 'bob');
    await at.pass();
    expect(at.stage()).toBe('questions');
    expect(at.said(PLATFORM)).toHaveLength(1);
    expect(at.said(PLATFORM)[0]!.body).toContain(link(API));
    expect(at.said(PLATFORM)[0]!.body).toContain(link(PLATFORM));
    expect(at.issue().state).toBe('open');
    expect(at.events('closed')).toEqual(['done', 'done']);
    await isGone(at);
  });

  test('both closed in one pass during a fix run: the run is cancelled, and the ticket starts over once', async () => {
    const at = await inReview();
    at.holding();
    await at.platform.act.review(101, 'bob', 'COMMENTED', { body: 'One' });
    await at.start();
    await until(at.isFixing);
    at.api.act.close(101, 'bob');
    at.platform.act.close(101, 'bob');
    await at.pass();
    await at.pass();
    expect(at.runs()).toEqual(['cancelled']);
    expect(at.stage()).toBe('questions');
    expect(at.said(PLATFORM)).toHaveLength(1);
    expect([...at.events('closed'), ...at.events('review')]).toEqual(['done', 'done', 'done']);
  });

  test('killed after the comment was posted: the next pass posts no second one', async () => {
    const at = await inReview();
    at.api.act.close(101, 'bob');
    at.platform.act.close(101, 'bob');
    await at.poll();
    await expect(startOver({ ...at.close, engine: { ...at.engine, forget: async () => { throw new Error('killed'); } } as never }, TICKET, eventOf(at, 'closed'))).rejects.toThrow('killed');
    expect(at.said(PLATFORM)).toHaveLength(1);
    await at.pass();
    expect(at.stage()).toBe('questions');
    expect(at.said(PLATFORM)).toHaveLength(1);
  });

  test('after a start over, the pull requests of the earlier work count for nothing: all of the new ones merged closes the issue', async () => {
    const at = await inReview();
    at.api.act.close(101, 'bob');
    at.platform.act.close(101, 'bob');
    await at.pass();
    expect(at.stage()).toBe('questions');
    // The triage of the comment that asks for a change, and the work it routes.
    at.platform.act.comment(12, 'Do it in another way', 'ana');
    await at.poll();
    const run = at.store.transaction(db => recordRunIn(db, TICKET, eventOf(at, 'comment').id, 'triage'));
    endRun(at.store, run, 'succeeded', undefined, db => db.run("UPDATE event SET state = 'done' WHERE id = ?", [eventOf(at, 'comment').id]));
    moveTicket(at.store, TICKET, 'questions', 'spec');
    moveTicket(at.store, TICKET, 'spec', 'build');
    await at.open();
    await at.propose({ 'libs/api/src/api.ts': 'other\n', 'docs/orders.md': 'other\n' });
    await at.poll();
    await at.merge(API);
    await at.pass();
    expect(at.stage()).toBe('review');
    await at.merge(PLATFORM);
    await at.pass();
    expect(at.stage()).toBe('ended');
    expect(at.issue()).toMatchObject({ state: 'closed', state_reason: 'completed' });
    expect(at.said(PLATFORM).filter(({ body }) => body.includes('/pull/'))).toHaveLength(1);
  });
});
