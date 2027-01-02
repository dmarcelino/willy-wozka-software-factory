// A fix beside the branch of a pull request that was handed over, as design decision 10 of judge-each-push needs it from
// GitHub: docs/pull-requests.md, and docs/testing.md for how to run it.
import { randomBytes } from 'node:crypto';
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { GitHub } from '../src/github/api.ts';
import { layoutOf } from '../src/layout.ts';
import { Outgoing } from '../src/outgoing/text.ts';
import { Clone } from '../src/worktree/clone.ts';
import { cloned } from '../test/github-contract.ts';
import { tempDir } from '../test/helpers.ts';
import { describeReal, named, realGitHub, tokens } from './place.ts';

setDefaultTimeout(5 * 60_000);

const fix = () =>
  test('a fix branch and its pull request into another branch, a delete only at the expected commit, and a new pull request from the same name', async () => {
    // It stands for the branch that was handed over, with the prefix of these tests.
    const theirs = `wozka/contract-${randomBytes(4).toString('hex')}`;
    const ours = `${theirs}-fix`;
    const { commit, push, git } = await cloned(realGitHub());
    const gitHub = new GitHub({ repo: named, tokens });
    const at = async (branch: string) => (await git.text(['ls-remote', realGitHub().url, `refs/heads/${branch}`], { network: true })).split('\t')[0]!;
    /** What GitHub says of a pull request, once `done` holds: it can take some seconds. */
    const until = async (number: number, done: (pull: Record<string, unknown>) => boolean) => {
      for (const end = Date.now() + 60_000; ; await Bun.sleep(2_000)) {
        const pull = await gitHub.pullRequest(number);
        if (done(pull) || Date.now() > end) return pull;
      }
    };
    const open = () => gitHub.createPullRequest({ branch: ours, base: theirs, title: Outgoing.title('Contract: a fix beside a branch'), text: Outgoing.comment('For a test.', named), draft: false });
    try {
      const head = await commit('start', 'handed over');
      const first = await commit(head, 'the fix');
      expect((await push(head, theirs)).code).toBe(0);
      expect((await push(first, ours)).code).toBe(0);
      const one = await open();
      expect(await gitHub.openPullRequest(ours, theirs)).toMatchObject({ number: one.number });

      // The factory's own clone, with its own way to delete.
      const { url } = realGitHub();
      const deleteAt = (commit: string) => Clone.use(layoutOf(tempDir()), named, { remote: () => ({ url, lfsUrl: `${url}/info/lfs` }), tokens }, clone => clone.deleteBranchAt(ours, commit));
      // Somebody pushed to the fix branch meanwhile: GitHub keeps it.
      const moved = await commit(first, 'theirs');
      expect((await push(moved, ours)).code).toBe(0);
      expect(await deleteAt(first)).toBe('moved');
      expect(await at(ours)).toBe(moved);
      // At the expected commit it goes, and its pull request closes with it.
      expect(await deleteAt(moved)).toBe('deleted');
      expect(await at(ours)).toBe('');
      expect(await until(one.number, ({ state }) => state === 'closed')).toMatchObject({ state: 'closed', merged: false });

      // The author rebased, and a new fix takes the same name.
      const rebased = await commit('start', 'rebased');
      const again = await commit(rebased, 'the fix again');
      expect((await git.run(['push', '--porcelain', `--force-with-lease=refs/heads/${theirs}:${head}`, realGitHub().url, `${rebased}:refs/heads/${theirs}`], { network: true })).code).toBe(0);
      expect((await push(again, ours)).code).toBe(0);
      const two = await open();
      expect(two.number).not.toBe(one.number);
      expect(await gitHub.openPullRequest(ours, theirs)).toMatchObject({ number: two.number });

      // Its commits reach the other branch, as at a merge: GitHub calls the pull request merged.
      expect((await push(again, theirs)).code).toBe(0);
      expect(await until(two.number, ({ state }) => state === 'closed')).toMatchObject({ state: 'closed', merged: true });
    } finally {
      await realGitHub().clean([ours, theirs]);
    }
  });

if (process.env.WOZKA_TEST_GITHUB_FIX === '1') describeReal('a fix beside a branch on the real GitHub', fix);
else describe.skip('a fix beside a branch on the real GitHub (WOZKA_TEST_GITHUB_FIX is not 1)', fix);
