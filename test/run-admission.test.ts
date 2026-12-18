// The check before a run (spec run-admission), on the state store alone. Ids and keys are made up.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { join } from 'node:path';
import { DEFAULT_LIMITS, type Limits } from '../src/config/machine.ts';
import { exec } from '../src/exec.ts';
import { layoutOf } from '../src/layout.ts';
import { admitRun } from '../src/state/admission.ts';
import { pauseOf, resume } from '../src/state/breaker.ts';
import { announceComment, confirmComment } from '../src/state/comments.ts';
import { eventsOf, type NewEvent, newEvents, recordEvent } from '../src/state/events.ts';
import { openStore, type Store } from '../src/state/store.ts';
import { recordTicket } from '../src/state/tickets.ts';
import { tempDir } from './helpers.ts';

setDefaultTimeout(30_000);

const TICKET = { tracker: 'github.com/acme/webshop', key: '12' };
const sha = (text: string) => new Bun.CryptoHasher('sha256').update(text).digest('hex');
const event = (key: string, more: Partial<NewEvent> = {}): NewEvent => ({
  tracker: TICKET.tracker, key, ticket: TICKET, thread: '12', kind: 'comment', actor: 501, happenedAt: '2026-01-05T08:00:01Z', via: 'comment', ...more,
});

function ready(): { home: string; store: Store } {
  const home = tempDir();
  const store = openStore(layoutOf(home));
  recordTicket(store, TICKET);
  return { home, store };
}

/** The id of the event with this key. */
const idOf = (store: Store, key: string) => eventsOf(store, TICKET).find(event => event.key === key)!.id;

describe('an event starts at most one run', () => {
  test('admitted once, then refused as handled, and the event is done', () => {
    const { store } = ready();
    recordEvent(store, event('comment-6001', { comment: 'comment-6001' }));
    const id = idOf(store, 'comment-6001');
    expect(admitRun(store, id, DEFAULT_LIMITS)).toMatchObject({ admitted: true, event: { state: 'done' } });
    expect(admitRun(store, id, DEFAULT_LIMITS)).toMatchObject({ admitted: false, why: 'handled' });
    expect(newEvents(store)).toEqual([]);
  });

  test('two processes, one run: of two that ask at the same moment, exactly one is admitted', async () => {
    const { home, store } = ready();
    recordEvent(store, event('comment-6001', { comment: 'comment-6001' }));
    const id = idOf(store, 'comment-6001');
    const src = join(import.meta.dir, '..', 'src');
    const moment = Date.now() + 800;
    const script = `
      import { layoutOf } from '${src}/layout.ts';
      import { openStore } from '${src}/state/store.ts';
      import { admitRun } from '${src}/state/admission.ts';
      import { DEFAULT_LIMITS } from '${src}/config/machine.ts';
      const store = openStore(layoutOf(${JSON.stringify(home)}));
      while (Date.now() < ${moment}) {}
      const result = admitRun(store, ${id}, DEFAULT_LIMITS);
      console.log(result.admitted ? 'admitted' : result.why);`;
    const answers = await Promise.all([0, 1].map(() => exec(process.execPath, ['--no-env-file', '-e', script], { cwd: '/', env: {}, timeoutMs: 20_000 })));
    expect(answers.map(({ stdout }) => stdout.trim()).sort()).toEqual(['admitted', 'handled']);
  });

  test('an event that is not recorded is an error', () => {
    const { store } = ready();
    expect(() => admitRun(store, 999, DEFAULT_LIMITS)).toThrow('no event 999');
  });
});

describe('whose a comment is, checked before the run', () => {
  test('recognised between the poller and the run: refused, and set aside', () => {
    const { store } = ready();
    recordEvent(store, event('comment-6001', { comment: 'comment-6001' }));
    const announced = { ticket: TICKET, thread: TICKET, fingerprint: sha('Which colour?') };
    announceComment(store, announced);
    // Recognised by the confirm, which also sets the event aside: the check finds it handled.
    confirmComment(store, announced, 'comment-6001');
    expect(admitRun(store, idOf(store, 'comment-6001'), DEFAULT_LIMITS)).toMatchObject({ admitted: false, why: 'handled', event: { state: 'set-aside' } });
  });

  test('a comment known as own whose event is still new: the check itself refuses it and sets it aside', () => {
    const { store } = ready();
    const announced = { ticket: TICKET, thread: TICKET, fingerprint: sha('Which colour?') };
    announceComment(store, announced);
    confirmComment(store, announced, 'comment-6001');
    // An event recorded after the confirm, as a poller of another version or a mistake might.
    recordEvent(store, event('comment-6001', { comment: 'comment-6001' }));
    expect(admitRun(store, idOf(store, 'comment-6001'), DEFAULT_LIMITS)).toMatchObject({ admitted: false, why: 'own', event: { state: 'set-aside' } });
    expect(eventsOf(store, TICKET)[0]!.state).toBe('set-aside');
  });

  test('an approval that a comment caused is refused the same way, whatever its key', () => {
    const { store } = ready();
    const announced = { ticket: TICKET, thread: TICKET, fingerprint: sha('ok') };
    announceComment(store, announced);
    confirmComment(store, announced, 'comment-6002');
    recordEvent(store, event('approval-comment-6002', { kind: 'approval', comment: 'comment-6002', commit: 'a'.repeat(40) }));
    expect(admitRun(store, idOf(store, 'approval-comment-6002'), DEFAULT_LIMITS)).toMatchObject({ admitted: false, why: 'own' });
  });

  test('control: a comment of the developer is admitted', () => {
    const { store } = ready();
    recordEvent(store, event('comment-6003', { comment: 'comment-6003' }));
    expect(admitRun(store, idOf(store, 'comment-6003'), DEFAULT_LIMITS).admitted).toBe(true);
  });
});

describe('a paused ticket admits nothing', () => {
  const limits: Limits = { runs: { hour: 1, day: 20 }, comments: { hour: 10, day: 40 } };

  test('over the limit: not admitted, the ticket paused, and the event still new after resume', () => {
    const { store } = ready();
    recordEvent(store, event('comment-1', { comment: 'comment-1' }));
    recordEvent(store, event('comment-2', { comment: 'comment-2' }));
    expect(admitRun(store, idOf(store, 'comment-1'), limits).admitted).toBe(true);
    const second = admitRun(store, idOf(store, 'comment-2'), limits);
    expect(second).toMatchObject({ admitted: false, why: 'paused', event: { state: 'new' } });
    expect(pauseOf(store, TICKET)?.reason).toBe('runs');
    // Paused, nothing is admitted, and the event waits.
    expect(admitRun(store, idOf(store, 'comment-2'), limits)).toMatchObject({ admitted: false, why: 'paused' });
    expect(resume(store, TICKET)).toEqual({ wasPaused: true, waiting: 1 });
    expect(newEvents(store).map(({ key }) => key)).toEqual(['comment-2']);
    expect(admitRun(store, idOf(store, 'comment-2'), limits).admitted).toBe(true);
  });

  test('the defaults: five runs an hour', () => {
    const { store } = ready();
    for (let n = 1; n <= 6; n++) recordEvent(store, event(`comment-${n}`, { comment: `comment-${n}` }));
    const results = newEvents(store).map(({ id }) => admitRun(store, id, DEFAULT_LIMITS).admitted);
    expect(results).toEqual([true, true, true, true, true, false]);
  });
});
