// The gate of docs/github.md, "Secrets in CI", with GitHub Actions: docs/testing.md. The workflow has to be on the default
// branch of the repo for tests, where a person has to put it, because the factory's token cannot.
import { randomBytes } from 'node:crypto';
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { GitHub } from '../src/github/api.ts';
import { Outgoing } from '../src/outgoing/text.ts';
import { cloned } from '../test/github-contract.ts';
import { asDeveloper, describeReal, named, realGitHub, tokens } from './place.ts';

setDefaultTimeout(15 * 60_000);

const WORKFLOW = 'Wozka gate';
/** How long GitHub may take to start and end a run. */
const WAIT_MS = 4 * 60_000;

/**
 * The conclusion of the job `e2e` in the newest run for a commit and an event, once `count` runs of that event have ended.
 * GitHub can list the jobs of a run some seconds after it says that the run ended, so a run without the job is asked again.
 */
async function conclusionOf(sha: string, event: 'push' | 'pull_request', count = 1): Promise<string | null> {
  let without: number | undefined;
  for (const until = Date.now() + WAIT_MS; Date.now() < until; await Bun.sleep(5_000)) {
    const { workflow_runs: all } = (await asDeveloper('GET', `/actions/runs?head_sha=${sha}&event=${event}&per_page=100`)) as { workflow_runs: { id: number; name: string; status: string }[] };
    const runs = all.filter(({ name }) => name === WORKFLOW).sort((a, b) => a.id - b.id);
    if (runs.length < count || runs.some(({ status }) => status !== 'completed')) continue;
    const { jobs } = (await asDeveloper('GET', `/actions/runs/${runs.at(-1)!.id}/jobs`)) as { jobs: { name: string; conclusion: string | null }[] };
    const job = jobs.find(({ name }) => name === 'e2e');
    if (job !== undefined) return job.conclusion;
    without = runs.at(-1)!.id;
  }
  if (without !== undefined) throw new Error(`The run ${without} of "${WORKFLOW}" has no job e2e: docs/testing.md`);
  throw new Error(`GitHub ended no ${count === 1 ? '' : `${count} `}run of "${WORKFLOW}" for ${event} in time. Is the workflow of docs/testing.md on the default branch?`);
}

const gate = () =>
  test('skipped for a push and for its pull request, run once the label is added, and skipped again after the next push', async () => {
    const branch = `wozka/contract-${randomBytes(4).toString('hex')}`;
    const { main, commit, push } = await cloned(realGitHub());
    const gitHub = new GitHub({ repo: named, tokens });
    try {
      const one = await commit('start', 'one');
      expect((await push(one, branch)).code).toBe(0);
      const { number } = await gitHub.createPullRequest({ branch, base: main, title: Outgoing.title('Contract: the gate of CI'), text: Outgoing.comment('For a test.', named), draft: true });
      expect(await conclusionOf(one, 'push')).toBe('skipped');
      expect(await conclusionOf(one, 'pull_request')).toBe('skipped');
      // A person agrees to this commit. The job fails when it does not get the made-up secret.
      await realGitHub().acts.label(number, 'ci-ok');
      expect(await conclusionOf(one, 'pull_request', 2)).toBe('success');
      const two = await commit(one, 'two');
      expect((await push(two, branch)).code).toBe(0);
      expect(await conclusionOf(two, 'push')).toBe('skipped');
      expect(await conclusionOf(two, 'pull_request')).toBe('skipped');
    } finally {
      await realGitHub().clean([branch]);
    }
  });

if (process.env.WOZKA_TEST_GITHUB_CI_GATE === '1') describeReal('the gate of CI on the real GitHub', gate);
else describe.skip('the gate of CI on the real GitHub (WOZKA_TEST_GITHUB_CI_GATE is not 1)', gate);
