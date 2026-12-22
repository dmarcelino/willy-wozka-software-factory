// `wozka start` against the real GitHub: docs/testing.md. It makes issues in the repo for tests, and closes them.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { runCli } from '../src/cli.ts';
import { start } from '../src/cli/start.ts';
import { GitHub } from '../src/github/api.ts';
import { layoutOf } from '../src/layout.ts';
import { newMemory, readRepo } from '../src/poller/read.ts';
import { readRecord } from '../src/poller/thread.ts';
import { eventsOf } from '../src/state/events.ts';
import { openStore } from '../src/state/store.ts';
import { findTicket } from '../src/state/tickets.ts';
import { tempDir } from '../test/helpers.ts';
import { asDeveloper, describeReal, named, realGitHub, tokens } from './place.ts';

setDefaultTimeout(120_000);

describeReal('wozka start on the real GitHub', () => {
  const made: number[] = [];
  afterAll(async () => {
    for (const number of made) await realGitHub().acts.close(number);
  });

  test('an issue without a label is a ticket, GitHub is not changed, and the next pass takes its record', async () => {
    const { acts } = realGitHub();
    const layout = layoutOf(tempDir());
    writeFileSync(layout.config, `projects:\n  - repo: ${named}\n`, { mode: 0o600 });
    const store = openStore(layout);
    const number = await acts.issue('Started by the tests of the factory');
    made.push(number);
    const before = await acts.comment(number, 'A comment from before the start.');
    // In the second of the start, or the one before, a comment is held back.
    await Bun.sleep(2_500);
    const issue = await asDeveloper('GET', `/issues/${number}`);

    const out: string[] = [];
    const wozka = (...args: string[]) => runCli(args, { manifest: undefined, env: { WOZKA_HOME: layout.home }, out: line => out.push(line), err: line => out.push(line) }, [start]);
    expect(await wozka('start', `https://${named}/issues/${number}`)).toBe(0);
    expect(out.join('\n')).toContain('Started by the tests of the factory');
    const ref = { tracker: findTicket(store, { tracker: named, key: String(number) })?.tracker ?? named, key: String(number) };
    const [event, ...others] = eventsOf(store, ref);
    expect(others).toEqual([]);
    expect(event).toMatchObject({ kind: 'triggered', via: 'terminal', key: `trigger-${issue.id}` });

    // Nothing was written: no label, nobody assigned, no comment, and the time of the last change is the same.
    const after = await asDeveloper('GET', `/issues/${number}`);
    expect([after.labels, after.assignees, after.comments, after.updated_at]).toEqual([[], [], 1, issue.updated_at]);

    const gitHub = new GitHub({ repo: named, tokens });
    await readRepo({ repo: named, gitHub, store, layout, who: { developer: event!.actor!, people: new Set() }, labels: { trigger: 'wozka', approved: 'approved', mode: 'label+assignee' }, memory: newMemory(), say: () => {} });
    expect(readRecord({ store, layout } as Parameters<typeof readRecord>[0], ref)?.comments.map(({ id }) => id)).toEqual([before]);

    await acts.close(number);
    const closed = await acts.issue('Closed before it is started, by the tests of the factory');
    made.push(closed);
    await acts.close(closed);
    expect(await wozka('start', `${named}/${closed}`)).toBe(1);
    expect(findTicket(store, { tracker: named, key: String(closed) })).toBeUndefined();
    store.close();
  });
});
