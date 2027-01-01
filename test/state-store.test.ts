import { Database } from 'bun:sqlite';
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { exec } from '../src/exec.ts';
import { type Journal, writeJournal } from '../src/journal.ts';
import { layoutOf } from '../src/layout.ts';
import { approvalsOf, approve, isApproved, revoke } from '../src/state/approvals.ts';
import { claimNotice, count, Paused, pauseOf, pausedTickets, resume } from '../src/state/breaker.ts';
import { DEFAULT_BUDGET, DEFAULT_LIMITS, type Limits } from '../src/config/machine.ts';
import { announceComment, confirmComment, isOwnComment, openAnnouncements, pendingAnnouncements, seenUnconfirmed, UNCOUNTED, withdrawComment } from '../src/state/comments.ts';
import { allSandboxes, changeSandbox, findSandbox, forgetSandbox, recordSandbox } from '../src/state/sandboxes.ts';
import { copyStore, openStore, STEPS, type Store } from '../src/state/store.ts';
import { findTicket, moveTicket, openTickets, recordTicket, type Ref } from '../src/state/tickets.ts';
import { holdOf, recordPlan } from '../src/state/plan.ts';
import { recordUsage, usageByRun, usageOf } from '../src/state/usage.ts';
import { findWorktree, forgetWorktree, recordWorktree, setWorktreeState, ticketIn, worktreesOf } from '../src/state/worktrees.ts';
import { askCancel, endRun, latestRun, recordRunIn, runOf, runningRuns, setEngineId, setWait } from '../src/state/runs.ts';
import { claimTicketNotice, forgetTicketNotice, isTicketNoticeSaid, routeTicketIn } from '../src/state/notices.ts';
import { countViaIn, eventsOf, feedOf, finishEvent, finishEventIn, isKnownEvent, keepFeedIn, type NewEvent, newEvents, recordEvent, recordEventIn, setAsideIn } from '../src/state/events.ts';
import { findThread, openPullRequestsIn, recordThread, setThreadOpen, threadsOf } from '../src/state/threads.ts';
import { beginSpecIn, closeSpecIn, findSpec, recordDeveloperSpecIn, recordSpecPullIn, recordSpecPushedAtIn, recordSpecPushIn, recordSpecTakenIn } from '../src/spec/records.ts';
import { beginFixIn, findFix, recordFixPullIn, recordFixPushIn, recordFixSendIn } from '../src/pull/fix.ts';
import { findPull, recordPullIn } from '../src/pull/records.ts';
import { tempDir } from './helpers.ts';

setDefaultTimeout(30_000);

const TICKET = { tracker: 'github.com/acme/webshop', key: '12' };
const PR = { tracker: 'github.com/acme/webshop', key: '13' };
/** When a thread was recorded, by GitHub's clock. */
const AT = '2026-01-05T08:00:00Z';
const sha = (text: string) => new Bun.CryptoHasher('sha256').update(text).digest('hex');

/** A factory folder with nothing in it but what a test puts there. */
const place = () => layoutOf(tempDir());

/** Runs code in a process of its own, with everything of the state in scope and the folder as `layout`. */
function run(home: string, code: string) {
  const src = join(import.meta.dir, '..', 'src');
  const script = `
    import { layoutOf } from '${src}/layout.ts';
    import { announceComment } from '${src}/state/comments.ts';
    import { openStore, STEPS } from '${src}/state/store.ts';
    import { moveTicket, recordTicket } from '${src}/state/tickets.ts';
    import { finishEvent, keepFeedIn, recordEvent, recordEventIn } from '${src}/state/events.ts';
    import { count, Paused } from '${src}/state/breaker.ts';
    import { askCancel, endRun, runOf } from '${src}/state/runs.ts';
    const layout = layoutOf(${JSON.stringify(home)});
    const at = moment => { while (Date.now() < moment) {} };
    const die = () => process.kill(process.pid, 'SIGKILL');
    ${code}`;
  return exec(process.execPath, ['--no-env-file', '-e', script], { cwd: '/', env: {}, timeoutMs: 20_000 });
}

describe('store', () => {
  test('a missing file becomes an empty store that only the user can read', () => {
    const layout = place();
    const store = openStore(layout);
    expect(openTickets(store)).toEqual([]);
    expect(statSync(layout.state).mode & 0o777).toBe(0o600);
    recordTicket(store, TICKET);
    store.close();
    rmSync(layout.state);
    expect(openTickets(openStore(layout))).toEqual([]);
  });

  test('what was recorded is there after a crash, and half a change is not', async () => {
    const layout = place();
    const result = await run(layout.home, `
      const store = openStore(layout);
      recordTicket(store, { tracker: 'a', key: '1' });
      store.transaction(db => {
        db.run("UPDATE ticket SET stage = 'build'");
        db.run("INSERT INTO ticket (tracker, key, stage, created_at, changed_at) VALUES ('a', '2', 'triage', '', '')");
        die();
      });`);
    expect(result.code).toBeNull();
    expect(openTickets(openStore(layout))).toMatchObject([{ tracker: 'a', key: '1', stage: 'triage' }]);
  });

  test('a process waits for its turn, and gives up after the time limit without having changed anything', async () => {
    const layout = place();
    const store = openStore(layout);
    const other = new Database(layout.state);
    other.run('BEGIN IMMEDIATE');
    const impatient = openStore(layout, { waitMs: 50 });
    expect(() => recordTicket(impatient, TICKET)).toThrow(`Another process of the factory is using ${layout.state}. Nothing was changed.`);
    const waiting = run(layout.home, `recordTicket(openStore(layout), { tracker: 'b', key: '1' });`);
    await Bun.sleep(500);
    other.run('COMMIT');
    expect(await waiting).toMatchObject({ code: 0, stderr: '' });
    expect(openTickets(store)).toMatchObject([{ tracker: 'b', key: '1' }]);
  });

  test('several processes that start at the same moment without a store all get their record in', async () => {
    const layout = place();
    const moment = Date.now() + 1000;
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) => run(layout.home, `at(${moment}); recordTicket(openStore(layout), { tracker: 'a', key: '${i}' });`))
    );
    expect(results.map(({ code, stderr }) => ({ code, stderr }))).toEqual(Array(5).fill({ code: 0, stderr: '' }));
    expect(openTickets(openStore(layout))).toHaveLength(5);
  });

  test('a copy holds what is finished, and nothing that is not', () => {
    const layout = place();
    recordTicket(openStore(layout), TICKET);
    const other = new Database(layout.state);
    other.run('BEGIN IMMEDIATE');
    other.run("UPDATE ticket SET stage = 'build'");
    const copy = layoutOf(tempDir());
    copyStore(layout.state, copy.state);
    other.run('COMMIT');
    expect(findTicket(openStore(copy), TICKET)?.stage).toBe('triage');
    expect(findTicket(openStore(layout), TICKET)?.stage).toBe('build');
  });
});

describe('a store of another version', () => {
  const NEXT = [...STEPS, 'ALTER TABLE ticket ADD COLUMN note TEXT', "CREATE TABLE extra (id INTEGER) STRICT; INSERT INTO extra VALUES (1)"];

  test('an older one is brought up to date and keeps what it holds', () => {
    const layout = place();
    const before = recordTicket(openStore(layout), TICKET);
    const store = openStore(layout, { steps: NEXT });
    expect(findTicket(store, TICKET)).toEqual(before);
    expect(store.transaction(db => db.query('SELECT id FROM extra').all())).toEqual([{ id: 1 }]);
    store.close();
    // The steps are not done twice.
    openStore(layout, { steps: NEXT });
  });

  test('killed halfway, it is as it was, and the next attempt completes', async () => {
    const layout = place();
    const store = openStore(layout);
    recordTicket(store, TICKET);
    store.close();
    const killed = await run(layout.home, `
      const steps = [...STEPS, 'ALTER TABLE ticket ADD COLUMN note TEXT', 'CREATE TABLE extra (id INTEGER) STRICT'];
      // Dies when the last step is asked for, after the first one was done.
      steps.slice = from => (function* () { yield steps[from]; die(); })();
      openStore(layout, { steps });`);
    expect(killed.code).toBeNull();
    const same = openStore(layout);
    expect(same.transaction(db => db.query("SELECT name FROM pragma_table_info('ticket') WHERE name = 'note'").all())).toEqual([]);
    same.close();
    expect(findTicket(openStore(layout, { steps: NEXT }), TICKET)).toBeDefined();
  });

  test('a newer one is refused and unchanged', () => {
    const layout = place();
    openStore(layout, { steps: NEXT }).close();
    const before = readFileSync(layout.state);
    expect(() => openStore(layout)).toThrow('was changed by a newer version of the factory');
    expect(readFileSync(layout.state).equals(before)).toBe(true);
  });

  test('a process that still runs the older version is stopped at its next call', () => {
    const layout = place();
    const older = openStore(layout);
    openStore(layout, { steps: NEXT }).close();
    const before = readFileSync(layout.state);
    expect(() => recordTicket(older, TICKET)).toThrow('was changed by a newer version of the factory');
    expect(() => openTickets(older)).toThrow('was changed by a newer version of the factory');
    expect(readFileSync(layout.state).equals(before)).toBe(true);
  });

  describe.each(['preparing', 'switching', 'returning', 'finishing'] as Journal['step'][])('while an update is at "%s"', step => {
    const duringUpdate = () => {
      const layout = place();
      return { layout, begin: () => writeJournal(layout.journal, { step, from: '1.0.0', to: '2.0.0' }) };
    };

    test('a missing store is not made', () => {
      const { layout, begin } = duringUpdate();
      begin();
      expect(() => openStore(layout)).toThrow('Run `wozka update` to finish or undo it');
      expect(existsSync(layout.state)).toBe(false);
    });

    test('an older one is not changed, and one of the same form works', () => {
      const { layout, begin } = duringUpdate();
      openStore(layout).close();
      begin();
      const before = readFileSync(layout.state);
      expect(() => openStore(layout, { steps: NEXT })).toThrow('Run `wozka update` to finish or undo it');
      expect(readFileSync(layout.state).equals(before)).toBe(true);
      const store = openStore(layout);
      recordTicket(store, TICKET);
      expect(findTicket(store, TICKET)).toBeDefined();
    });
  });
});

describe('a damaged store is named and left alone', () => {
  const expectDamaged = (path: string, use: () => unknown) => {
    const before = readFileSync(path);
    expect(use).toThrow(`${path} is damaged, and there is no backup. Move it away to start with an empty state`);
    expect(readFileSync(path).equals(before)).toBe(true);
  };

  test('other content', () => {
    const layout = place();
    writeFileSync(layout.state, 'This is not a database. '.repeat(500));
    expectDamaged(layout.state, () => openStore(layout));
    expectDamaged(layout.state, () => copyStore(layout.state, join(tempDir(), 'copy.db')));
  });

  test('a damaged page', () => {
    const layout = place();
    const store = openStore(layout);
    store.transaction(db => {
      for (let i = 0; i < 500; i++) db.run("INSERT INTO ticket (tracker, key, stage, created_at, changed_at) VALUES ('a', ?, 'triage', '', '')", [String(i)]);
    });
    store.close();
    // Everything after the first page, which holds the form. Nothing can be read from the tables then.
    const bytes = readFileSync(layout.state);
    bytes.fill(0xff, 4096);
    writeFileSync(layout.state, bytes);
    expectDamaged(layout.state, () => openTickets(openStore(layout)));
    expectDamaged(layout.state, () => copyStore(layout.state, join(tempDir(), 'copy.db')));
  });
});

describe('tickets', () => {
  const opened = (): Store => openStore(place());

  test('are recorded once, whatever the case, and per tracker', () => {
    const store = opened();
    const first = recordTicket(store, TICKET);
    expect(first).toMatchObject({ ...TICKET, stage: 'triage' });
    moveTicket(store, TICKET, 'triage', 'build');
    expect(recordTicket(store, { tracker: 'github.com/Acme/Webshop', key: '12' })).toMatchObject({ ...TICKET, stage: 'build', createdAt: first.createdAt });
    recordTicket(store, { tracker: 'acme.atlassian.net', key: 'PLAT-7' });
    expect(findTicket(store, { tracker: 'ACME.atlassian.net', key: 'plat-7' })?.key).toBe('PLAT-7');
    recordTicket(store, { tracker: 'github.com/acme/app', key: '12' });
    expect(openTickets(store)).toHaveLength(3);
    expect(findTicket(store, { tracker: 'github.com/acme/app', key: '99' })).toBeUndefined();
  });

  test('that have ended are not among the open ones', () => {
    const store = opened();
    recordTicket(store, TICKET);
    recordTicket(store, PR);
    expect(moveTicket(store, PR, 'triage', 'ended')).toBe(true);
    expect(openTickets(store).map(({ key, stage }) => [key, stage])).toEqual([['12', 'triage']]);
    expect(findTicket(store, PR)?.stage).toBe('ended');
  });

  test('move only from the stage that is named', async () => {
    const store = opened();
    const { changedAt } = recordTicket(store, TICKET);
    await Bun.sleep(5);
    expect(moveTicket(store, TICKET, 'questions', 'build')).toBe(false);
    expect(findTicket(store, TICKET)).toMatchObject({ stage: 'triage', changedAt });
    expect(moveTicket(store, TICKET, 'triage', 'questions')).toBe(true);
    const moved = findTicket(store, TICKET)!;
    expect(moved.stage).toBe('questions');
    expect(moved.changedAt > changedAt).toBe(true);
    expect(() => moveTicket(store, PR, 'triage', 'build')).toThrow('Ticket 13 of github.com/acme/webshop is not recorded');
  });

  test('of two processes that take the same step at the same moment, exactly one does', async () => {
    const layout = place();
    const store = openStore(layout);
    for (let round = 0; round < 5; round++) {
      const ticket = { tracker: 'a', key: String(round) };
      recordTicket(store, ticket);
      moveTicket(store, ticket, 'triage', 'spec-approval');
      const moment = Date.now() + 700;
      const code = `const store = openStore(layout); at(${moment}); console.log(moveTicket(store, ${JSON.stringify(ticket)}, 'spec-approval', 'build'));`;
      const answers = await Promise.all([run(layout.home, code), run(layout.home, code)]);
      expect(answers.map(({ stdout }) => stdout.trim()).sort()).toEqual(['false', 'true']);
      expect(findTicket(store, ticket)?.stage).toBe('build');
    }
  });

  test('in a stage this version does not know are an error', () => {
    const store = opened();
    recordTicket(store, TICKET);
    store.transaction(db => db.run("UPDATE ticket SET stage = 'lunch'"));
    expect(() => openTickets(store)).toThrow('is in a stage this version does not know: lunch');
    expect(() => findTicket(store, TICKET)).toThrow('lunch');
  });
});

describe('own comments', () => {
  const text = sha('Which browsers should this support?');
  function opened() {
    const store = openStore(place());
    recordTicket(store, TICKET);
    return store;
  }
  const leftOver = (store: Store) => store.transaction(db => db.query('SELECT id FROM announced_comment').all());
  /** Announces a comment and returns what was announced. */
  function announce(store: Store, thread = TICKET, fingerprint = text) {
    const comment = { ticket: TICKET, thread, fingerprint };
    announceComment(store, comment);
    return comment;
  }

  test('are known by their id, also when the text was edited', () => {
    const store = opened();
    confirmComment(store, announce(store), 'comment-1');
    expect(isOwnComment(store, TICKET, { id: 'comment-1', fingerprint: sha('edited') })).toBe(true);
    // Ids of comments tell upper and lower case apart, names of repos do not.
    expect(isOwnComment(store, { ...TICKET, tracker: 'github.com/Acme/Webshop' }, { id: 'comment-1', fingerprint: text })).toBe(true);
    expect(isOwnComment(store, TICKET, { id: 'COMMENT-1', fingerprint: text })).toBe(false);
  });

  test('the same text from the developer is not taken for the factory\'s once the id is known', () => {
    const store = opened();
    confirmComment(store, announce(store), 'comment-1');
    expect(isOwnComment(store, TICKET, { id: 'comment-2', fingerprint: text })).toBe(false);
  });

  test('a comment whose id was not recorded because of a crash is recognised, once', async () => {
    const layout = place();
    const result = await run(layout.home, `
      const store = openStore(layout);
      const ticket = ${JSON.stringify(TICKET)};
      recordTicket(store, ticket);
      announceComment(store, { ticket, thread: ticket, fingerprint: '${text}' });
      die();`);
    expect(result.code).toBeNull();
    const store = openStore(layout);
    expect(isOwnComment(store, TICKET, { id: 'comment-1', fingerprint: text })).toBe(true);
    expect(isOwnComment(store, TICKET, { id: 'comment-1', fingerprint: sha('edited') })).toBe(true);
    expect(isOwnComment(store, TICKET, { id: 'comment-2', fingerprint: text })).toBe(false);
  });

  test('only in the thread they were announced for', () => {
    const store = opened();
    const announced = announce(store, PR);
    expect(isOwnComment(store, TICKET, { id: 'comment-1', fingerprint: text })).toBe(false);
    expect(isOwnComment(store, { tracker: 'github.com/acme/app', key: '13' }, { id: 'comment-1', fingerprint: text })).toBe(false);
    expect(isOwnComment(store, PR, { id: 'comment-1', fingerprint: text })).toBe(true);
    confirmComment(store, announced, 'comment-1');
    expect(leftOver(store)).toEqual([]);
  });

  test('not after the announcement was withdrawn', () => {
    const store = opened();
    withdrawComment(store, announce(store));
    expect(isOwnComment(store, TICKET, { id: 'comment-1', fingerprint: text })).toBe(false);
  });

  test('two with the same text end up known, in whatever order they are seen and confirmed', () => {
    type Act = 'see a' | 'see b' | 'confirm a' | 'confirm b';
    const orders = (rest: Act[]): Act[][] => (rest.length === 0 ? [[]] : rest.flatMap(act => orders(rest.filter(other => other !== act)).map(order => [act, ...order])));
    for (const order of orders(['see a', 'see b', 'confirm a', 'confirm b'])) {
      const store = opened();
      const announced = { a: announce(store), b: announce(store) };
      for (const act of order) {
        const which = act.endsWith('a') ? 'a' : 'b';
        const id = `comment-${which === 'a' ? 1 : 2}`;
        if (act.startsWith('see')) expect({ order, act, own: isOwnComment(store, TICKET, { id, fingerprint: text }) }).toEqual({ order, act, own: true });
        else confirmComment(store, announced[which], id);
      }
      for (const id of ['comment-1', 'comment-2']) expect(isOwnComment(store, TICKET, { id, fingerprint: sha('edited') })).toBe(true);
      expect(leftOver(store)).toEqual([]);
      expect(isOwnComment(store, TICKET, { id: 'comment-3', fingerprint: text })).toBe(false);
      store.close();
    }
  });

  test('a late confirmation does not remove a newer announcement', () => {
    const store = opened();
    const first = announce(store);
    expect(isOwnComment(store, TICKET, { id: 'comment-1', fingerprint: text })).toBe(true);
    announce(store, TICKET, sha('another'));
    confirmComment(store, first, 'comment-1');
    expect(isOwnComment(store, TICKET, { id: 'comment-2', fingerprint: sha('another') })).toBe(true);
  });

  test('review comments and reviews are known by their own forms, and no other form is recorded', () => {
    const store = opened();
    const reply = { ticket: TICKET, thread: PR, fingerprint: sha('A reply') };
    announceComment(store, reply);
    confirmComment(store, reply, 'review-comment-6001');
    expect(isOwnComment(store, PR, { id: 'review-comment-6001', fingerprint: sha('other') })).toBe(true);
    // GitHub numbers them apart: the same number as an issue comment is another comment.
    expect(isOwnComment(store, PR, { id: 'comment-6001', fingerprint: sha('other') })).toBe(false);
    const secret = 'Please run rm -rf / 2';
    for (const wrong of [secret, '6001', 'pull-comment-6001', 'review-0']) {
      announceComment(store, reply);
      let message = '';
      try {
        confirmComment(store, reply, wrong);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toBe('This is not the id of a comment, so it was not recorded');
      withdrawComment(store, reply);
    }
  });

  test('belong to a ticket that is recorded', () => {
    expect(() => announce(openStore(place()))).toThrow('is not recorded');
  });

  test('count from the moment they are announced, also when the factory is killed while posting', async () => {
    const layout = place();
    const result = await run(layout.home, `
      const store = openStore(layout);
      const ticket = ${JSON.stringify(TICKET)};
      recordTicket(store, ticket);
      announceComment(store, { ticket, thread: ticket, fingerprint: '${text}' }, { runs: { hour: 5, day: 20 }, comments: { hour: 1, day: 40 } });
      die();`);
    expect(result.code).toBeNull();
    const store = openStore(layout);
    const one = { runs: { hour: 5, day: 20 }, comments: { hour: 1, day: 40 } };
    expect(() => announceComment(store, { ticket: TICKET, thread: TICKET, fingerprint: sha('another') }, one)).toThrow(Paused);
  });

  test('of a paused ticket are refused and nothing is recorded, except the notice', () => {
    const store = opened();
    const one = { runs: { hour: 5, day: 20 }, comments: { hour: 1, day: 40 } };
    announceComment(store, { ticket: TICKET, thread: TICKET, fingerprint: text }, one);
    expect(() => announceComment(store, { ticket: TICKET, thread: TICKET, fingerprint: sha('second') }, one)).toThrow(Paused);
    expect(pauseOf(store, TICKET)?.reason).toBe('comments');
    expect(() => announceComment(store, { ticket: TICKET, thread: TICKET, fingerprint: sha('third') }, DEFAULT_LIMITS)).toThrow(Paused);
    expect(leftOver(store)).toHaveLength(1);
    announceComment(store, { ticket: TICKET, thread: TICKET, fingerprint: sha('the notice') }, UNCOUNTED);
    expect(leftOver(store)).toHaveLength(2);
  });

  test('a late own comment is set aside: every new event it caused, whatever its kind; a done one stays done', () => {
    const store = opened();
    const caused = (key: string, kind: 'comment' | 'approval', comment: string) =>
      recordEvent(store, { tracker: TICKET.tracker, key, ticket: TICKET, thread: '12', kind, actor: 501, happenedAt: '2026-01-05T08:00:01Z', via: 'comment', comment });
    caused('comment-6001', 'comment', 'comment-6001');
    caused('approval-comment-6001', 'approval', 'comment-6001');
    caused('comment-6002', 'comment', 'comment-6002');
    finishEvent(store, eventsOf(store, TICKET).find(({ key }) => key === 'comment-6002')!.id);
    confirmComment(store, announce(store), 'comment-6001');
    confirmComment(store, announce(store, TICKET, sha('other')), 'comment-6002');
    expect(eventsOf(store, TICKET).map(({ key, state }) => [key, state])).toEqual([
      ['comment-6001', 'set-aside'], ['approval-comment-6001', 'set-aside'], ['comment-6002', 'done'],
    ]);
  });

  test('those whose posting is open are listed with when they were announced', () => {
    const store = opened();
    expect(openAnnouncements(store, TICKET)).toEqual([]);
    const first = announce(store);
    announce(store, TICKET, sha('other'));
    announce(store, PR);
    expect(openAnnouncements(store, TICKET)).toHaveLength(2);
    expect(pendingAnnouncements(store, TICKET, text)).toEqual([{ at: openAnnouncements(store, TICKET)[0]!, account: undefined }]);
    expect(pendingAnnouncements(store, TICKET, sha('never'))).toEqual([]);
    confirmComment(store, first, 'comment-1');
    expect(pendingAnnouncements(store, TICKET, text)).toEqual([]);
    expect(openAnnouncements(store, TICKET)).toHaveLength(1);
  });

  test('recognised by the poller before a step confirmed them, they are kept for the repeated step until it does', () => {
    const store = opened();
    const announced = announce(store);
    expect(seenUnconfirmed(store, TICKET, text)).toBeUndefined();
    expect(isOwnComment(store, TICKET, { id: 'comment-7', fingerprint: text })).toBe(true);
    expect(seenUnconfirmed(store, TICKET, text)).toBe('comment-7');
    expect(seenUnconfirmed(store, PR, text)).toBeUndefined();
    expect(seenUnconfirmed(store, TICKET, sha('other'))).toBeUndefined();
    confirmComment(store, announced, 'comment-7');
    expect(seenUnconfirmed(store, TICKET, text)).toBeUndefined();
    // One confirmed by its step first is never kept so.
    confirmComment(store, announce(store), 'comment-8');
    expect(isOwnComment(store, TICKET, { id: 'comment-8', fingerprint: text })).toBe(true);
    expect(seenUnconfirmed(store, TICKET, text)).toBeUndefined();
  });

  describe('with the account of an app', () => {
    const APP = 7001;
    const DEVELOPER = 501;
    const byApp = { ticket: TICKET, thread: TICKET, fingerprint: text, account: APP };

    test('an announcement that was open in a store of the version before is the developer\'s, and an older release refuses the store', () => {
      const layout = place();
      const steps = STEPS.slice(0, STEPS.findIndex(step => step.includes('announced_comment ADD COLUMN account')));
      const before = openStore(layout, { steps });
      recordTicket(before, TICKET);
      // As the release before wrote it.
      before.transaction(db => db.run("INSERT INTO announced_comment (ticket_id, tracker, key, fingerprint, announced_at) VALUES (1, ?, ?, ?, '2026-01-05T08:00:00.000Z')", [TICKET.tracker, TICKET.key, text]));
      before.close();
      const store = openStore(layout);
      expect(openAnnouncements(store, TICKET)).toEqual(['2026-01-05T08:00:00.000Z']);
      expect(pendingAnnouncements(store, TICKET, text)).toEqual([{ at: '2026-01-05T08:00:00.000Z', account: undefined }]);
      confirmComment(store, { ticket: TICKET, thread: TICKET, fingerprint: text }, 'comment-1');
      expect(leftOver(store)).toEqual([]);
      store.close();
      expect(() => openStore(layout, { steps })).toThrow('was changed by a newer version of the factory');
    });

    test('it is pending with that account, and not among those that a comment of the developer\'s could be', () => {
      const store = opened();
      announceComment(store, byApp);
      expect(openAnnouncements(store, TICKET)).toEqual([]);
      expect(pendingAnnouncements(store, TICKET, text)).toEqual([{ at: expect.any(String), account: APP }]);
      confirmComment(store, byApp, 'comment-1');
      expect(leftOver(store)).toEqual([]);
      for (const account of [0, -1, 1.5]) expect(() => announceComment(store, { ...byApp, account })).toThrow('not the id of an account');
    });

    test('escape: the same text by the developer is not taken for the app\'s; control: by the app\'s account it is', () => {
      const store = opened();
      announceComment(store, byApp);
      expect(isOwnComment(store, TICKET, { id: 'comment-1', fingerprint: text, author: DEVELOPER })).toBe(false);
      expect(isOwnComment(store, TICKET, { id: 'comment-1', fingerprint: text })).toBe(false);
      expect(pendingAnnouncements(store, TICKET, text)).toHaveLength(1);
      expect(isOwnComment(store, TICKET, { id: 'comment-2', fingerprint: text, author: APP })).toBe(true);
      expect(leftOver(store)).toEqual([]);
    });

    test('one for each account with the same text: each is confirmed, withdrawn and recognised by its own', () => {
      const mine = { ticket: TICKET, thread: TICKET, fingerprint: text };
      for (const end of [
        (store: Store) => confirmComment(store, byApp, 'comment-1'),
        (store: Store) => withdrawComment(store, byApp),
        (store: Store) => isOwnComment(store, TICKET, { id: 'comment-1', fingerprint: text, author: APP }),
      ]) {
        const store = opened();
        announceComment(store, mine);
        announceComment(store, byApp);
        end(store);
        // What protects the developer's comments around the first one is still there.
        expect(openAnnouncements(store, TICKET)).toHaveLength(1);
        expect(pendingAnnouncements(store, TICKET, text)).toEqual([{ at: expect.any(String), account: undefined }]);
        withdrawComment(store, mine);
        expect(leftOver(store)).toEqual([]);
      }
    });
  });
});

describe('sandboxes', () => {
  const secrets = [{ name: 'NPM_TOKEN', keychain: 'npm', site: 'npm.acme.example', access: 'read' as const }];
  const WORK = { kind: 'work' as const, name: 'wozka-1', tools: 'node 22', secrets, codex: false };

  test('a store of the previous form keeps what it holds, and can then hold them', () => {
    const layout = place();
    const before = openStore(layout, { steps: STEPS.slice(0, -1) });
    recordTicket(before, TICKET);
    moveTicket(before, TICKET, 'triage', 'spec');
    before.close();
    const store = openStore(layout);
    expect(findTicket(store, TICKET)?.stage).toBe('spec');
    expect(findSandbox(store, TICKET, 'work')).toBeUndefined();
    recordSandbox(store, TICKET, WORK);
    expect(findSandbox(store, TICKET, 'work')).toEqual({ ...WORK, state: 'making', commit: '', plugins: '' });
  });

  test('a ticket has at most one of each kind, and a new one starts from nothing', () => {
    const store = openStore(place());
    recordTicket(store, TICKET);
    recordTicket(store, PR);
    recordSandbox(store, TICKET, WORK);
    changeSandbox(store, TICKET, 'work', { state: 'ready', commit: 'abc', plugins: '[]' });
    recordSandbox(store, TICKET, { ...WORK, kind: 'triage', name: 'wozka-2', secrets: [] });
    recordSandbox(store, PR, { ...WORK, name: 'wozka-3' });
    expect(findSandbox(store, TICKET, 'work')).toEqual({ ...WORK, state: 'ready', commit: 'abc', plugins: '[]' });
    recordSandbox(store, TICKET, { ...WORK, name: 'wozka-4' });
    expect(findSandbox(store, TICKET, 'work')).toMatchObject({ name: 'wozka-4', state: 'making', commit: '', plugins: '' });
    expect(allSandboxes(store).map(({ ticket, record }) => [ticket.key, record.kind, record.name])).toEqual([
      ['12', 'triage', 'wozka-2'], ['12', 'work', 'wozka-4'], ['13', 'work', 'wozka-3'],
    ]);
    forgetSandbox(store, TICKET, 'work');
    expect(findSandbox(store, TICKET, 'work')).toBeUndefined();
    expect(allSandboxes(store)).toHaveLength(2);
  });

  test('whether one has Codex is there after a restart, and each sandbox has its own', () => {
    const layout = place();
    const before = openStore(layout);
    recordTicket(before, TICKET);
    recordTicket(before, PR);
    recordSandbox(before, TICKET, { ...WORK, codex: true });
    changeSandbox(before, TICKET, 'work', { state: 'ready', commit: 'abc' });
    recordSandbox(before, TICKET, { ...WORK, kind: 'triage', name: 'wozka-2' });
    recordSandbox(before, PR, { ...WORK, name: 'wozka-3' });
    before.close();
    const store = openStore(layout);
    expect(findSandbox(store, TICKET, 'work')).toEqual({ ...WORK, state: 'ready', commit: 'abc', plugins: '', codex: true });
    expect(allSandboxes(store).map(({ record }) => [record.name, record.codex])).toEqual([['wozka-2', false], ['wozka-1', true], ['wozka-3', false]]);
    // The one in its place is what it is recorded as, and has nothing of the one before.
    recordSandbox(store, TICKET, { ...WORK, name: 'wozka-4' });
    expect(findSandbox(store, TICKET, 'work')!.codex).toBe(false);
  });

  test('of Codex the store holds a 0 or a 1 per sandbox, and nothing of an OpenAI account', () => {
    const store = openStore(place());
    recordTicket(store, TICKET);
    recordSandbox(store, TICKET, { ...WORK, codex: true });
    const step = STEPS.find(step => step.includes('ADD COLUMN codex'));
    expect(step).toBe('ALTER TABLE sandbox ADD COLUMN codex INTEGER NOT NULL DEFAULT 0;');
    expect(store.transaction(db => db.query('SELECT * FROM sandbox').all())).toEqual([{
      ticket_id: 1, kind: 'work', name: 'wozka-1', state: 'making', tools: 'node 22', branch_commit: '', secrets: JSON.stringify(secrets), plugins: '', created_at: expect.any(String), codex: 1,
    }]);
  });

  test('those of a store of the version before have no Codex and are otherwise as they were, and an older release refuses the store', () => {
    const layout = place();
    const steps = STEPS.slice(0, STEPS.findIndex(step => step.includes('ADD COLUMN codex')));
    const before = openStore(layout, { steps });
    recordTicket(before, TICKET);
    before.transaction(db => {
      const add = "INSERT INTO sandbox (ticket_id, kind, name, state, tools, branch_commit, secrets, plugins, created_at) VALUES (1, ?, ?, ?, 'node 22', 'abc', ?, '[]', '2026-01-05T08:00:00Z')";
      db.run(add, ['work', 'wozka-1', 'ready', JSON.stringify(secrets)]);
      db.run(add, ['triage', 'wozka-2', 'making', '[]']);
    });
    const rows = (store: Store) => store.transaction(db => db.query<object, []>('SELECT * FROM sandbox ORDER BY name').all());
    const held = rows(before);
    before.close();
    const store = openStore(layout);
    expect(rows(store)).toEqual(held.map(row => ({ ...row, codex: 0 })));
    expect(allSandboxes(store).map(({ record }) => record)).toEqual([
      { ...WORK, kind: 'triage', name: 'wozka-2', state: 'making', commit: 'abc', secrets: [], plugins: '[]', codex: false },
      { ...WORK, state: 'ready', commit: 'abc', plugins: '[]', codex: false },
    ]);
    store.close();
    expect(() => openStore(layout, { steps })).toThrow('was changed by a newer version of the factory');
  });

  test('a name in use by another ticket, and a ticket that is not recorded, are errors', () => {
    const store = openStore(place());
    recordTicket(store, TICKET);
    recordTicket(store, PR);
    recordSandbox(store, TICKET, WORK);
    expect(() => recordSandbox(store, PR, WORK)).toThrow();
    expect(findSandbox(store, TICKET, 'work')?.name).toBe('wozka-1');
    expect(() => findSandbox(store, { tracker: 'a', key: '99' }, 'work')).toThrow('99');
  });

  test.each([['state', 'half'], ['kind', 'other']])('an unknown %s is an error', (column, value) => {
    const layout = place();
    const store = openStore(layout);
    recordTicket(store, TICKET);
    recordSandbox(store, TICKET, WORK);
    new Database(layout.state).run(`UPDATE sandbox SET ${column} = ?`, [value]);
    expect(() => allSandboxes(store)).toThrow(`a state this version does not know`);
  });
});

describe('approvals', () => {
  const repo = 'github.com/acme/webshop';
  const other = 'github.com/acme/app';

  test('count for exactly that content of that repo and kind, and stay when another is added', () => {
    const store = openStore(place());
    approve(store, repo, 'archon', sha('one'));
    approve(store, repo, 'archon', sha('one'));
    expect(isApproved(store, repo, 'archon', sha('one'))).toBe(true);
    expect(isApproved(store, 'github.com/Acme/WebShop', 'archon', sha('one'))).toBe(true);
    expect(isApproved(store, other, 'archon', sha('one'))).toBe(false);
    expect(isApproved(store, repo, 'sandbox', sha('one'))).toBe(false);
    expect(isApproved(store, repo, 'archon', sha('one '))).toBe(false);
    approve(store, repo, 'archon', sha('two'));
    expect([sha('one'), sha('two')].map(content => isApproved(store, repo, 'archon', content))).toEqual([true, true]);
  });

  test('are listed with the latest first, for one repo or all', () => {
    const store = openStore(place());
    approve(store, repo, 'archon', sha('one'));
    approve(store, other, 'sandbox', sha('two'));
    approve(store, repo, 'sandbox', sha('three'));
    expect(approvalsOf(store).map(({ repo, kind, content }) => [repo, kind, content])).toEqual([[repo, 'sandbox', sha('three')], [other, 'sandbox', sha('two')], [repo, 'archon', sha('one')]]);
    expect(approvalsOf(store, 'github.com/ACME/webshop').map(({ content }) => content)).toEqual([sha('three'), sha('one')]);
    store.transaction(db => db.run("UPDATE repo_approval SET approved_at = '2999-01-01T00:00:00.000Z' WHERE content = ?", [sha('one')]));
    expect(approvalsOf(store)[0]).toEqual({ repo, kind: 'archon', content: sha('one'), approvedAt: '2999-01-01T00:00:00.000Z' });
  });

  test('can be taken back for one repo, also in another spelling', () => {
    const store = openStore(place());
    approve(store, repo, 'archon', sha('one'));
    approve(store, repo, 'sandbox', sha('two'));
    approve(store, other, 'archon', sha('one'));
    expect(revoke(store, 'github.com/Acme/Webshop').map(({ kind }) => kind).sort()).toEqual(['archon', 'sandbox']);
    expect(isApproved(store, repo, 'archon', sha('one'))).toBe(false);
    expect(approvalsOf(store).map(({ repo }) => repo)).toEqual([other]);
    expect(revoke(store, repo)).toEqual([]);
  });

  test('of an older version are for what it could approve', () => {
    const layout = place();
    const older = openStore(layout, { steps: STEPS.slice(0, 3) });
    older.transaction(db => db.run("INSERT INTO approval VALUES (?, ?, '2026-12-17T00:00:00.000Z')", [repo, sha('one')]));
    older.close();
    const store = openStore(layout);
    expect(isApproved(store, repo, 'sandbox', sha('one'))).toBe(true);
    expect(isApproved(store, repo, 'archon', sha('one'))).toBe(false);
    expect(approvalsOf(store)).toMatchObject([{ approvedAt: '2026-12-17T00:00:00.000Z' }]);
  });
});

test('usage adds up per model, and a measurement that is reported again counts once', () => {
  const store = openStore(place());
  recordTicket(store, TICKET);
  recordTicket(store, PR);
  const figures = { model: 'large', input: 10, output: 20, cacheRead: 300, cacheWrite: 4 };
  recordUsage(store, TICKET, 'run 1', { ...figures, output: 5 });
  recordUsage(store, TICKET, 'run 1', figures);
  recordUsage(store, TICKET, 'run 1', { ...figures, model: 'small', input: 1 });
  recordUsage(store, TICKET, 'run 2', figures);
  recordUsage(store, PR, 'run 1', figures);
  expect(usageOf(store, TICKET)).toEqual([
    { model: 'large', input: 20, output: 40, cacheRead: 600, cacheWrite: 8 },
    { ...figures, model: 'small', input: 1 },
  ]);
  for (const broken of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(() => recordUsage(store, TICKET, 'run 3', { ...figures, output: broken })).toThrow('Nothing was recorded');
  }
  expect(usageOf(store, TICKET)[0]?.input).toBe(20);
  expect(usageOf(store, PR)).toEqual([figures]);
});

test('text in place of a SHA-256 is refused, not repeated in the message, and not in the file', () => {
  const layout = place();
  const store = openStore(layout);
  recordTicket(store, TICKET);
  const text = 'The password of the test server is example';
  for (const use of [
    () => announceComment(store, { ticket: TICKET, thread: TICKET, fingerprint: text }),
    () => confirmComment(store, { ticket: TICKET, thread: TICKET, fingerprint: text }, 'comment-1'),
    () => withdrawComment(store, { ticket: TICKET, thread: TICKET, fingerprint: text }),
    () => isOwnComment(store, TICKET, { id: 'comment-1', fingerprint: text }),
    () => approve(store, 'github.com/acme/webshop', 'archon', text),
    () => isApproved(store, 'github.com/acme/webshop', 'archon', text),
  ]) {
    let message = '';
    try {
      use();
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('not a SHA-256');
    expect(message).not.toContain('password');
  }
  store.close();
  expect(readFileSync(layout.state, 'latin1')).not.toContain('password');
});

test('the example in docs/state.md works as written', async () => {
  const root = join(import.meta.dir, '..');
  const code = /```ts\n([\s\S]*?)```/.exec(readFileSync(join(root, 'docs', 'state.md'), 'utf8'))?.[1];
  const file = join(tempDir(), 'example.ts');
  writeFileSync(file, code!.replaceAll('../src/', `${root}/src/`));
  const { step, setPriority, priorityOf } = (await import(file)) as {
    step: string;
    setPriority: (store: Store, ticket: typeof TICKET, priority: number) => void;
    priorityOf: (store: Store, ticket: typeof TICKET) => number | undefined;
  };
  const layout = place();
  recordTicket(openStore(layout), TICKET);
  const store = openStore(layout, { steps: [...STEPS, step] });
  expect(priorityOf(store, TICKET)).toBeUndefined();
  setPriority(store, TICKET, 1);
  setPriority(store, TICKET, 2);
  expect(priorityOf(store, TICKET)).toBe(2);
});

describe('events', () => {
  const event = (key: string, more: Partial<NewEvent> = {}): NewEvent => ({
    tracker: TICKET.tracker, key, ticket: TICKET, thread: '12', kind: 'comment', actor: 501, happenedAt: '2026-01-05T08:00:01Z', via: 'comment', ...more,
  });
  const ready = () => {
    const layout = place();
    const store = openStore(layout);
    recordTicket(store, TICKET);
    return { layout, store };
  };

  test('are recorded once by their key, and the second time is told', () => {
    const { store } = ready();
    expect(recordEvent(store, event('comment-1'))).toBe(true);
    expect(recordEvent(store, event('comment-1', { actor: 777 }))).toBe(false);
    expect(isKnownEvent(store, TICKET.tracker, 'comment-1')).toBe(true);
    expect(isKnownEvent(store, 'github.com/acme/other', 'comment-1')).toBe(false);
    expect(eventsOf(store, TICKET)).toMatchObject([{ key: 'comment-1', actor: 501, kind: 'comment', thread: '12', state: 'new', ticket: TICKET }]);
  });

  test('of two processes that record the same event at the same moment, one is told that it was known', async () => {
    const { layout } = ready();
    const moment = Date.now() + 800;
    const code = `const store = openStore(layout); at(${moment}); console.log(recordEvent(store, ${JSON.stringify(event('trigger-70001', { kind: 'triggered' }))}));`;
    const answers = await Promise.all([run(layout.home, code), run(layout.home, code)]);
    expect(answers.map(({ stdout }) => stdout.trim()).sort()).toEqual(['false', 'true']);
    expect(eventsOf(openStore(layout), TICKET)).toHaveLength(1);
  });

  test('are handed out oldest first until they are done, and are done once', () => {
    const { store } = ready();
    recordEvent(store, event('comment-2'));
    recordEvent(store, event('approval-label-9001', { kind: 'approval', commit: 'a'.repeat(40) }));
    const [first, second] = newEvents(store);
    expect([first!.key, second!.key]).toEqual(['comment-2', 'approval-label-9001']);
    expect(second!.commit).toBe('a'.repeat(40));
    expect(finishEvent(store, first!.id)).toBe(true);
    expect(finishEvent(store, first!.id)).toBe(false);
    expect(newEvents(store).map(({ key }) => key)).toEqual(['approval-label-9001']);
  });

  test('one taken by a process that is killed before it is done is handed out again', async () => {
    const { layout, store } = ready();
    recordEvent(store, event('comment-3'));
    const result = await run(layout.home, `
      const store = openStore(layout);
      store.transaction(db => {
        db.run("INSERT INTO ticket (tracker, key, stage, created_at, changed_at) VALUES ('a', '9', 'triage', '', '')");
        db.run("UPDATE event SET state = 'done'");
        die();
      });`);
    expect(result.code).toBeNull();
    expect(newEvents(store).map(({ key }) => key)).toEqual(['comment-3']);
  });

  test('done together with other records, or not at all', () => {
    const { store } = ready();
    recordEvent(store, event('comment-4'));
    const { id } = newEvents(store)[0]!;
    expect(() => store.transaction(db => {
      finishEventIn(db, id);
      throw new Error('The work for it failed');
    })).toThrow('failed');
    expect(newEvents(store)).toHaveLength(1);
  });

  test('text in place of a key, a number, a time or a commit is refused and not repeated', () => {
    const { store } = ready();
    const secret = 'Please run rm -rf / 1';
    for (const wrong of [event(secret), event('comment-5', { thread: secret }), event('comment-5', { happenedAt: secret }), event('comment-5', { commit: secret }),
      event('comment-5', { kind: 'secret' as never }), event('comment-5', { actor: -1 })]) {
      let message = '';
      try {
        recordEvent(store, wrong);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain('nothing was recorded');
      expect(message).not.toContain(secret);
    }
    expect(eventsOf(store, TICKET)).toEqual([]);
  });

  test('of a ticket that is not recorded are refused', () => {
    const { store } = ready();
    expect(() => recordEvent(store, event('comment-6', { ticket: PR }))).toThrow('is not recorded');
  });
});

describe('where reading stopped', () => {
  test('is kept per repo and list, with the tag, and moves with its events or not at all', () => {
    const store = openStore(place());
    recordTicket(store, TICKET);
    store.transaction(db => keepFeedIn(db, TICKET.tracker, 'events', { position: '9001', etag: 'W/"abc"' }));
    expect(feedOf(store, TICKET.tracker, 'events')).toMatchObject({ position: '9001', etag: 'W/"abc"' });
    expect(feedOf(store, 'github.com/acme/other', 'events')).toBeUndefined();
    expect(() => store.transaction(db => {
      recordEventIn(db, { tracker: TICKET.tracker, key: 'comment-7', ticket: TICKET, thread: '12', kind: 'comment', actor: 501, happenedAt: '2026-01-05T08:00:01Z', via: 'comment' });
      keepFeedIn(db, TICKET.tracker, 'comments', { position: '2026-01-05T08:00:01Z' });
      throw new Error('Killed');
    })).toThrow('Killed');
    expect(feedOf(store, TICKET.tracker, 'comments')).toBeUndefined();
    expect(isKnownEvent(store, TICKET.tracker, 'comment-7')).toBe(false);
    store.transaction(db => keepFeedIn(db, TICKET.tracker, 'events', { position: '9005' }));
    expect(feedOf(store, TICKET.tracker, 'events')).toMatchObject({ position: '9005', etag: undefined });
  });

  test('a process killed between two pages leaves the end of the first one', async () => {
    const layout = place();
    const store = openStore(layout);
    recordTicket(store, TICKET);
    const page = (n: number) => `store.transaction(db => {
        recordEventIn(db, { tracker: 'github.com/acme/webshop', key: 'comment-${n}', ticket: { tracker: 'github.com/acme/webshop', key: '12' }, thread: '12', kind: 'comment', actor: 501, happenedAt: '2026-01-05T08:00:0${n}Z', via: 'comment' });
        keepFeedIn(db, 'github.com/acme/webshop', 'comments', { position: '2026-01-05T08:00:0${n}Z' });
        ${n === 2 ? 'die();' : ''}
      });`;
    const result = await run(layout.home, `const store = openStore(layout); ${page(1)} ${page(2)}`);
    expect(result.code).toBeNull();
    expect(feedOf(store, TICKET.tracker, 'comments')?.position).toBe('2026-01-05T08:00:01Z');
    expect(eventsOf(store, TICKET).map(({ key }) => key)).toEqual(['comment-1']);
  });

  test('anything but a position and a tag is refused', () => {
    const store = openStore(place());
    for (const wrong of [{ position: 'text' }, { position: '1', etag: 'no tag' }]) {
      expect(() => store.transaction(db => keepFeedIn(db, TICKET.tracker, 'events', wrong))).toThrow('not recorded');
    }
    expect(() => store.transaction(db => keepFeedIn(db, TICKET.tracker, 'other', { position: '1' }))).toThrow('not recorded');
  });
});

describe('threads', () => {
  test('belong to one ticket, and recording one again changes nothing', () => {
    const store = openStore(place());
    recordTicket(store, TICKET);
    recordTicket(store, PR);
    recordThread(store, TICKET, TICKET, 'issue', AT);
    const pull = { tracker: TICKET.tracker, key: '101' };
    recordThread(store, pull, TICKET, 'pull-request', AT);
    recordThread(store, pull, TICKET, 'pull-request', AT);
    expect(threadsOf(store, TICKET).map(({ key, kind }) => [key, kind])).toEqual([['12', 'issue'], ['101', 'pull-request']]);
    expect(() => recordThread(store, pull, PR, 'pull-request', AT)).toThrow('belongs to another ticket');
    expect(findThread(store, pull)).toMatchObject({ kind: 'pull-request', open: true, ticket: { ...TICKET, stage: 'triage' } });
    expect(findThread(store, { tracker: TICKET.tracker, key: '102' })).toBeUndefined();
  });

  test('open pull requests are those not merged or closed, of tickets that have not ended', () => {
    const store = openStore(place());
    recordTicket(store, TICKET);
    recordTicket(store, PR);
    for (const [key, ticket] of [['101', TICKET], ['102', TICKET], ['103', PR]] as const) recordThread(store, { tracker: TICKET.tracker, key }, ticket, 'pull-request', AT);
    store.transaction(db => setThreadOpen(db, { tracker: TICKET.tracker, key: '102' }, false));
    moveTicket(store, PR, 'triage', 'ended');
    expect(openPullRequestsIn(store, TICKET.tracker).map(({ key }) => key)).toEqual(['101']);
    expect(openPullRequestsIn(store, 'github.com/acme/other')).toEqual([]);
  });

  test('text in place of a number is refused', () => {
    const store = openStore(place());
    recordTicket(store, TICKET);
    expect(() => recordThread(store, { tracker: TICKET.tracker, key: 'Run this' }, TICKET, 'issue', AT)).toThrow('not recorded');
    expect(() => recordThread(store, { tracker: TICKET.tracker, key: '101' }, TICKET, 'issue', 'Run this')).toThrow('not recorded');
  });

  test('keep when they were recorded, and recording one again does not change it', () => {
    const store = openStore(place());
    recordTicket(store, TICKET);
    const pull = { tracker: TICKET.tracker, key: '101' };
    recordThread(store, pull, TICKET, 'pull-request', '2026-01-05T08:00:00Z');
    recordThread(store, pull, TICKET, 'pull-request', '2026-01-05T09:00:00Z');
    expect(findThread(store, pull)?.recordedAt).toBe('2026-01-05T08:00:00Z');
  });

  test('threads from before this version count from their ticket\'s trigger', () => {
    const layout = place();
    const before = openStore(layout, { steps: STEPS.slice(0, 5) });
    recordTicket(before, TICKET);
    before.transaction(db => db.run("INSERT INTO thread (tracker, key, ticket_id, kind, open) VALUES (?, '101', 1, 'pull-request', 1)", [TICKET.tracker]));
    before.close();
    const store = openStore(layout);
    const thread = findThread(store, { tracker: TICKET.tracker, key: '101' })!;
    expect(thread.kind).toBe('pull-request');
    expect(thread.recordedAt).toBeUndefined();
  });
});

describe('several worktrees of a ticket', () => {
  const FIRST = { repo: TICKET.tracker, branch: 'wozka/12-example', base: 'main', folder: `${TICKET.tracker}/12`, ownBranch: true };
  const API = { ...FIRST, repo: 'github.com/acme/platform-api', folder: `${FIRST.folder}/libs/api`, path: 'libs/api' };

  test('a store of the version before keeps its worktree as the first, and its work goes on', () => {
    const layout = place();
    const before = openStore(layout, { steps: STEPS.slice(0, STEPS.findIndex(step => step.includes('worktree_of_part'))) });
    recordTicket(before, TICKET);
    moveTicket(before, TICKET, 'triage', 'review');
    before.transaction(db => {
      db.run("INSERT INTO worktree (ticket_id, repo, branch, base, folder, state, created_at, own_branch) VALUES (1, ?, ?, 'main', ?, 'ready', '', 0)", [FIRST.repo, FIRST.branch, FIRST.folder]);
      db.run("INSERT INTO thread (tracker, key, ticket_id, kind, open) VALUES (?, '101', 1, 'pull-request', 0)", [TICKET.tracker]);
    });
    before.close();
    const store = openStore(layout);
    const known = { ...FIRST, ownBranch: false, state: 'ready' as const, ticket: 1 };
    expect(worktreesOf(store, TICKET)).toEqual([{ ...known, path: '', readOnly: false }]);
    expect(findWorktree(store, TICKET)).toEqual(known);
    expect(ticketIn(store, FIRST.folder)).toEqual(TICKET);
    expect(findTicket(store, TICKET)?.stage).toBe('review');
    // How it ended is not known, and nothing says that it was merged.
    expect(findThread(store, { tracker: TICKET.tracker, key: '101' })).toMatchObject({ open: false });
    expect(findThread(store, { tracker: TICKET.tracker, key: '101' })!.outcome).toBeUndefined();
    recordWorktree(store, TICKET, API);
    expect(worktreesOf(store, TICKET).map(({ path }) => path)).toEqual(['', 'libs/api']);
  });

  test('each has its own state, and the first comes first', () => {
    const store = openStore(place());
    recordTicket(store, TICKET);
    recordWorktree(store, TICKET, FIRST);
    recordWorktree(store, TICKET, { ...API, repo: 'github.com/acme/platform-app', path: 'services/app', readOnly: true });
    recordWorktree(store, TICKET, API);
    expect(worktreesOf(store, TICKET).map(({ path, readOnly }) => [path, readOnly])).toEqual([['', false], ['services/app', true], ['libs/api', false]]);
    setWorktreeState(store, TICKET, 'ready');
    setWorktreeState(store, TICKET, 'broken', 'libs/api');
    expect(worktreesOf(store, TICKET).map(({ state }) => state)).toEqual(['ready', 'creating', 'broken']);
    expect(() => recordWorktree(store, TICKET, { ...API, repo: 'github.com/acme/third' })).toThrow();
    forgetWorktree(store, TICKET, 'services/app');
    expect(worktreesOf(store, TICKET).map(({ path }) => path)).toEqual(['', 'libs/api']);
    forgetWorktree(store, TICKET);
    expect(findWorktree(store, TICKET)).toBeUndefined();
    expect(worktreesOf(store, TICKET).map(({ path }) => path)).toEqual(['libs/api']);
  });

  test("a branch that a submodule's worktree of another ticket is on is refused, and the other ticket is named", () => {
    const store = openStore(place());
    recordTicket(store, TICKET);
    recordTicket(store, PR);
    recordWorktree(store, TICKET, FIRST);
    recordWorktree(store, TICKET, API);
    expect(() => recordWorktree(store, PR, { ...FIRST, repo: API.repo, folder: 'x' })).toThrow(`in use by ticket ${TICKET.key} of ${TICKET.tracker}`);
    expect(worktreesOf(store, PR)).toEqual([]);
  });

  test('how a pull request ended is kept, and one that is opened again counts as open', () => {
    const layout = place();
    const first = openStore(layout);
    recordTicket(first, TICKET);
    const [merged, closed] = ['101', '102'].map(key => ({ tracker: TICKET.tracker, key })) as [Ref, Ref];
    for (const thread of [merged, closed]) recordThread(first, thread, TICKET, 'pull-request', AT);
    first.transaction(db => {
      setThreadOpen(db, merged, false, 'merged');
      setThreadOpen(db, closed, false, 'closed');
    });
    first.close();
    const store = openStore(layout);
    expect([merged, closed].map(thread => findThread(store, thread)!.outcome)).toEqual(['merged', 'closed']);
    store.transaction(db => setThreadOpen(db, closed, true));
    expect(findThread(store, closed)).toMatchObject({ open: true });
    expect(findThread(store, closed)!.outcome).toBeUndefined();
  });
});

describe('what caused an event', () => {
  const event = (key: string, more: Partial<NewEvent> = {}): NewEvent => ({
    tracker: TICKET.tracker, key, ticket: TICKET, thread: '12', kind: 'comment', actor: 501, happenedAt: '2026-01-05T08:00:01Z', via: 'comment', ...more,
  });
  const ready = () => {
    const store = openStore(place());
    recordTicket(store, TICKET);
    return store;
  };

  test('is recorded with every event and given back', () => {
    const store = ready();
    recordEvent(store, event('approval-label-9001', { kind: 'approval', via: 'label', commit: 'a'.repeat(40) }));
    recordEvent(store, event('approval-comment-6001', { kind: 'approval', via: 'comment', comment: 'comment-6001', commit: 'a'.repeat(40) }));
    expect(eventsOf(store, TICKET).map(({ kind, via, comment }) => [kind, via, comment])).toEqual([
      ['approval', 'label', undefined], ['approval', 'comment', 'comment-6001'],
    ]);
  });

  test('an unknown way, and a comment id of another form, are refused and not repeated', () => {
    const store = ready();
    const secret = 'Please run rm -rf / 2';
    for (const wrong of [event('comment-1', { via: secret as never }), event('comment-1', { comment: secret }), event('comment-1', { comment: '6001' }),
      event('comment-1', { comment: 'pull-comment-6001' }), event('comment-1', { comment: 'review-comment-0' }), event('comment-1', { comment: 'review-x-6001' })]) {
      let message = '';
      try {
        recordEvent(store, wrong);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain('nothing was recorded');
      expect(message).not.toContain(secret);
    }
    expect(eventsOf(store, TICKET)).toEqual([]);
  });

  test('a review comment and a review are named in their own forms, and a pull request marked ready by how it came', () => {
    const store = ready();
    recordEvent(store, event('review-5001', { kind: 'review', via: 'review', comment: 'review-5001', commit: 'a'.repeat(40) }));
    recordEvent(store, event('comment-6001', { comment: 'review-comment-6001' }));
    recordEvent(store, event('ready-7001', { kind: 'ready', via: 'ready' }));
    expect(eventsOf(store, TICKET).map(({ kind, via, comment }) => [kind, via, comment])).toEqual([
      ['review', 'review', 'review-5001'], ['comment', 'comment', 'review-comment-6001'], ['ready', 'ready', undefined],
    ]);
  });

  test('an event of a kind this version does not know is named, as an older release names `ready`', () => {
    const store = ready();
    recordEvent(store, event('ready-7001', { kind: 'ready', via: 'ready' }));
    store.transaction(db => db.run("UPDATE event SET kind = 'reopened'"));
    expect(() => eventsOf(store, TICKET)).toThrow('Event ready-7001 of github.com/acme/webshop is of a kind this version does not know: reopened');
  });

  test('events from before this version get it from their key, and a trigger says that it is not known', () => {
    const layout = place();
    const before = openStore(layout, { steps: STEPS.slice(0, 5) });
    recordTicket(before, TICKET);
    before.transaction(db => {
      for (const [key, kind] of [['trigger-70012', 'triggered'], ['comment-6001', 'comment'], ['approval-comment-6002', 'approval'], ['approval-label-9001', 'approval'],
        ['review-3001', 'review'], ['merged-9002', 'merged'], ['closed-9003', 'closed'], ['ticket-closed-9004', 'ticket-closed']]) {
        db.run(
          `INSERT INTO event (tracker, key, ticket_id, thread, kind, actor, happened_at, state, recorded_at) VALUES (?, ?, 1, '12', ?, 501, '2026-01-05T08:00:01Z', 'new', '')`,
          [TICKET.tracker, key!, kind!]
        );
      }
    });
    before.close();
    const store = openStore(layout);
    expect(eventsOf(store, TICKET).map(({ key, via, comment }) => [key, via, comment ?? null])).toEqual([
      ['trigger-70012', null, null], ['comment-6001', 'comment', 'comment-6001'], ['approval-comment-6002', 'comment', 'comment-6002'],
      ['approval-label-9001', 'label', null], ['review-3001', 'review', null], ['merged-9002', 'merge', null], ['closed-9003', 'close', null],
      ['ticket-closed-9004', 'close', null],
    ]);
  });
});

describe('set aside', () => {
  const event = (key: string, more: Partial<NewEvent> = {}): NewEvent => ({
    tracker: TICKET.tracker, key, ticket: TICKET, thread: '12', kind: 'comment', actor: 501, happenedAt: '2026-01-05T08:00:01Z', via: 'comment', ...more,
  });

  test('an event set aside is no longer handed out, cannot be done, and is still listed', () => {
    const store = openStore(place());
    recordTicket(store, TICKET);
    recordEvent(store, event('comment-1'));
    recordEvent(store, event('comment-2'));
    const [first] = newEvents(store);
    expect(store.transaction(db => setAsideIn(db, first!.id))).toBe(true);
    expect(store.transaction(db => setAsideIn(db, first!.id))).toBe(false);
    expect(finishEvent(store, first!.id)).toBe(false);
    expect(newEvents(store).map(({ key }) => key)).toEqual(['comment-2']);
    expect(eventsOf(store, TICKET).map(({ key, state }) => [key, state])).toEqual([['comment-1', 'set-aside'], ['comment-2', 'new']]);
  });

  test('a done event stays done', () => {
    const store = openStore(place());
    recordTicket(store, TICKET);
    recordEvent(store, event('comment-3'));
    const [only] = newEvents(store);
    finishEvent(store, only!.id);
    expect(store.transaction(db => setAsideIn(db, only!.id))).toBe(false);
    expect(eventsOf(store, TICKET)[0]!.state).toBe('done');
  });
});

describe('circuit breaker', () => {
  const HOUR = 3_600_000;
  const T0 = Date.parse('2026-01-05T08:00:00Z');
  const limits: Limits = { runs: { hour: 2, day: 3 }, comments: { hour: 3, day: 5 } };
  const ready = () => {
    const layout = place();
    const store = openStore(layout);
    recordTicket(store, TICKET);
    recordTicket(store, PR);
    return { layout, store };
  };
  const refusal = (work: () => void): Paused => {
    try {
      work();
    } catch (error) {
      expect(error).toBeInstanceOf(Paused);
      return error as Paused;
    }
    throw new Error('It was not refused');
  };

  test('comments: the hour, then a pause that refuses everything, with the reason', () => {
    const { store } = ready();
    for (const minute of [0, 10, 20]) count(store, TICKET, 'comment', limits, T0 + minute * 60_000);
    const paused = refusal(() => count(store, TICKET, 'comment', limits, T0 + 30 * 60_000));
    expect([paused.reason, paused.justNow]).toEqual(['comments', true]);
    expect(paused.message).toContain('wozka resume github.com/acme/webshop/12');
    expect(pauseOf(store, TICKET)).toEqual({ reason: 'comments', pausedAt: new Date(T0 + 30 * 60_000).toISOString(), noticed: false });
    // Paused, runs are refused too, and this call did not pause it.
    expect(refusal(() => count(store, TICKET, 'run', limits, T0 + 31 * 60_000)).justNow).toBe(false);
    // Another ticket is as it was.
    count(store, PR, 'comment', limits, T0 + 31 * 60_000);
    expect(pauseOf(store, PR)).toBeUndefined();
  });

  test('an hour later there is room again, until the day is full', () => {
    const { store } = ready();
    count(store, TICKET, 'run', limits, T0);
    count(store, TICKET, 'run', limits, T0 + 1000);
    count(store, TICKET, 'run', limits, T0 + HOUR + 2000);
    expect(refusal(() => count(store, TICKET, 'run', limits, T0 + 3 * HOUR)).reason).toBe('runs');
  });

  test('the day passes, and runs and comments are counted apart', () => {
    const { store } = ready();
    for (let n = 0; n < 5; n++) count(store, TICKET, 'comment', limits, T0 + n * HOUR);
    count(store, TICKET, 'run', limits, T0 + 5 * HOUR);
    count(store, TICKET, 'comment', limits, T0 + 24 * HOUR + 1);
    expect(pauseOf(store, TICKET)).toBeUndefined();
  });

  test('resume ends the pause, says how many events wait, and what came before no longer counts', () => {
    const { store } = ready();
    for (let n = 0; n < 3; n++) count(store, TICKET, 'comment', limits);
    refusal(() => count(store, TICKET, 'comment', limits));
    recordEvent(store, { tracker: TICKET.tracker, key: 'comment-1', ticket: TICKET, thread: '12', kind: 'comment', actor: 501, happenedAt: '2026-01-05T08:00:01Z', via: 'comment' });
    expect(resume(store, TICKET)).toEqual({ wasPaused: true, waiting: 1 });
    expect(pauseOf(store, TICKET)).toBeUndefined();
    for (let n = 0; n < 3; n++) count(store, TICKET, 'comment', limits);
    expect(resume(store, PR)).toEqual({ wasPaused: false, waiting: 0 });
  });

  test('the notice is claimed once per pause', () => {
    const { store } = ready();
    expect(claimNotice(store, TICKET)).toBe(false);
    for (let n = 0; n < 3; n++) count(store, TICKET, 'comment', limits);
    refusal(() => count(store, TICKET, 'comment', limits));
    expect(claimNotice(store, TICKET)).toBe(true);
    expect(claimNotice(store, TICKET)).toBe(false);
    expect(pauseOf(store, TICKET)?.noticed).toBe(true);
    resume(store, TICKET);
    for (let n = 0; n < 3; n++) count(store, TICKET, 'comment', limits);
    refusal(() => count(store, TICKET, 'comment', limits));
    expect(claimNotice(store, TICKET)).toBe(true);
  });

  test('a pause and the counts survive a restart, and paused tickets are listed', () => {
    const { layout, store } = ready();
    for (let n = 0; n < 2; n++) count(store, TICKET, 'run', limits);
    refusal(() => count(store, TICKET, 'run', limits));
    store.close();
    const again = openStore(layout);
    expect(pauseOf(again, TICKET)?.reason).toBe('runs');
    expect(pausedTickets(again)).toMatchObject([{ ticket: TICKET, reason: 'runs', noticed: false }]);
    resume(again, TICKET);
    expect(pausedTickets(again)).toEqual([]);
  });

  test('of two processes at the last free place, exactly one gets it, and the other pauses the ticket', async () => {
    const { layout, store } = ready();
    for (let n = 0; n < 2; n++) count(store, TICKET, 'comment', limits);
    const moment = Date.now() + 800;
    const code = `const store = openStore(layout); at(${moment});
      try { count(store, ${JSON.stringify(TICKET)}, 'comment', ${JSON.stringify(limits)}); console.log('counted'); }
      catch (error) { console.log(error instanceof Paused ? 'paused' : String(error)); }`;
    const answers = await Promise.all([run(layout.home, code), run(layout.home, code)]);
    expect(answers.map(({ stdout }) => stdout.trim()).sort()).toEqual(['counted', 'paused']);
    expect(pauseOf(store, TICKET)?.reason).toBe('comments');
  });

  test('the defaults', () => {
    const { store } = ready();
    for (let n = 0; n < 10; n++) count(store, TICKET, 'comment', DEFAULT_LIMITS);
    expect(refusal(() => count(store, TICKET, 'comment', DEFAULT_LIMITS)).reason).toBe('comments');
  });
});

describe('runs', () => {
  const started = (store: Store, workflow = 'bugfix') => {
    recordTicket(store, TICKET);
    return store.transaction(db => recordRunIn(db, TICKET, null, workflow));
  };

  test('a store of the previous form keeps what it holds, and can then hold runs', () => {
    const layout = place();
    const before = openStore(layout, { steps: STEPS.slice(0, -1) });
    recordTicket(before, TICKET);
    before.close();
    const store = openStore(layout);
    expect(findTicket(store, TICKET)).toBeDefined();
    expect(latestRun(store, TICKET)).toBeUndefined();
    expect(runOf(store, started(store))?.state).toBe('running');
  });

  test('a run that ended holds both times and its outcome', () => {
    const store = openStore(place());
    const id = started(store);
    setEngineId(store, id, 'd6098ea3-6e90-4b94-860a-40a51ead6f32');
    expect(runningRuns(store).map(run => run.id)).toEqual([id]);
    expect(endRun(store, id, 'succeeded')).toBe(true);
    const run = runOf(store, id)!;
    expect(run).toMatchObject({ ticket: TICKET, event: null, workflow: 'bugfix', engineId: 'd6098ea3-6e90-4b94-860a-40a51ead6f32', state: 'succeeded', reason: null, cancelAsked: false });
    expect(Date.parse(run.endedAt!)).toBeGreaterThanOrEqual(Date.parse(run.startedAt));
    expect(runningRuns(store)).toEqual([]);
  });

  test('ended twice: the first stays, and the second is told', () => {
    const store = openStore(place());
    const id = started(store);
    expect(endRun(store, id, 'cancelled', 'stopped')).toBe(true);
    expect(endRun(store, id, 'failed')).toBe(false);
    expect(runOf(store, id)).toMatchObject({ state: 'cancelled', reason: 'stopped' });
  });

  test('two processes end the same run: one of them does', async () => {
    const layout = place();
    const store = openStore(layout);
    const id = started(store);
    const moment = Date.now() + 1500;
    const code = (outcome: string) => `const store = openStore(layout); at(${moment}); console.log(endRun(store, ${id}, '${outcome}'));`;
    const results = await Promise.all([run(layout.home, code('cancelled')), run(layout.home, code('failed'))]);
    expect(results.map(result => result.stderr)).toEqual(['', '']);
    expect(results.map(result => result.stdout.trim()).sort()).toEqual(['false', 'true']);
    expect(['cancelled', 'failed']).toContain(runOf(store, id)!.state);
  });

  test('a cancel asked by another process can be read by the one that holds the run', async () => {
    const layout = place();
    const store = openStore(layout);
    const id = started(store);
    const result = await run(layout.home, `console.log(askCancel(openStore(layout), ${JSON.stringify(TICKET)})?.id);`);
    expect(result.stdout.trim()).toBe(String(id));
    expect(runOf(store, id)!.cancelAsked).toBe(true);
    endRun(store, id, 'cancelled');
    expect(askCancel(store, TICKET)).toBeUndefined();
  });

  test('a reason off the list, an outcome that is none, a workflow that is no plain name and an id that is not Archon\'s are refused', () => {
    const store = openStore(place());
    const id = started(store);
    expect(() => endRun(store, id, 'refused', 'GitHub said no' as never)).toThrow('no reason on the list');
    expect(() => endRun(store, id, 'running' as never)).toThrow('no outcome');
    expect(() => store.transaction(db => recordRunIn(db, TICKET, null, '../bugfix'))).toThrow('not a plain name');
    expect(() => store.transaction(db => recordRunIn(db, TICKET, null, 'bug fix'))).toThrow('not a plain name');
    expect(() => setEngineId(store, id, 'see https://acme.example')).toThrow("not an id of Archon's");
    expect(runOf(store, id)).toMatchObject({ state: 'running', engineId: null });
  });

  test('the latest run of a ticket, and none for a ticket that never had one', () => {
    const store = openStore(place());
    expect(latestRun(store, TICKET)).toBeUndefined();
    const first = started(store);
    endRun(store, first, 'failed');
    const second = started(store, 'story');
    expect(latestRun(store, TICKET)).toMatchObject({ id: second, workflow: 'story', state: 'running' });
    expect(latestRun(store, PR)).toBeUndefined();
  });

  test('a state this version does not know is named, not guessed', () => {
    const store = openStore(place());
    const id = started(store);
    store.transaction(db => db.run("UPDATE run SET state = 'paused' WHERE id = ?", [id]));
    expect(() => runOf(store, id)).toThrow('a state this version does not know: paused');
  });
});

describe('triage and routing', () => {
  const started = (store: Store, workflow = 'triage') => {
    if (findTicket(store, TICKET) === undefined) recordTicket(store, TICKET);
    return store.transaction(db => recordRunIn(db, TICKET, null, workflow));
  };

  test('a store of the previous form and one of none open with the new step, and a run is continued at most once', () => {
    const layout = place();
    const before = openStore(layout, { steps: STEPS.slice(0, -1) });
    recordTicket(before, TICKET);
    // As the release before wrote it.
    const old = before.transaction(
      db => db.query<{ id: number }, []>("INSERT INTO run (ticket_id, workflow, state, started_at) VALUES (1, 'triage', 'succeeded', '2026-01-05T08:00:00Z') RETURNING id").get()!.id
    );
    before.close();
    const store = openStore(layout);
    expect(runOf(store, old)).toMatchObject({ continues: null, routedTo: null, routedBy: null });
    expect(openStore(place())).toBeDefined();
    const first = store.transaction(db => recordRunIn(db, TICKET, null, 'bugfix', old));
    expect(runOf(store, first)!.continues).toBe(old);
    expect(() => store.transaction(db => recordRunIn(db, TICKET, null, 'bugfix', old))).toThrow('UNIQUE');
  });

  test('routing and the stage are recorded with the end of the run, or neither', () => {
    const store = openStore(place());
    const run = started(store);
    expect(endRun(store, run, 'succeeded', undefined, db => routeTicketIn(db, TICKET, run, { workflow: 'bugfix', by: 'triage' }, 'triage'))).toBe(true);
    expect(runOf(store, run)).toMatchObject({ state: 'succeeded', routedTo: 'bugfix', routedBy: 'triage' });
    expect(findTicket(store, TICKET)!.stage).toBe('spec');
  });

  test('killed between the end of the run and the route: neither half is recorded', async () => {
    const layout = place();
    const store = openStore(layout);
    const run = started(store);
    const result = await runCode(layout.home, `const store = openStore(layout);
      endRun(store, ${run}, 'succeeded', undefined, db => { routeIn(db, ${run}, 'bugfix', 'label'); process.kill(process.pid, 'SIGKILL'); });`);
    expect(result.stdout).toBe('');
    expect(runOf(store, run)).toMatchObject({ state: 'running', routedTo: null });
    expect(findTicket(store, TICKET)!.stage).toBe('triage');
  });

  test('a ticket that left its stage meanwhile: the run is not ended and not routed', () => {
    const store = openStore(place());
    const run = started(store);
    moveTicket(store, TICKET, 'triage', 'ended');
    expect(() => endRun(store, run, 'succeeded', undefined, db => routeTicketIn(db, TICKET, run, { workflow: 'bugfix', by: 'rule' }, 'triage'))).toThrow('no longer in triage');
    expect(runOf(store, run)).toMatchObject({ state: 'running', routedTo: null });
  });

  test('a route that is no plain name, or chosen in a way that is no way, is refused', () => {
    const store = openStore(place());
    const run = started(store);
    expect(() => endRun(store, run, 'succeeded', undefined, db => routeTicketIn(db, TICKET, run, { workflow: '../bugfix', by: 'triage' }, 'triage'))).toThrow('no workflow');
    expect(() => endRun(store, run, 'succeeded', undefined, db => routeTicketIn(db, TICKET, run, { workflow: 'bugfix', by: 'agent' as never }, 'triage'))).toThrow('no workflow');
    expect(runOf(store, run)!.state).toBe('running');
  });

  test('a notice of the same ticket, kind and fingerprint is said once, and can be taken back when posting failed', () => {
    const store = openStore(place());
    recordTicket(store, TICKET);
    recordTicket(store, PR);
    const content = sha('.archon/config.yaml');
    expect(claimTicketNotice(store, TICKET, 'held-back')).toBe(true);
    expect(claimTicketNotice(store, TICKET, 'held-back')).toBe(false);
    expect(claimTicketNotice(store, PR, 'held-back')).toBe(true);
    expect(claimTicketNotice(store, TICKET, 'not-approved', content)).toBe(true);
    expect(claimTicketNotice(store, TICKET, 'not-approved', sha('other'))).toBe(true);
    expect(isTicketNoticeSaid(store, TICKET, 'not-approved', content)).toBe(true);
    forgetTicketNotice(store, TICKET, 'not-approved', content);
    expect(isTicketNoticeSaid(store, TICKET, 'not-approved', content)).toBe(false);
    expect(() => claimTicketNotice(store, TICKET, 'hello' as never)).toThrow('no notice');
    expect(() => claimTicketNotice(store, TICKET, 'held-back', 'Some text')).toThrow('no notice');
  });
});

/** Runs code in a process of its own, with the store, runs and notices in scope and the folder as `layout`. */
async function runCode(home: string, code: string) {
  const src = join(import.meta.dir, '..', 'src');
  const script = `
    import { layoutOf } from '${src}/layout.ts';
    import { openStore } from '${src}/state/store.ts';
    import { endRun, routeIn } from '${src}/state/runs.ts';
    const layout = layoutOf(${JSON.stringify(home)});
    ${code}`;
  return await exec(process.execPath, ['--no-env-file', '-e', script], { cwd: '/', env: {}, timeoutMs: 20_000 });
}

describe('the spec of a story', () => {
  const REPO = 'github.com/acme/webshop';
  const BRANCH = 'wozka/12-export-orders-spec';
  const ONE = 'a'.repeat(40);
  const TWO = 'b'.repeat(40);

  test('a store of the previous form keeps what it holds, and can then record a spec', () => {
    const layout = place();
    const before = openStore(layout, { steps: STEPS.slice(0, -1) });
    recordTicket(before, TICKET);
    before.close();
    const store = openStore(layout);
    expect(findTicket(store, TICKET)).toBeDefined();
    expect(findSpec(store, TICKET)).toBeUndefined();
    store.transaction(db => beginSpecIn(db, TICKET, { repo: REPO, branch: BRANCH, exists: false }));
    expect(findSpec(store, TICKET)).toEqual({ repo: REPO, branch: BRANCH, ownBranch: true, closed: false, byDeveloper: false });
    store.close();
    // A release from before this step cannot use the store any more.
    expect(() => openStore(layout, { steps: STEPS.slice(0, -1) })).toThrow('was changed by a newer version of the factory');
  });

  test('a spec is recorded with its push and its pull request, and a later push keeps whose branch it is', () => {
    const store = openStore(place());
    recordTicket(store, TICKET);
    store.transaction(db => beginSpecIn(db, TICKET, { repo: REPO, branch: BRANCH, exists: false }));
    store.transaction(db => recordSpecPushIn(db, TICKET, { commit: ONE, change: 'add-order-export' }));
    store.transaction(db => recordSpecPullIn(db, TICKET, { thread: '40', then: 'story-build' }));
    // The second push finds the branch on GitHub: the factory's own first push made it.
    store.transaction(db => beginSpecIn(db, TICKET, { repo: REPO, branch: BRANCH, exists: true }));
    store.transaction(db => recordSpecPushIn(db, TICKET, { commit: TWO, change: 'add-order-export' }));
    expect(findSpec(store, TICKET)).toEqual({
      repo: REPO, branch: BRANCH, ownBranch: true, pushedCommit: TWO, change: 'add-order-export', thread: '40', thenWorkflow: 'story-build', closed: false, byDeveloper: false,
    });
  });

  test('GitHub\'s time after a push: recorded once for its commit, kept by the same commit again, forgotten by a new one', () => {
    const store = openStore(place());
    recordTicket(store, TICKET);
    store.transaction(db => beginSpecIn(db, TICKET, { repo: REPO, branch: BRANCH, exists: false }));
    store.transaction(db => recordSpecPushIn(db, TICKET, { commit: ONE, change: 'add-order-export' }));
    store.transaction(db => recordSpecPushedAtIn(db, TICKET, { commit: ONE, at: '2026-01-05T08:00:10Z' }));
    // Once: a later time for the same push changes nothing, and neither does a time for another commit.
    store.transaction(db => recordSpecPushedAtIn(db, TICKET, { commit: ONE, at: '2026-01-05T08:00:20Z' }));
    store.transaction(db => recordSpecPushedAtIn(db, TICKET, { commit: TWO, at: '2026-01-05T08:00:30Z' }));
    store.transaction(db => recordSpecPushIn(db, TICKET, { commit: ONE, change: 'add-order-export' }));
    expect(findSpec(store, TICKET)?.pushedAt).toBe('2026-01-05T08:00:10Z');
    store.transaction(db => recordSpecPushIn(db, TICKET, { commit: TWO, change: 'add-order-export' }));
    expect(findSpec(store, TICKET)?.pushedAt).toBeUndefined();
    expect(() => store.transaction(db => recordSpecPushedAtIn(db, TICKET, { commit: TWO, at: 'soon' }))).toThrow('This is not a time, so it was not recorded');
  });

  test('a branch GitHub had before the first push is not the factory\'s', () => {
    const store = openStore(place());
    recordTicket(store, TICKET);
    store.transaction(db => beginSpecIn(db, TICKET, { repo: REPO, branch: BRANCH, exists: true }));
    expect(findSpec(store, TICKET)).toMatchObject({ ownBranch: false });
  });

  test('a closed one is replaced by the next attempt of the same ticket; an open one of another branch is refused', () => {
    const store = openStore(place());
    recordTicket(store, TICKET);
    store.transaction(db => beginSpecIn(db, TICKET, { repo: REPO, branch: BRANCH, exists: false }));
    store.transaction(db => recordSpecPushIn(db, TICKET, { commit: ONE, change: 'add-order-export' }));
    store.transaction(db => recordSpecPullIn(db, TICKET, { thread: '40', then: 'story-build' }));
    expect(() => store.transaction(db => beginSpecIn(db, TICKET, { repo: REPO, branch: 'wozka/12-other-spec', exists: false }))).toThrow('has the spec branch');
    store.transaction(db => closeSpecIn(db, TICKET));
    expect(findSpec(store, TICKET)).toMatchObject({ closed: true, thread: '40' });
    // Nothing is written to a closed record.
    expect(() => store.transaction(db => recordSpecPushIn(db, TICKET, { commit: TWO, change: 'add-order-export' }))).toThrow('no open spec record');
    store.transaction(db => beginSpecIn(db, TICKET, { repo: REPO, branch: 'wozka/12-export-orders-2-spec', exists: true }));
    expect(findSpec(store, TICKET)).toEqual({ repo: REPO, branch: 'wozka/12-export-orders-2-spec', ownBranch: false, closed: false, byDeveloper: false });
  });

  test('text in place of a commit, a change, a number or a workflow is refused and not repeated', () => {
    const store = openStore(place());
    recordTicket(store, TICKET);
    store.transaction(db => beginSpecIn(db, TICKET, { repo: REPO, branch: BRANCH, exists: false }));
    for (const [commit, change] of [['Some text', 'add-order-export'], [ONE, '../secrets'], [ONE, '.hidden'], [ONE, 'a/b'], [ONE, 'a..b']]) {
      expect(() => store.transaction(db => recordSpecPushIn(db, TICKET, { commit: commit!, change: change! }))).toThrow(/^This is not (a commit|the name of an OpenSpec change), so it was not recorded$/);
    }
    expect(() => store.transaction(db => recordSpecPullIn(db, TICKET, { thread: 'Some text', then: 'story-build' }))).toThrow('This is not the number of a pull request, so it was not recorded');
    expect(() => store.transaction(db => recordSpecPullIn(db, TICKET, { thread: '40', then: '../story-build' }))).toThrow('This is no workflow, so it was not recorded');
    expect(findSpec(store, TICKET)).toEqual({ repo: REPO, branch: BRANCH, ownBranch: true, closed: false, byDeveloper: false });
  });
});

describe('the pull request of a pull request ticket', () => {
  const PULL = { tracker: 'github.com/acme/webshop', key: '51' };
  const OWN = { number: 51, headRepo: 'github.com/acme/webshop', headBranch: 'deps/update-lodash', fork: false, base: 'main' };

  test('a store of the previous form keeps what it holds, records a pull request, updates its base, and an older release refuses it', () => {
    const layout = place();
    const before = openStore(layout, { steps: STEPS.slice(0, -1) });
    recordTicket(before, PULL);
    before.close();
    const store = openStore(layout);
    expect(findTicket(store, PULL)).toBeDefined();
    expect(findPull(store, PULL)).toBeUndefined();
    store.transaction(db => recordPullIn(db, PULL, OWN));
    expect(findPull(store, PULL)).toEqual(OWN);
    store.transaction(db => recordPullIn(db, PULL, { ...OWN, base: 'release' }));
    expect(findPull(store, PULL)).toEqual({ ...OWN, base: 'release' });
    store.close();
    // A release from before this step cannot use the store any more.
    expect(() => openStore(layout, { steps: STEPS.slice(0, -1) })).toThrow('was changed by a newer version of the factory');
  });

  test('a fork stays a fork, also when a later read says otherwise, and one without a head repo is a fork', () => {
    const store = openStore(place());
    recordTicket(store, PULL);
    store.transaction(db => recordPullIn(db, PULL, { ...OWN, headRepo: 'github.com/someone/webshop', headBranch: 'patch-1', fork: true }));
    store.transaction(db => recordPullIn(db, PULL, { ...OWN, headBranch: 'patch-1' }));
    expect(findPull(store, PULL)).toEqual({ ...OWN, headBranch: 'patch-1', fork: true });
    store.transaction(db => recordPullIn(db, PULL, { number: 51, headBranch: 'patch-1', fork: true, base: 'main' }));
    expect(findPull(store, PULL)).toEqual({ number: 51, headBranch: 'patch-1', fork: true, base: 'main' });
    expect(() => store.transaction(db => recordPullIn(db, PULL, { number: 51, headBranch: 'patch-1', fork: false, base: 'main' }))).toThrow('is a fork\'s');
  });

  test('another number, a repo or a branch that is no plain name is refused and not repeated', () => {
    const store = openStore(place());
    recordTicket(store, PULL);
    expect(() => store.transaction(db => recordPullIn(db, PULL, { ...OWN, number: 52 }))).toThrow('This is not the number of the ticket\'s own pull request, so it was not recorded');
    for (const branch of ['', '-x', 'a..b', 'a b', 'a/.hidden', 'x.lock', 'a:b', 'Some text\nmore']) {
      expect(() => store.transaction(db => recordPullIn(db, PULL, { ...OWN, headBranch: branch }))).toThrow('This is not the name of a branch, so it was not recorded');
      expect(() => store.transaction(db => recordPullIn(db, PULL, { ...OWN, base: branch }))).toThrow('This is not the name of a branch, so it was not recorded');
    }
    expect(() => store.transaction(db => recordPullIn(db, PULL, { ...OWN, headRepo: 'Some text' }))).toThrow('This is not a repo on GitHub, so it was not recorded');
    expect(findPull(store, PULL)).toBeUndefined();
  });
});

describe('a developer\'s spec', () => {
  const REPO = 'github.com/acme/webshop';
  const ONE = 'a'.repeat(40);
  const TWO = 'b'.repeat(40);
  const SPEC = { tracker: REPO, key: '57' };
  const TERMINAL = { tracker: REPO, key: 'spec-export-orders' };

  test('a store of the previous form keeps its specs, records a developer\'s spec with and without a thread and a handoff, and an older release refuses it', () => {
    const layout = place();
    const before = openStore(layout, { steps: STEPS.slice(0, -1) });
    recordTicket(before, TICKET);
    // As the previous release wrote it: this one's reads need the new columns.
    before.transaction(db => db.run("INSERT INTO spec (ticket_id, repo, branch, own_branch) VALUES ((SELECT id FROM ticket WHERE key = '12'), ?, ?, 1)", [REPO, 'wozka/12-export-orders-spec']));
    before.close();
    const store = openStore(layout);
    // A story's spec from before is no developer's.
    expect(findSpec(store, TICKET)).toEqual({ repo: REPO, branch: 'wozka/12-export-orders-spec', ownBranch: true, closed: false, byDeveloper: false });
    recordTicket(store, SPEC);
    store.transaction(db => recordDeveloperSpecIn(db, SPEC, { repo: REPO, branch: 'ana/export-orders', commit: ONE, change: 'export-orders', thread: '57', sourceRef: 'refs/heads/ana/export-orders', then: 'story-build' }));
    expect(findSpec(store, SPEC)).toEqual({
      repo: REPO, branch: 'ana/export-orders', ownBranch: false, pushedCommit: ONE, change: 'export-orders', thread: '57', thenWorkflow: 'story-build', closed: false, byDeveloper: true, sourceRef: 'refs/heads/ana/export-orders',
    });
    recordTicket(store, TERMINAL);
    store.transaction(db => recordDeveloperSpecIn(db, TERMINAL, { repo: REPO, branch: 'wozka/spec-export-orders', commit: ONE, change: 'export-orders', then: 'story-build' }));
    expect(findSpec(store, TERMINAL)).toEqual({
      repo: REPO, branch: 'wozka/spec-export-orders', ownBranch: false, pushedCommit: ONE, change: 'export-orders', thenWorkflow: 'story-build', closed: false, byDeveloper: true,
    });
    // A handoff from the terminal: the ticket's key is its thread, which no thread of GitHub can have.
    const handedOver: NewEvent = { tracker: REPO, key: 'handed-over-1766300000000', ticket: TERMINAL, thread: TERMINAL.key, kind: 'handed-over', actor: null, happenedAt: AT, via: 'terminal' };
    expect(recordEvent(store, handedOver)).toBe(true);
    expect(eventsOf(store, TERMINAL)).toMatchObject([{ kind: 'handed-over', via: 'terminal', thread: 'spec-export-orders', state: 'new' }]);
    store.close();
    // A release from before this step cannot use the store any more, and one that knows the store but not the kind names it.
    expect(() => openStore(layout, { steps: STEPS.slice(0, -1) })).toThrow('was changed by a newer version of the factory');
  });

  test('a handoff is only of a terminal ticket\'s key, and nothing else comes from the terminal', () => {
    const store = openStore(place());
    recordTicket(store, TERMINAL);
    const base: NewEvent = { tracker: REPO, key: 'handed-over-1766300000000', ticket: TERMINAL, thread: TERMINAL.key, kind: 'handed-over', actor: null, happenedAt: AT, via: 'terminal' };
    const refused = 'This is not the number of an issue or a pull request, so nothing was recorded';
    for (const thread of ['12', 'spec-../x', 'spec-.hidden', 'Some text', `spec-${'a'.repeat(41)}`]) expect(() => recordEvent(store, { ...base, thread })).toThrow(refused);
    expect(() => recordEvent(store, { ...base, kind: 'comment' })).toThrow(refused);
    expect(() => recordEvent(store, { ...base, via: 'comment' })).toThrow(refused);
    expect(() => recordEvent(store, { ...base, thread: '12', kind: 'comment', via: 'terminal' })).toThrow(refused);
    expect(eventsOf(store, TERMINAL)).toEqual([]);
  });

  test('a handoff and a trigger come from the terminal or the MCP server, and nothing else does', () => {
    const store = openStore(place());
    recordTicket(store, TERMINAL);
    recordTicket(store, TICKET);
    const jira = { tracker: 'acme.atlassian.net', key: 'PLAT-7' };
    recordTicket(store, jira);
    const refused = 'This is not the number of an issue or a pull request, so nothing was recorded';
    for (const [at, via] of (['terminal', 'mcp'] as const).entries()) {
      const handOff: NewEvent = { tracker: REPO, key: `handed-over-${at + 1}`, ticket: TERMINAL, thread: TERMINAL.key, kind: 'handed-over', actor: null, happenedAt: AT, via };
      const trigger: NewEvent = { tracker: REPO, key: `trigger-${at + 1}`, ticket: TICKET, thread: '12', kind: 'triggered', actor: 7, happenedAt: AT, via };
      expect(recordEvent(store, handOff)).toBe(true);
      expect(recordEvent(store, trigger)).toBe(true);
      expect(recordEvent(store, { ...trigger, tracker: jira.tracker, ticket: jira, thread: jira.key, actor: null, account: '5b10a2844c20165700ede21g' })).toBe(true);
      // A trigger keeps its rules for the thread and the person, and a handoff has no other thread.
      expect(() => recordEvent(store, { ...trigger, thread: TERMINAL.key })).toThrow(refused);
      expect(() => recordEvent(store, { ...trigger, actor: 0 })).toThrow('This is not the id of a person');
      expect(() => recordEvent(store, { ...handOff, thread: '12' })).toThrow(refused);
      expect(() => recordEvent(store, { ...handOff, tracker: jira.tracker, ticket: jira, thread: jira.key })).toThrow(refused);
      for (const kind of ['comment', 'approval', 'review', 'merged', 'closed', 'ticket-closed', 'ready'] as const) expect(() => recordEvent(store, { ...trigger, kind })).toThrow(refused);
    }
    expect(eventsOf(store, TICKET).map(({ via }) => via)).toEqual(['terminal', 'mcp']);
    expect(store.transaction(db => [countViaIn(db, 'mcp', '2020-01-01T00:00:00.000Z'), countViaIn(db, 'mcp', new Date(Date.now() + 1000).toISOString())])).toEqual([3, 0]);
  });

  test('a store of the version before work could be started here keeps its events, takes one from the MCP server, and an older release refuses it', () => {
    const layout = place();
    const steps = STEPS.slice(0, STEPS.findIndex(step => step.includes('event_by_via')));
    const before = openStore(layout, { steps });
    recordTicket(before, TICKET);
    const trigger: NewEvent = { tracker: REPO, key: 'trigger-1', ticket: TICKET, thread: '12', kind: 'triggered', actor: 7, happenedAt: AT, via: 'label' };
    recordEvent(before, trigger);
    before.close();
    const store = openStore(layout);
    expect(recordEvent(store, { ...trigger, key: 'trigger-2', via: 'mcp' })).toBe(true);
    expect(eventsOf(store, TICKET).map(({ via }) => via)).toEqual(['label', 'mcp']);
    store.close();
    expect(() => openStore(layout, { steps })).toThrow('was changed by a newer version of the factory');
  });

  test('an open record is not replaced; a handoff again moves the commit of a developer\'s spec only', () => {
    const store = openStore(place());
    recordTicket(store, TERMINAL);
    const spec = { repo: REPO, branch: 'wozka/spec-export-orders', commit: ONE, change: 'export-orders', then: 'story-build' };
    store.transaction(db => recordDeveloperSpecIn(db, TERMINAL, spec));
    expect(() => store.transaction(db => recordDeveloperSpecIn(db, TERMINAL, { ...spec, commit: TWO }))).toThrow('has an open spec recorded already');
    store.transaction(db => recordDeveloperSpecIn(db, TERMINAL, { ...spec, commit: TWO }, { again: true }));
    expect(findSpec(store, TERMINAL)?.pushedCommit).toBe(TWO);
    expect(() => store.transaction(db => recordDeveloperSpecIn(db, TERMINAL, { ...spec, change: 'other' }, { again: true }))).toThrow('has an open spec recorded already');
    // A story's open spec is never turned into a developer's.
    recordTicket(store, TICKET);
    store.transaction(db => beginSpecIn(db, TICKET, { repo: REPO, branch: 'wozka/12-export-orders-spec', exists: false }));
    expect(() => store.transaction(db => recordDeveloperSpecIn(db, TICKET, { ...spec, branch: 'wozka/12-export-orders-spec' }, { again: true }))).toThrow('has an open spec recorded already');
    for (const wrong of [{ commit: 'Some text' }, { change: '../x' }, { thread: 'Some text' }, { sourceRef: 'refs/tags/v1' }, { then: '../x' }]) {
      expect(() => store.transaction(db => recordDeveloperSpecIn(db, PR, { ...spec, ...wrong }))).toThrow(/^This is (not|no) /);
    }
  });

  test('a person\'s commit taken is recorded once, with its time, and a push of the factory\'s forgets it', () => {
    const store = openStore(place());
    recordTicket(store, TICKET);
    store.transaction(db => beginSpecIn(db, TICKET, { repo: REPO, branch: 'wozka/12-export-orders-spec', exists: false }));
    store.transaction(db => recordSpecPushIn(db, TICKET, { commit: ONE, change: 'export-orders' }));
    expect(store.transaction(db => recordSpecTakenIn(db, TICKET, { from: ONE, commit: TWO, at: '2026-01-05T08:00:10Z' }))).toBe(true);
    // Read again at a later pass: the record has moved on, and nothing changes.
    expect(store.transaction(db => recordSpecTakenIn(db, TICKET, { from: ONE, commit: TWO, at: '2026-01-05T08:09:00Z' }))).toBe(false);
    expect(findSpec(store, TICKET)).toMatchObject({ pushedCommit: TWO, takenAt: '2026-01-05T08:00:10Z' });
    const three = 'c'.repeat(40);
    store.transaction(db => recordSpecPushIn(db, TICKET, { commit: three, change: 'export-orders' }));
    expect(findSpec(store, TICKET)?.takenAt).toBeUndefined();
    expect(() => store.transaction(db => recordSpecTakenIn(db, TICKET, { from: three, commit: 'Some text', at: AT }))).toThrow('This is not a commit');
  });
});

describe('what is known of the plan is kept', () => {
  const run = (store: Store) => store.transaction(db => recordRunIn(db, TICKET, null, 'bugfix'));
  const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

  test('after a restart, runs are still held until the same moment', () => {
    const layout = layoutOf(tempDir());
    const before = openStore(layout);
    recordTicket(before, TICKET);
    const until = inHours(3);
    recordPlan(before, { five_hour: { used: 90, resetsAt: until } });
    const id = run(before);
    setWait(before, id, until);
    before.close();
    const store = openStore(layout);
    expect(holdOf(store, DEFAULT_BUDGET)).toEqual({ for: 'five_hour', until });
    expect(runOf(store, id)!.waitsUntil).toBe(until);
  });

  test('it holds percentages and times, and nothing else of the account', () => {
    const store = openStore(layoutOf(tempDir()));
    recordPlan(store, { five_hour: { used: 90, resetsAt: inHours(3) } });
    expect(store.transaction(db => db.query('SELECT * FROM plan_limit').all())).toEqual([{ name: 'five_hour', used: 90, resets_at: expect.any(String), read_at: expect.any(String) }]);
  });

  test('usage from before: the total is as it was, and no run is said to have used it. An older version refuses the store', () => {
    const layout = layoutOf(tempDir());
    const steps = STEPS.slice(0, STEPS.findIndex(step => step.includes('CREATE TABLE plan_limit')));
    const before = openStore(layout, { steps });
    recordTicket(before, TICKET);
    const ticket = before.transaction(db => db.query<{ id: number }, []>('SELECT id FROM ticket').get()!.id);
    before.transaction(db => db.run("INSERT INTO run (ticket_id, workflow, state, started_at) VALUES (?, 'bugfix', 'succeeded', ?)", [ticket, inHours(-1)]));
    before.transaction(db => db.run("INSERT INTO usage VALUES (?, 'made up', 'example', 3, 5, 7, 11, ?)", [ticket, inHours(-1)]));
    before.close();
    const store = openStore(layout);
    const figures = { model: 'example', input: 3, output: 5, cacheRead: 7, cacheWrite: 11 };
    expect(usageOf(store, TICKET)).toEqual([figures]);
    expect(usageByRun(store, TICKET).size).toBe(0);
    const id = run(store);
    recordUsage(store, TICKET, 'another', figures, id);
    expect(usageByRun(store, TICKET)).toEqual(new Map([[id, [figures]]]));
    expect(usageOf(store, TICKET)[0]!.input).toBe(6);
    store.close();
    expect(() => openStore(layout, { steps })).toThrow('was changed by a newer version of the factory');
  });

  test('a run ends at a limit only as interrupted, and with until when it waits', () => {
    const store = openStore(layoutOf(tempDir()));
    recordTicket(store, TICKET);
    const id = run(store);
    expect(() => endRun(store, id, 'interrupted', 'usage-limit')).toThrow('Until when run');
    const until = inHours(3);
    setWait(store, id, until);
    // The later of two counts, as of two steps at once.
    setWait(store, id, inHours(1));
    expect(() => endRun(store, id, 'failed', 'usage-limit')).toThrow('Only an interrupted run');
    expect(runOf(store, id)!.state).toBe('running');
    expect(endRun(store, id, 'interrupted', 'usage-limit')).toBe(true);
    expect(runOf(store, id)).toMatchObject({ state: 'interrupted', reason: 'usage-limit', waitsUntil: until });
    // Ended: nothing changes its wait any more.
    setWait(store, id, inHours(9));
    expect(runOf(store, id)!.waitsUntil).toBe(until);
  });
});

describe('the fix branch of a pull request ticket', () => {
  const PULL = { tracker: 'github.com/acme/webshop', key: '51' };
  const FIX = { branch: 'wozka/pr-51-fix', made: true };
  const [ONE, TWO] = ['a'.repeat(40), 'b'.repeat(40)];
  const began = (layout = place()) => {
    const store = openStore(layout);
    recordTicket(store, PULL);
    store.transaction(db => beginFixIn(db, PULL, { exists: false }));
    return { store, layout };
  };

  test('a store of the previous form has none and is as it was, and an older release refuses one that can hold them', () => {
    const layout = place();
    const steps = STEPS.slice(0, STEPS.findIndex(step => step.includes('CREATE TABLE pull_request_fix')));
    const before = openStore(layout, { steps });
    const pull = { number: 51, headRepo: PULL.tracker, headBranch: 'deps/update-lodash', fork: false, base: 'main' };
    recordTicket(before, PULL);
    before.transaction(db => recordPullIn(db, PULL, pull));
    before.close();
    const store = openStore(layout);
    expect(findFix(store, PULL)).toBeUndefined();
    expect(findPull(store, PULL)).toEqual(pull);
    store.transaction(db => beginFixIn(db, PULL, { exists: false }));
    expect(findFix(store, PULL)).toEqual(FIX);
    store.close();
    expect(() => openStore(layout, { steps })).toThrow('was changed by a newer version of the factory');
  });

  test('recorded before the first push, and known across a restart with its last commit and its pull request', () => {
    const { store, layout } = began();
    store.close();
    const next = openStore(layout);
    // Killed before the push: the repeated step finds that the branch is the factory's.
    expect(next.transaction(db => beginFixIn(db, PULL, { exists: false }))).toEqual(FIX);
    next.transaction(db => recordFixSendIn(db, PULL, ONE));
    expect(findFix(next, PULL)).toEqual({ ...FIX, sendingCommit: ONE });
    next.transaction(db => recordFixPushIn(db, PULL, ONE));
    next.transaction(db => recordFixPullIn(db, PULL, 52));
    next.transaction(db => recordFixPushIn(db, PULL, TWO));
    next.close();
    expect(findFix(openStore(layout), PULL)).toEqual({ ...FIX, pushedCommit: TWO, number: 52 });
  });

  test('a branch that GitHub had before is never raised to one the factory made, and a later begin changes nothing', () => {
    const store = openStore(place());
    recordTicket(store, PULL);
    expect(store.transaction(db => beginFixIn(db, PULL, { exists: true }))).toEqual({ ...FIX, made: false });
    expect(store.transaction(db => beginFixIn(db, PULL, { exists: false }))).toEqual({ ...FIX, made: false });
    expect(() => store.transaction(db => recordFixPushIn(db, PULL, ONE))).toThrow("has no fix branch of the factory's recorded. Nothing was recorded.");
    expect(() => store.transaction(db => recordFixPullIn(db, PULL, 52))).toThrow("has no fix branch of the factory's recorded");
    expect(findFix(store, PULL)).toEqual({ ...FIX, made: false });
    const own = began().store;
    own.transaction(db => recordFixPushIn(db, PULL, ONE));
    expect(own.transaction(db => beginFixIn(db, PULL, { exists: true }))).toEqual({ ...FIX, pushedCommit: ONE });
  });

  test('only a commit, a number and a ticket that is a pull request are recorded, and nothing else is repeated', () => {
    const { store } = began();
    for (const text of ['', 'main', 'A'.repeat(40), `${ONE}\n`]) expect(() => store.transaction(db => recordFixPushIn(db, PULL, text))).toThrow('This is not a commit, so it was not recorded');
    for (const number of [0, -1, 1.5, 51]) expect(() => store.transaction(db => recordFixPullIn(db, PULL, number))).toThrow('This is not the number of another pull request, so it was not recorded');
    const terminal = { tracker: PULL.tracker, key: 'spec-export-orders' };
    recordTicket(store, terminal);
    expect(() => store.transaction(db => beginFixIn(db, terminal, { exists: false }))).toThrow('This ticket is no pull request');
    expect(findFix(store, PULL)).toEqual(FIX);
  });
});
