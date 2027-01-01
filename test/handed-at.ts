// A pull request of the repo's own branch that was handed to the factory, in a repo whose CI gives a secret to every branch but
// the factory's own: for test/fix-beside.test.ts and test/host-steps-pull-request.test.ts.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commitWork, pushWork } from '../src/host-steps/host-steps.ts';
import { findFix } from '../src/pull/fix.ts';
import { recordPullIn } from '../src/pull/records.ts';
import { Clone } from '../src/worktree/clone.ts';
import { GATE, put, workflow } from './ci-at.ts';
import { AUTHOR } from './git-repos.ts';
import type { ticketAtGitHub } from './ticket-at-github.ts';
import { REPO, TICKET } from './ticket-factory.ts';

export const HEAD = 'dependabot/npm_and_yarn/lodash-4.17.21';
/** The ticket is pull request 12. */
export const FIX = 'wozka/pr-12-fix';
export const WORKFLOW = '.github/workflows/test.yml';
/** The job `e2e` with a secret and the gate of docs/github.md: held back only for branches that begin with `wozka/`. */
export const GATED = workflow({ more: GATE });

/** `ticket` is that of `hostStepAt`. `files` are in the repo from the start, `accepted` lines of its project. */
export async function handedAt(ticket: (options: Parameters<typeof ticketAtGitHub>[0]) => ReturnType<typeof ticketAtGitHub>, { ci = GATED, files = {}, head = HEAD, accepted }: { ci?: string | undefined; files?: Record<string, string>; head?: string; accepted?: string } = {}) {
  const made = await ticket({ files: { 'README.md': 'example\n', 'src/cart.ts': 'one\n', ...(ci !== '' && { [WORKFLOW]: ci }), ...files }, branches: [head], wanted: { branch: head } });
  const { gitHub, at, options } = made;
  gitHub.act.pull({ head, by: 'dependabot[bot]', number: 12, title: 'Bump lodash' });
  at.store.transaction(db => recordPullIn(db, TICKET, { number: 12, headRepo: REPO, headBranch: head, fork: false, base: 'main' }));
  if (accepted !== undefined) writeFileSync(options.layout.config, `projects:\n  - repo: ${REPO}\n    ${accepted}\n`, { mode: 0o600 });
  const on = async (branch: string) => (await gitHub.git.run(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { accept: [0, 1] })).stdout.trim();
  const before = await on(head);
  const args = (step: string[]) => [process.execPath, '--no-env-file', join(import.meta.dir, 'host-step-main.ts'), 'host-step', ...step];
  return {
    ...made, before, on,
    /** A commit of an agent's, as the step `commit` makes it. Returns it. */
    fix: async (content = `${Bun.randomUUIDv7()}\n`): Promise<string> => {
      made.write({ 'src/cart.ts': content });
      return (await commitWork(options, TICKET, { author: AUTHOR, message: 'Fix the cart' }) as { commit: string }).commit;
    },
    push: () => pushWork(options, TICKET),
    record: () => findFix(at.store, TICKET),
    /** A commit that a person put on a branch of GitHub, on top of what is there. */
    person: (branch: string, files: Record<string, string> = { 'person.txt': `${Bun.randomUUIDv7()}\n` }) => put(gitHub, files, branch),
    /** The worktree goes back to a commit that GitHub has on the branch, as a run that starts from it begins. */
    startAt: async (commit: string) => {
      await Clone.use(options.layout, REPO, options, clone => clone.git.text(['fetch', '--quiet', gitHub.url, commit], { network: true }));
      await at.git().text(['reset', '--quiet', '--hard', commit]);
    },
    fixPulls: () => gitHub.pulls.filter(pull => pull.head === FIX),
    /** The factory's comments on the pull request that was handed over. */
    comments: () => gitHub.comments.filter(({ number }) => number === 12).map(({ body }) => body),
    /** The step `push` in a process of its own, for a test that kills it. */
    startPush: () => Bun.spawn(args(['push']), { cwd: made.folder, env: { PATH: process.env.PATH!, HOME: process.env.HOME!, WOZKA_HOME: options.layout.home, WOZKA_SBX: at.sbx.program, WOZKA_TEST_GITHUB_AT: made.place }, stdout: 'pipe', stderr: 'pipe' }),
  };
}
export type HandedAt = Awaited<ReturnType<typeof handedAt>>;
