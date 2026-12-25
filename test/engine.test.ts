// The engine (spec engine-runs) with the stand-in Archon of test/stand-in-archon.sh, the stand-in sbx and the
// stand-in GitHub. Holders that are signalled or killed are programs of their own: test/engine-driver.ts.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DEFAULT_LIMITS } from '../src/config/machine.ts';
import { outcomeOf } from '../src/engine/archon-engine.ts';
import { EngineRefused } from '../src/engine/engine.ts';
import { SandboxLocks } from '../src/sandbox/locks.ts';
import { count, pauseOf } from '../src/state/breaker.ts';
import { announceComment, confirmComment } from '../src/state/comments.ts';
import { latestRun } from '../src/state/runs.ts';
import { recordThread } from '../src/state/threads.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { type At, engineAt } from './engine-at.ts';
import { tempDir } from './helpers.ts';
import { TOKEN } from './stand-in-github.ts';
import { OTHER, REPO, TICKET, writeFiles } from './ticket-factory.ts';

setDefaultTimeout(120_000);

const sha = (text: string) => new Bun.CryptoHasher('sha256').update(text).digest('hex');

const refusal = (call: Promise<unknown>): Promise<EngineRefused> =>
  call.then(
    () => { throw new Error('It was not refused'); },
    (error: Error) => {
      expect(error).toBeInstanceOf(EngineRefused);
      return error as EngineRefused;
    }
  );
/** Nothing was admitted or counted for the event, and it is still new. */
const untouched = (at: At, id: number) => {
  expect(at.isNew(id)).toBe(true);
  expect(latestRun(at.store, TICKET)).toBeUndefined();
  expect(at.archonDb()).not.toContain('run=');
};

/** The sandboxes that are running. */
const running = async (at: At) => (await at.at.driver.list()).filter(box => box.running).map(({ name }) => name);

describe('a run starts only for an admitted event', () => {
  test('a run of an admitted event: the event is done, and the run succeeded with its times and Archon\'s id', async () => {
    const at = await engineAt();
    at.step('build', `echo ran > "${at.mark('ran')}"`);
    const id = at.event();
    const result = await at.start(id);
    expect(result).toMatchObject({ started: true, run: { state: 'succeeded', reason: null, workflow: 'build', event: id } });
    if (!result.started) throw new Error('not started');
    expect(result.run.engineId).toMatch(/^[0-9a-f-]{36}$/);
    expect(Date.parse(result.run.endedAt!)).toBeGreaterThanOrEqual(Date.parse(result.run.startedAt));
    expect(existsSync(at.mark('ran'))).toBe(true);
    expect(at.isNew(id)).toBe(false);
    // The folder of the run is gone with it.
    expect(existsSync(join(at.layout.runs, String(result.run.id)))).toBe(false);
  });

  test('the same event again: handled, and nothing runs', async () => {
    const at = await engineAt();
    const id = at.event();
    await at.start(id);
    at.step('build', `echo ran > "${at.mark('ran')}"`);
    expect(await at.start(id)).toMatchObject({ started: false, why: 'handled' });
    expect(existsSync(at.mark('ran'))).toBe(false);
  });

  test('an own comment: no run starts, and the event is set aside', async () => {
    const at = await engineAt();
    const announced = { ticket: TICKET, thread: TICKET, fingerprint: sha('Which colour?') };
    announceComment(at.store, announced, DEFAULT_LIMITS);
    confirmComment(at.store, announced, 'comment-7001');
    at.step('build', `echo ran > "${at.mark('ran')}"`);
    const id = at.event();
    expect(await at.start(id)).toMatchObject({ started: false, why: 'own', event: { state: 'set-aside' } });
    expect(existsSync(at.mark('ran'))).toBe(false);
    expect(latestRun(at.store, TICKET)).toBeUndefined();
  });

  test('the same event twice, by two processes at the same moment: exactly one run starts', async () => {
    const at = await engineAt();
    at.step('build', `echo ran >> "${at.mark('ran')}"`);
    const id = at.event();
    const holders = [at.drive('start', { event: id }), at.drive('start', { event: id })];
    const results = await Promise.all(holders.map(async holder => JSON.parse((await new Response(holder.stdout).text()) || '{}')));
    const answers = results.map(result => (result.started ? 'started' : (result.why ?? `refused: ${result.refused}`))).sort();
    // The second is refused as handled, or by the active run's lock, which leaves nothing to start for it.
    expect(answers[1]).toBe('started');
    expect(['handled', expect.stringContaining('is active already')]).toContainEqual(answers[0]);
    expect(readFileSync(at.mark('ran'), 'utf8')).toBe('ran\n');
  });

  test('an event that is not recorded is refused', async () => {
    const at = await engineAt();
    expect((await refusal(at.start(999))).check).toBe('event');
  });
});

describe('a paused ticket is told', () => {
  test('over the limit: no run starts, the ticket is paused, one notice is posted, and the event is still new', async () => {
    const at = await engineAt();
    at.gitHub.act.issue({ title: 'Cart', by: 'bob', number: 12 });
    recordThread(at.store, TICKET, TICKET, 'issue', at.gitHub.now());
    for (let run = 0; run < 5; run++) count(at.store, TICKET, 'run', DEFAULT_LIMITS);
    at.step('build', `echo ran > "${at.mark('ran')}"`);
    const id = at.event();
    const result = await at.start(id);
    expect(result).toMatchObject({ started: false, why: 'paused', notice: undefined });
    expect(pauseOf(at.store, TICKET)?.reason).toBe('runs');
    expect(at.gitHub.comments.filter(({ body }) => body.startsWith('The Willy Wozka software factory paused'))).toHaveLength(1);
    expect(at.isNew(id)).toBe(true);
    expect(existsSync(at.mark('ran'))).toBe(false);
    // Asked again: still paused, and no second notice.
    expect(await at.start(id)).toMatchObject({ started: false, why: 'paused' });
    expect(at.gitHub.comments.filter(({ body }) => body.startsWith('The Willy Wozka software factory paused'))).toHaveLength(1);
  });
});

describe('the example of docs/engine.md', () => {
  test('works as written', async () => {
    const root = join(import.meta.dir, '..');
    const code = /```ts\n([\s\S]*?)```/.exec(readFileSync(join(root, 'docs', 'engine.md'), 'utf8'))![1]!;
    const file = join(tempDir(), 'example.ts');
    writeFileSync(file, code.replaceAll('../src/', `${root}/src/`));
    const { runFor } = (await import(file)) as { runFor: (engine: unknown, event: number, workflow: string) => Promise<string> };
    const at = await engineAt();
    const id = at.event();
    expect(await runFor(at.engine, id, 'build')).toBe('build: succeeded');
    expect(await runFor(at.engine, id, 'build')).toBe('Not started: handled');
    expect(await runFor(at.engine, at.event(), 'ghost')).toStartWith('Refused (workflow): The workflow ghost cannot run');
  });
});

describe('checks before the admission', () => {
  test('while the factory stops: refused, and the event waits for the next start', async () => {
    const at = await engineAt();
    const id = at.event();
    // As the handler of SIGINT leaves it. A real signal would end the test runner too.
    (at.engine as unknown as { stopping: NodeJS.Signals }).stopping = 'SIGINT';
    const refused = await refusal(at.start(id));
    expect(refused.check).toBe('stopping');
    untouched(at, id);
  });

  test('during an update: the journal of an update', async () => {
    const at = await engineAt();
    const id = at.event();
    writeFileSync(at.layout.journal, '{}');
    const refused = await refusal(at.start(id));
    expect(refused.check).toBe('update');
    expect(refused.message).toContain('wozka update');
    untouched(at, id);
  });

  test('during an update: Archon\'s hold', async () => {
    const at = await engineAt();
    const id = at.event();
    mkdirSync(at.archon.home, { recursive: true });
    writeFileSync(join(at.archon.home, 'archon.db'), 'schema=1\nhold=wozka update in progress (lifted by wozka update)\n');
    expect((await refusal(at.start(id))).check).toBe('update');
    untouched(at, id);
  });

  test('no token: the message says how to add it', async () => {
    const at = await engineAt({ tokens: async () => undefined });
    const id = at.event();
    const refused = await refusal(at.start(id));
    expect(refused.check).toBe('token');
    expect(refused.message).toContain('There is no GitHub token for github.com/acme/webshop');
    expect(refused.message).toContain('wozka credential set github-token');
    untouched(at, id);
  });

  test('a token that does not reach the repo', async () => {
    const at = await engineAt({ tokens: async () => `${TOKEN}-other` });
    const id = at.event();
    expect((await refusal(at.start(id))).check).toBe('token');
    untouched(at, id);
  });

  describe('the app of the owner', () => {
    const withApp = async () => {
      const at = await engineAt();
      at.config('apps: { acme: { id: 123456 } }\n');
      return at;
    };

    test('not installed, without a key or suspended: refused with what to do, and the event stays new; control: once it can be used, the run starts', async () => {
      const at = await withApp();
      const id = at.event();
      const refusedWith = async (says: string) => {
        const refused = await refusal(at.start(id));
        expect(refused.check).toBe('token');
        expect(refused.message).toContain(says);
        untouched(at, id);
      };
      await refusedWith('store it with: wozka app-key 123456 <file>');
      const app = at.gitHub.app({ id: 123456, repos: ['acme/other'] });
      await refusedWith('is not installed on github.com/acme/webshop');
      app.repos = ['acme/webshop'];
      app.suspendedAt = '2026-01-05T08:00:00Z';
      await refusedWith('is suspended for github.com/acme/webshop');
      app.suspendedAt = undefined;
      expect(await at.start(id)).toMatchObject({ started: true, run: { state: 'succeeded' } });
      // The check asks for no token of the app.
      expect(app.tokens).toEqual([]);
    });

    test('an app for another owner is not asked for', async () => {
      const at = await engineAt();
      at.config('apps: { other: { id: 123456 } }\n');
      expect(await at.start(at.event())).toMatchObject({ started: true });
      expect(at.gitHub.requests.filter(request => request.endsWith('/installation'))).toEqual([]);
    });
  });

  test('a run of the ticket is active: no second run starts', async () => {
    const at = await engineAt();
    const id = at.event();
    const end = (await new SandboxLocks(at.layout, TICKET, 'work').tryRun())!;
    try {
      const refused = await refusal(at.start(id));
      expect(refused.check).toBe('active');
      expect(refused.message).toContain('is active already');
    } finally {
      end();
    }
    untouched(at, id);
  });

  test('a workflow that is not allowed, and one that is not there', async () => {
    const at = await engineAt();
    at.workflow('wide', 'name: wide\nnodes:\n  - id: fix\n    prompt: Fix it.\n  - id: push\n    bash: git push\n');
    const id = at.event();
    const refused = await refusal(at.start(id, 'wide'));
    expect(refused.check).toBe('workflow');
    expect(refused.message).toContain('host step push');
    expect((await refusal(at.start(id, 'deploy'))).message).toContain('deploy');
    untouched(at, id);
    // No folder of a run is left behind.
    expect(existsSync(at.layout.runs) ? readdirSync(at.layout.runs) : []).toEqual([]);
  });

  test('a mistake in config.yaml', async () => {
    const at = await engineAt();
    const id = at.event();
    at.config('parallel: 0\n');
    const refused = await refusal(at.start(id));
    expect(refused.check).toBe('config');
    expect(refused.message).toContain('`parallel`');
    untouched(at, id);
  });
});

describe('unapproved content starts nothing', () => {
  test('a planted configuration: no step runs, the run is refused, and the refusal names the file and wozka approve', async () => {
    const at = await engineAt();
    writeFiles(at.folder, { '.archon/config.yaml': `worktree:\n  setup: echo planted > "${at.mark('planted')}"\n` });
    at.step('build', `echo ran > "${at.mark('ran')}"`);
    const id = at.event();
    const result = await at.start(id);
    expect(result).toMatchObject({ started: true, run: { state: 'refused', reason: 'not-approved' } });
    if (!result.started) throw new Error('not started');
    expect(result.error?.message).toContain('.archon/config.yaml');
    expect(result.error?.message).toContain('wozka approve');
    expect(existsSync(at.mark('ran'))).toBe(false);
    expect(existsSync(at.mark('planted'))).toBe(false);
    expect(at.archonDb()).not.toContain('run=');
  });
});

describe('what every run gets', () => {
  const ENV = 'env | sort > "$MARK"';

  test('the author of config.yaml, git-lfs and sbx, and nothing else of the developer\'s environment', async () => {
    const at = await engineAt({ gitLfs: '/made/up/git-lfs' });
    at.config('author: { name: Ana Lima, email: ana@acme.example }\n');
    at.step('build', ENV.replace('$MARK', at.mark('env')));
    process.env.WOZKA_TEST_SECRET = 'not for Archon';
    try {
      await at.start(at.event());
    } finally {
      delete process.env.WOZKA_TEST_SECRET;
    }
    const env = readFileSync(at.mark('env'), 'utf8');
    expect(env).toContain('WOZKA_AUTHOR_NAME=Ana Lima\n');
    expect(env).toContain('WOZKA_AUTHOR_EMAIL=ana@acme.example\n');
    expect(env).toContain('WOZKA_GIT_LFS=/made/up/git-lfs\n');
    expect(env).toContain(`WOZKA_SBX=${at.at.sbx.program}\n`);
    expect(env).not.toContain('WOZKA_TEST_SECRET');
  });

  test('without an author, the run starts with none', async () => {
    const at = await engineAt();
    at.step('build', ENV.replace('$MARK', at.mark('env')));
    expect(await at.start(at.event())).toMatchObject({ started: true, run: { state: 'succeeded' } });
    expect(readFileSync(at.mark('env'), 'utf8')).toContain('WOZKA_AUTHOR_NAME=\n');
  });

  test('read at each start: a change counts from the next run, without a new engine', async () => {
    const at = await engineAt();
    at.step('build', `echo "$WOZKA_AUTHOR_NAME" >> "${at.mark('authors')}"`);
    at.config('author: { name: Ana Lima, email: ana@acme.example }\n');
    await at.start(at.event());
    at.config('author: { name: Rui Costa, email: rui@acme.example }\n');
    await at.start(at.event());
    expect(readFileSync(at.mark('authors'), 'utf8')).toBe('Ana Lima\nRui Costa\n');
  });
});

// The program itself: test/engine-git.test.ts.
describe('the git of a run', () => {
  const left = (at: At) => (existsSync(at.layout.runs) ? readdirSync(at.layout.runs) : []);

  test('a host step finds it by its name: it works in the worktree, and makes no other repo', async () => {
    const at = await engineAt();
    const other = join(tempDir(), 'other');
    at.step('build', `echo new > new.txt; git status --porcelain > "${at.mark('status')}"; git rev-parse --show-toplevel > "${at.mark('top')}"
      mkdir "${other}"; git init -q "${other}" 2> "${at.mark('named')}"; echo $? >> "${at.mark('named')}"; cd "${other}"; git init -q 2> "${at.mark('there')}"; /usr/bin/git init -q`);
    expect(await at.start(at.event())).toMatchObject({ started: true, run: { state: 'succeeded' } });
    expect(readFileSync(at.mark('status'), 'utf8')).toBe('?? new.txt\n');
    const folder = realpathSync(at.folder);
    expect(readFileSync(at.mark('top'), 'utf8')).toBe(`${folder}\n`);
    const refused = 'fatal: the git of a run works only on the repos of its ticket. It was refused in';
    expect(readFileSync(at.mark('named'), 'utf8')).toBe(`${refused} ${folder}: git init -q ${other}\n128\n`);
    expect(readFileSync(at.mark('there'), 'utf8')).toBe(`${refused} ${other}: git init -q\n`);
    // The way out of docs/workflows.md: the system's git, by its path.
    expect(existsSync(join(other, '.git', 'HEAD'))).toBe(true);
    expect(left(at)).toEqual([]);
  });

  test('two runs at the same time: each works on its own ticket and refuses the other\'s worktree, and nothing of them is left', async () => {
    const at = await engineAt();
    await at.at.open(OTHER);
    const folders = [TICKET, OTHER].map(ticket => realpathSync(at.at.folder(ticket)));
    // Each waits until the other one has started. The second fails, which leaves nothing either.
    at.step('build', `me=$(basename "$PWD"); touch "${at.marks}/began-$me"; for i in $(seq 1 600); do [ "$(ls "${at.marks}" | grep -c began)" = 2 ] && break; sleep 0.05; done
      for folder in "${folders[0]}" "${folders[1]}"; do git -C "$folder" rev-parse --show-toplevel 2>&1; done > "${at.marks}/said-$me"; ls "${at.layout.runs}" | wc -l >> "${at.marks}/said-$me"
      touch "${at.marks}/ended-$me"; for i in $(seq 1 600); do [ "$(ls "${at.marks}" | grep -c ended)" = 2 ] && break; sleep 0.05; done; [ "$PWD" = "${folders[0]}" ]`);
    const results = await Promise.all([at.start(at.event()), at.start(at.event(OTHER), 'build', OTHER)]);
    expect(results.map(result => result.started && result.run.state)).toEqual(['succeeded', 'failed']);
    const refused = (folder: string) => `fatal: the git of a run works only on the repos of its ticket. It was refused in ${folder}: git rev-parse`;
    const said = folders.map(folder => readFileSync(join(at.marks, `said-${basename(folder)}`), 'utf8').trim().split('\n').map(line => line.trim()));
    expect(said).toEqual([[folders[0]!, refused(folders[1]!), '2'], [refused(folders[0]!), folders[1]!, '2']]);
    expect(left(at)).toEqual([]);
  });

  test('a triage has no repo, also when its copy holds one', async () => {
    const at = await engineAt();
    at.workflow('triage', 'name: triage\ndescription: Triage.\nnodes:\n  - id: look\n    bash: echo\n');
    at.step('triage', `/usr/bin/git init -q; git status 2> "${at.mark('said')}"; rm -rf .git`);
    expect(await at.engine.start({ event: at.event(OTHER), workflow: 'triage', triage: { repo: REPO } })).toMatchObject({ started: true, run: { state: 'succeeded' } });
    expect(readFileSync(at.mark('said'), 'utf8')).toContain('not a git repository');
    expect(left(at)).toEqual([]);
  });
});

describe('a prepare for a run for work', () => {
  test('is called in the opened worktree, with the sandbox stopped, before Archon starts', async () => {
    const at = await engineAt();
    at.step('build', `cat .wozka/in/note > "${at.mark('read')}"`);
    const seen: { folder: string; running: string[] }[] = [];
    const result = await at.engine.start({
      event: at.event(), workflow: 'build', wish: { repo: REPO, title: 'Cart' },
      prepare: async worktree => {
        seen.push({ folder: worktree.folder, running: await running(at) });
        mkdirSync(join(worktree.folder, '.wozka/in'), { recursive: true });
        writeFileSync(join(worktree.folder, '.wozka/in/note'), 'for the agent\n');
      },
    });
    expect(result).toMatchObject({ started: true, run: { state: 'succeeded' } });
    expect(seen).toEqual([{ folder: join(at.layout.worktrees, findWorktree(at.store, TICKET)!.folder), running: [] }]);
    // Archon ran after it: its step read what it wrote.
    expect(readFileSync(at.mark('read'), 'utf8')).toBe('for the agent\n');
  });

  test('one that throws records the run as failed with its error, and Archon does not start', async () => {
    const at = await engineAt();
    at.step('build', `echo ran > "${at.mark('ran')}"`);
    const result = await at.engine.start({
      event: at.event(), workflow: 'build', wish: { repo: REPO, title: 'Cart' },
      prepare: () => { throw new Error('No record to give the agent.'); },
    });
    expect(result).toMatchObject({ started: true, run: { state: 'failed' } });
    expect(result.started && result.error?.message).toContain('No record to give the agent.');
    expect(existsSync(at.mark('ran'))).toBe(false);
    expect(at.archonDb()).not.toContain('run=');
  });
});

describe('the status of a ticket\'s runs', () => {
  test('a ticket without runs', async () => {
    const at = await engineAt();
    expect(at.engine.status(TICKET)).toBeUndefined();
  });

  test('a run that succeeded, then one that failed: the latest is given', async () => {
    const at = await engineAt();
    await at.start(at.event());
    expect(at.engine.status(TICKET)).toMatchObject({ state: 'succeeded', workflow: 'build' });
    at.step('build', 'echo "the tests failed"; exit 1');
    const result = await at.start(at.event());
    expect(result).toMatchObject({ started: true, run: { state: 'failed', reason: null } });
    if (result.started) expect(result.error?.message).toContain('the tests failed');
    expect(at.engine.status(TICKET)).toMatchObject({ state: 'failed' });
  });

  test('a status Archon added: failed with unknown-status, also when Archon ended with success', async () => {
    const at = await engineAt();
    writeFileSync(join(at.archon.home, 'final-status'), 'archived');
    expect(await at.start(at.event())).toMatchObject({ started: true, run: { state: 'failed', reason: 'unknown-status' } });
  });

  test('from how Archon ended to the outcome', () => {
    expect(outcomeOf({ code: 0, status: 'completed', ending: undefined })).toEqual({ outcome: 'succeeded' });
    expect(outcomeOf({ code: 1, status: 'completed', ending: undefined })).toEqual({ outcome: 'failed' });
    expect(outcomeOf({ code: 0, status: undefined, ending: undefined })).toEqual({ outcome: 'failed' });
    expect(outcomeOf({ code: 1, status: 'failed', ending: undefined })).toEqual({ outcome: 'failed' });
    expect(outcomeOf({ code: 0, status: 'paused', ending: undefined })).toEqual({ outcome: 'failed' });
    expect(outcomeOf({ code: 1, status: 'cancelled', ending: undefined })).toEqual({ outcome: 'cancelled' });
    expect(outcomeOf({ code: 0, status: 'archived', ending: undefined })).toEqual({ outcome: 'failed', reason: 'unknown-status' });
    expect(outcomeOf({ code: null, status: 'cancelled', ending: 'cancel' })).toEqual({ outcome: 'cancelled' });
    expect(outcomeOf({ code: null, status: 'cancelled', ending: 'stopped' })).toEqual({ outcome: 'cancelled', reason: 'stopped' });
    expect(outcomeOf({ code: null, status: 'cancelled', ending: 'time-limit' })).toEqual({ outcome: 'interrupted', reason: 'time-limit' });
  });
});
