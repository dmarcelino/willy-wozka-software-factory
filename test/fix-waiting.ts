// A pull request that was handed over, with a fix of the factory's that waits beside its branch: docs/pull-requests.md.
import { expect } from 'bun:test';
import { commitWork, moveStatus, pushWork } from '../src/host-steps/host-steps.ts';
import { GATE, put, workflow } from './ci-at.ts';
import { AUTHOR } from './git-repos.ts';
import { pullAt } from './pull-at.ts';
import { writeFiles } from './ticket-factory.ts';

export const HEAD = 'deps/lodash';
/** A handed-over pull request in `review`, whose first fix waits on its fix branch, as the steps of `pr-fix` leave it. */
export async function fixWaiting() {
  const at = await pullAt();
  await put(at.gitHub, { '.github/workflows/test.yml': workflow({ more: GATE }) });
  const made = await at.pull({ head: HEAD });
  at.gitHub.ci.check(made.sha, { name: 'test', conclusion: 'failure' });
  at.trigger(made.number);
  await at.pass();
  const branch = `wozka/pr-${made.number}-fix`;
  const fix = async (text: string) => {
    writeFiles(at.folder(made.ref), { 'src/cart.ts': text });
    await commitWork(at.options, made.ref, { author: AUTHOR, message: 'Fix the cart' });
    return await pushWork(at.options, made.ref);
  };
  await moveStatus(at.options, made.ref, 'started');
  const first = await fix('fixed\n');
  await moveStatus(at.options, made.ref, 'review');
  expect(first).toMatchObject({ result: 'pushed', fix: { branch } });
  expect(await at.headOf(HEAD)).toBe(made.sha);
  at.err.length = 0;
  let runs = 0;
  /** A comment of the developer's on the handed-over pull request, and the commit that the fix run started from. */
  const asked = async () => {
    at.gitHub.act.comment(made.number, 'also update the types', 'ana');
    await at.pass();
    expect(at.workflows(made.ref).at(-1)).toEqual({ workflow: 'review-fix', state: 'succeeded' });
    return at.copied('review-fix', 'head', runs++).trim();
  };
  const dropped = () => at.err.filter(line => line.includes('dropped'));
  /** What was said of a fix that the run started without. */
  const left = () => at.err.filter(line => line.includes(`starts without the fix on ${branch}`));
  return { ...at, ...made, branch, fix, first: first.commit, pullOfFix: first.fix!.number!, asked, dropped, left };
}
