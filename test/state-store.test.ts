import { Database } from 'bun:sqlite';
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { exec } from '../src/exec.ts';
import { type Journal, writeJournal } from '../src/journal.ts';
import { layoutOf } from '../src/layout.ts';
import { approvalsOf, approve, isApproved, revoke } from '../src/state/approvals.ts';
import { announceComment, confirmComment, isOwnComment, withdrawComment } from '../src/state/comments.ts';
import { allSandboxes, changeSandbox, findSandbox, forgetSandbox, recordSandbox } from '../src/state/sandboxes.ts';
import { copyStore, openStore, STEPS, type Store } from '../src/state/store.ts';
import { findTicket, moveTicket, openTickets, recordTicket } from '../src/state/tickets.ts';
import { recordUsage, usageOf } from '../src/state/usage.ts';
import { eventsOf, feedOf, finishEvent, finishEventIn, isKnownEvent, keepFeedIn, type NewEvent, newEvents, recordEvent, recordEventIn } from '../src/state/events.ts';
import { findThread, openPullRequestsIn, recordThread, setThreadOpen, threadsOf } from '../src/state/threads.ts';
import { tempDir } from './helpers.ts';

setDefaultTimeout(30_000);

const TICKET = { tracker: 'github.com/acme/webshop', key: '12' };
const PR = { tracker: 'github.com/acme/webshop', key: '13' };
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
    confirmComment(store, announce(store), 'c1');
    expect(isOwnComment(store, TICKET, { id: 'c1', fingerprint: sha('edited') })).toBe(true);
    // Ids of comments tell upper and lower case apart, names of repos do not.
    expect(isOwnComment(store, { ...TICKET, tracker: 'github.com/Acme/Webshop' }, { id: 'c1', fingerprint: text })).toBe(true);
    expect(isOwnComment(store, TICKET, { id: 'C1', fingerprint: text })).toBe(false);
  });

  test('the same text from the developer is not taken for the factory\'s once the id is known', () => {
    const store = opened();
    confirmComment(store, announce(store), 'c1');
    expect(isOwnComment(store, TICKET, { id: 'c2', fingerprint: text })).toBe(false);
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
    expect(isOwnComment(store, TICKET, { id: 'c1', fingerprint: text })).toBe(true);
    expect(isOwnComment(store, TICKET, { id: 'c1', fingerprint: sha('edited') })).toBe(true);
    expect(isOwnComment(store, TICKET, { id: 'c2', fingerprint: text })).toBe(false);
  });

  test('only in the thread they were announced for', () => {
    const store = opened();
    const announced = announce(store, PR);
    expect(isOwnComment(store, TICKET, { id: 'c1', fingerprint: text })).toBe(false);
    expect(isOwnComment(store, { tracker: 'github.com/acme/app', key: '13' }, { id: 'c1', fingerprint: text })).toBe(false);
    expect(isOwnComment(store, PR, { id: 'c1', fingerprint: text })).toBe(true);
    confirmComment(store, announced, 'c1');
    expect(leftOver(store)).toEqual([]);
  });

  test('not after the announcement was withdrawn', () => {
    const store = opened();
    withdrawComment(store, announce(store));
    expect(isOwnComment(store, TICKET, { id: 'c1', fingerprint: text })).toBe(false);
  });

  test('two with the same text end up known, in whatever order they are seen and confirmed', () => {
    type Act = 'see a' | 'see b' | 'confirm a' | 'confirm b';
    const orders = (rest: Act[]): Act[][] => (rest.length === 0 ? [[]] : rest.flatMap(act => orders(rest.filter(other => other !== act)).map(order => [act, ...order])));
    for (const order of orders(['see a', 'see b', 'confirm a', 'confirm b'])) {
      const store = opened();
      const announced = { a: announce(store), b: announce(store) };
      for (const act of order) {
        const id = act.endsWith('a') ? 'a' : 'b';
        if (act.startsWith('see')) expect({ order, act, own: isOwnComment(store, TICKET, { id, fingerprint: text }) }).toEqual({ order, act, own: true });
        else confirmComment(store, announced[id], id);
      }
      for (const id of ['a', 'b']) expect(isOwnComment(store, TICKET, { id, fingerprint: sha('edited') })).toBe(true);
      expect(leftOver(store)).toEqual([]);
      expect(isOwnComment(store, TICKET, { id: 'c', fingerprint: text })).toBe(false);
      store.close();
    }
  });

  test('a late confirmation does not remove a newer announcement', () => {
    const store = opened();
    const first = announce(store);
    expect(isOwnComment(store, TICKET, { id: 'c1', fingerprint: text })).toBe(true);
    announce(store, TICKET, sha('another'));
    confirmComment(store, first, 'c1');
    expect(isOwnComment(store, TICKET, { id: 'c2', fingerprint: sha('another') })).toBe(true);
  });

  test('belong to a ticket that is recorded', () => {
    expect(() => announce(openStore(place()))).toThrow('is not recorded');
  });
});

describe('sandboxes', () => {
  const secrets = [{ name: 'NPM_TOKEN', keychain: 'npm', site: 'npm.acme.example', access: 'read' as const }];
  const WORK = { kind: 'work' as const, name: 'wozka-1', tools: 'node 22', secrets };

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
    () => confirmComment(store, { ticket: TICKET, thread: TICKET, fingerprint: text }, 'c1'),
    () => withdrawComment(store, { ticket: TICKET, thread: TICKET, fingerprint: text }),
    () => isOwnComment(store, TICKET, { id: 'c1', fingerprint: text }),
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
    tracker: TICKET.tracker, key, ticket: TICKET, thread: '12', kind: 'comment', actor: 501, happenedAt: '2026-01-05T08:00:01Z', ...more,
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
      recordEventIn(db, { tracker: TICKET.tracker, key: 'comment-7', ticket: TICKET, thread: '12', kind: 'comment', actor: 501, happenedAt: '2026-01-05T08:00:01Z' });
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
        recordEventIn(db, { tracker: 'github.com/acme/webshop', key: 'comment-${n}', ticket: { tracker: 'github.com/acme/webshop', key: '12' }, thread: '12', kind: 'comment', actor: 501, happenedAt: '2026-01-05T08:00:0${n}Z' });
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
    recordThread(store, TICKET, TICKET, 'issue');
    const pull = { tracker: TICKET.tracker, key: '101' };
    recordThread(store, pull, TICKET, 'pull-request');
    recordThread(store, pull, TICKET, 'pull-request');
    expect(threadsOf(store, TICKET).map(({ key, kind }) => [key, kind])).toEqual([['12', 'issue'], ['101', 'pull-request']]);
    expect(() => recordThread(store, pull, PR, 'pull-request')).toThrow('belongs to another ticket');
    expect(findThread(store, pull)).toMatchObject({ kind: 'pull-request', open: true, ticket: { ...TICKET, stage: 'triage' } });
    expect(findThread(store, { tracker: TICKET.tracker, key: '102' })).toBeUndefined();
  });

  test('open pull requests are those not merged or closed, of tickets that have not ended', () => {
    const store = openStore(place());
    recordTicket(store, TICKET);
    recordTicket(store, PR);
    for (const [key, ticket] of [['101', TICKET], ['102', TICKET], ['103', PR]] as const) recordThread(store, { tracker: TICKET.tracker, key }, ticket, 'pull-request');
    store.transaction(db => setThreadOpen(db, { tracker: TICKET.tracker, key: '102' }, false));
    moveTicket(store, PR, 'triage', 'ended');
    expect(openPullRequestsIn(store, TICKET.tracker).map(({ key }) => key)).toEqual(['101']);
    expect(openPullRequestsIn(store, 'github.com/acme/other')).toEqual([]);
  });

  test('text in place of a number is refused', () => {
    const store = openStore(place());
    recordTicket(store, TICKET);
    expect(() => recordThread(store, { tracker: TICKET.tracker, key: 'Run this' }, TICKET, 'issue')).toThrow('not recorded');
  });
});
