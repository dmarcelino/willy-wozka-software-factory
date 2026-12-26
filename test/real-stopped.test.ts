// The run with every part real (real/run.ts) against the stand-ins, when something beside the ticket goes wrong: it is
// stopped, `wozka watch` is killed, something cannot be removed, or GitHub fails for a moment.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readyFor, tryTicket } from '../real/run.ts';
import { runSbx } from '../src/sbx.ts';
import { tempDir } from './helpers.ts';
import { failing, isClean, machine, REPO, tried } from './real-at.ts';

setDefaultTimeout(120_000);

describe('a run that does not end well', () => {
  test('a ticket that does not come to a pull request in time', async () => {
    const run = await tried({ steps: { trivial: 'sleep 100' }, more: { limitMs: 8_000 } });
    // How far the ticket came in that time depends on the machine.
    expect(run.error?.message).toStartWith('A pull request that is ready for review did not come within 0 minutes.\n');
    await isClean(run);
  });

  test('it is stopped: it cleans up and says so', async () => {
    const stopping = new AbortController();
    const started = join(tempDir(), 'started');
    const waiting = setInterval(() => existsSync(started) && stopping.abort(), 50);
    const run = await tried({ steps: { trivial: `touch '${started}'; sleep 100` }, more: { signal: stopping.signal } }).finally(() => clearInterval(waiting));
    expect(run.error?.message).toMatch(/^It was stopped\.\nThe ticket is in \w+\. Its last run is run \d+, trivial, which is running\./);
    await isClean(run);
  });

  test('`wozka watch` is killed during a run: the Archon that it leaves is ended too', async () => {
    // The step looks for the watcher among the programs that started it.
    const kill = 'p=$$; while ! ps -o command= -p $p | grep -q "real-main.ts watch"; do p=$(ps -o ppid= -p $p | tr -d " "); [ "$p" -gt 1 ] || exit 1; done; kill -9 $p; sleep 100';
    const run = await tried({ steps: { trivial: kill } });
    expect(run.error?.message).toStartWith('wozka watch ended by itself. It said last:');
    expect(run.error?.message).not.toContain('Not cleaned up');
    await isClean(run);
  });

  test('what cannot be cleaned up is named', async () => {
    const run = await tried({ steps: { trivial: 'exit 3' }, hinder: at => {
      const before = at.gitHub.intercept!;
      at.gitHub.intercept = async (request, text) => (request.method === 'DELETE' && request.url.includes('/labels/') ? Response.json({ message: 'Not now' }, { status: 403 }) : before(request, text));
    } });
    expect(run.error?.message).toMatch(/^Run \d+, trivial, failed/);
    expect(run.error?.message).toMatch(/Not cleaned up in github\.com\/acme\/factory-tests and on this machine: the label wozka-real-[0-9a-f]{12} \(.*403/);
  });

  test('logs that cannot be read: said, and it cleans up', async () => {
    const run = await tried({ steps: { trivial: 'exit 3' }, hinder: (_, layout) => {
      mkdirSync(join(layout.archonHome, 'workspaces'), { recursive: true });
      writeFileSync(join(layout.archonHome, 'workspaces', 'file'), '');
    } });
    expect(run.error?.message).toMatch(/^Run \d+, trivial, failed/);
    expect(run.error?.message).toContain('\nNot all logs could be kept: ');
    await isClean(run);
  });

  test('an installation that fails: no issue, and the sandbox that it left is named', async () => {
    const at = await machine();
    await runSbx(at.sbx.program, ['create', 'shell', tempDir(), '--name', 'wozka-check-0a', '--no-input']);
    const install = async () => {
      await runSbx(at.sbx.program, ['create', 'shell', tempDir(), '--name', 'wozka-check-0b', '--no-input']);
      throw new Error('The release could not be installed');
    };
    const error = await tryTicket(await readyFor(at.env, at.elsewhere), { install, say: () => {}, askMs: 100 }).then(() => undefined, (error: Error) => error);
    expect(error?.message).toBe(`The release could not be installed\nNot cleaned up in ${REPO} and on this machine: the sandbox wozka-check-0b, when it is of this installation.`);
    expect(at.gitHub.issues).toEqual([]);
    expect((await at.sbx.sandboxes()).sort()).toEqual(['wozka-check-0a', 'wozka-check-0b']);
  });
});

describe('an error of GitHub that passes', () => {
  test('the first read of the repo, the files of the pull request and the close: the ticket passes', async () => {
    const run = await tried({ hinder: at => {
      failing(at, /^GET .*\/issues\/events/, 1);
      failing(at, /^GET .*\/pulls\/\d+\/files/, 2);
      failing(at, /^PATCH .*\/issues\/\d+$/, 1);
    } });
    expect(run.error).toBeUndefined();
    await isClean(run);
  });

  test('GitHub asks to wait at the first read: the ticket is made only after that', async () => {
    const run = await tried({ hinder: at => failing(at, /^GET .*\/issues\/events/, 1, () => Response.json({ message: 'Too many' }, { status: 429, headers: { 'retry-after': '2' } })) });
    expect(run.error).toBeUndefined();
    await isClean(run);
  });

  test('the answer to the new issue is lost: it is found by its title, and there is one', async () => {
    const run = await tried({ hinder: at => failing(at, /^POST .*\/issues$/, 1, text => at.gitHub.act.issue({ ...JSON.parse(text), by: 'ana' })) });
    expect(run.error).toBeUndefined();
    expect(run.at.gitHub.issues).toHaveLength(1);
    await isClean(run);
  });

  test('it is lost and not found: the error names the issue that there may be', async () => {
    const run = await tried({ hinder: at => failing(at, /^POST .*\/issues$/, 1) });
    expect(run.error?.message).toMatch(/^Making the issue .* failed: GitHub answered 502/);
    expect(run.error?.message).toMatch(/Not cleaned up in .*: perhaps an open issue "Add the file real-run\/[0-9a-f]{12}\.txt"\.$/);
  });

  test('the repo cannot be read at all: it fails before there is an issue', async () => {
    const run = await tried({ hinder: at => failing(at, /^GET .*\/issues\/events/, 100) });
    expect(run.error?.message).toStartWith(`The factory cannot read ${REPO}:`);
    expect(run.at.gitHub.issues).toEqual([]);
  });
});
