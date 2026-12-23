// Fix runs that were cut off after their agent changed files, as at a limit of the Claude plan or after Ctrl-C. Their
// first step, `update`, refuses changes that have no commit, so `wozka watch` commits them before the run goes on.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ArchonEngine } from '../src/engine/archon-engine.ts';
import { readRunSettings } from '../src/config/machine.ts';
import { Git } from '../src/git.ts';
import { commitWork, openPullRequest, pushWork, updateWork } from '../src/host-steps/host-steps.ts';
import { findTicket, moveTicket, type Ref } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { dispatchAt } from './dispatch-at.ts';
import { AUTHOR } from './git-repos.ts';
import { pullAt } from './pull-at.ts';
import { writeFiles } from './ticket-factory.ts';
import { until } from './triage-at.ts';

setDefaultTimeout(120_000);

type Factory = Pick<Awaited<ReturnType<typeof dispatchAt>>, 'layout' | 'store' | 'options' | 'config' | 'step' | 'mark' | 'start' | 'dispatcher' | 'dispatcherOf' | 'engineOptions' | 'pass' | 'workflows'>;
const folderOf = (at: Factory, ref: Ref) => join(at.layout.worktrees, findWorktree(at.store, ref)!.folder);
const update = (at: Factory, ref: Ref) => updateWork(at.options, ref, { author: AUTHOR });

/** Starts the fix run, stops it once its agent has changed a file, and lets the next `wozka watch` continue it. */
async function cutOff(at: Factory, ref: Ref, workflow: string, { mistake = false } = {}) {
  const author = 'author: { name: Ana, email: ana@acme.example }\n';
  at.config(author);
  at.step(workflow, `if [ -f "${at.mark('fixing')}" ]; then git status --porcelain > "${at.mark('status')}"; cp .wozka/in/continued.json "${at.mark('continued')}"; else echo half > tax.txt; touch "${at.mark('fixing')}"; sleep 60; fi`);
  await at.start();
  await until(() => existsSync(at.mark('fixing')));
  await at.dispatcher.stop();
  // Control: what the run would have met.
  await expect(update(at, ref)).rejects.toThrow('tax.txt');
  // A mistake that comes into the file once the run is admitted does not fail it.
  const onStep = (step: string) => mistake && step === 'sandbox tested' && at.config('parallel: none\n');
  const engine = new ArchonEngine({ ...at.engineOptions, raiseAgain: false, onStep });
  await at.pass(at.dispatcherOf({ ...at.options, engine }, () => engine.stop(), () => engine.cleanUp()));
  if (mistake) expect(() => readRunSettings(at.layout.config)).toThrow('parallel');
  at.config(author);
  expect(at.workflows(ref).slice(-2)).toEqual([{ workflow, state: 'cancelled' }, { workflow, state: 'succeeded' }]);
  expect(JSON.parse(readFileSync(at.mark('continued'), 'utf8'))).toEqual({ workflow });
  expect(await update(at, ref)).toEqual({ result: 'current' });
  expect(readFileSync(join(folderOf(at, ref), 'tax.txt'), 'utf8')).toBe('half\n');
}

describe('a fix run that was cut off after its agent changed files goes on', () => {
  test('review-fix: the changes are in a commit that says so, in the change the agent reads, and update no longer refuses', async () => {
    const at = await dispatchAt();
    at.answerWith('bugfix');
    const { number, ref } = at.issue();
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    await at.pass();
    moveTicket(at.store, ref, 'spec', 'build');
    writeFiles(folderOf(at, ref), { 'src/cart.ts': 'fixed\n', '.wozka/out/commit.md': 'Fix the total' });
    await commitWork(at.options, ref, { author: AUTHOR, text: '.wozka/out/commit.md' });
    await pushWork(at.options, ref);
    writeFiles(folderOf(at, ref), { '.wozka/out/pull-request.md': 'Fix the total' });
    const pull = (await openPullRequest(at.options, ref, { text: '.wozka/out/pull-request.md' })).number;
    expect(findTicket(at.store, ref)?.stage).toBe('review');
    await at.gitHub.act.review(pull, 'bob', 'COMMENTED', { body: 'One' });
    await cutOff(at, ref, 'review-fix', { mistake: true });
    expect(readFileSync(join(folderOf(at, ref), '.wozka/in/change.diff'), 'utf8')).toContain('+half');
    await pushWork(at.options, ref);
    const { branch } = findWorktree(at.store, ref)!;
    expect((await new Git(at.gitHub.dir, { protocol: 'file' }).text(['log', '-1', '--format=%an: %s', branch])).trim()).toBe('Ana: Keep what a run changed before it was cut off');
  });

  test('pr-fix: the same on a pull request handed to the factory', async () => {
    const at = await pullAt();
    const { number, ref, sha } = await at.pull();
    at.gitHub.ci.check(sha, { name: 'test', conclusion: 'failure' });
    at.trigger(number);
    await cutOff(at, ref, 'pr-fix');
  });
});
