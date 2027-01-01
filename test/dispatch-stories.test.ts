// Stories through the dispatcher. A file beside test/dispatch-review-and-stories.test.ts, so that neither takes too long.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Dispatcher } from '../src/dispatch/dispatch.ts';
import { ArchonEngine } from '../src/engine/archon-engine.ts';
import { eventsOf, recordEvent } from '../src/state/events.ts';
import { findTicket, moveTicket, moveTicketIn } from '../src/state/tickets.ts';
import { closeSpecIn, findSpec } from '../src/spec/records.ts';
import { closeSpec, commitWork, moveStatus, openPullRequest, pushWork } from '../src/host-steps/host-steps.ts';
import { SPEC_FIX_FAILED_COMMENT } from '../src/spec/approval.ts';
import { builtInSteps } from './built-in-steps.ts';
import { inSpecApproval } from './spec-at.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { WORK_FAILED_COMMENT } from '../src/work/notices.ts';
import { AUTHOR } from './git-repos.ts';
import { writeFiles } from './ticket-factory.ts';
import { REPO } from './ticket-factory.ts';
import { until } from './triage-at.ts';
import { dispatchAt } from './dispatch-at.ts';

setDefaultTimeout(120_000);

describe('a story', () => {
  test('a build stopped after close-spec closed the spec record is continued, and its agent still reads which spec it built', async () => {
    const at = await inSpecApproval();
    // Waits once: the first run stops there, and the continued one goes on.
    at.step('story-build', `cp .wozka/in/spec.json "${at.mark('spec')}-$(ls "${at.mark('')}" | grep -c '^spec-')"; [ -f "${at.mark('go')}" ] || { touch "${at.mark('waiting')}"; while [ ! -f "${at.mark('go')}" ]; do sleep 0.1; done; }`);
    at.gitHub.act.label(at.pull, 'approved', 'ana');
    await at.start();
    await until(() => existsSync(at.mark('waiting')));
    // As the steps pull-request and close-spec leave it, before the process is stopped.
    at.store.transaction(db => {
      moveTicketIn(db, at.ref, 'spec-approval', 'review');
      closeSpecIn(db, at.ref);
    });
    await at.dispatcher.stop();
    expect(at.runs('story-build')).toEqual(['cancelled']);
    writeFileSync(at.mark('go'), '');
    const engine = new ArchonEngine({ ...at.engineOptions, raiseAgain: false });
    const next = new Dispatcher({ ciAllows: () => true, ...at.options, out: () => {}, err: () => {}, stopRuns: () => engine.stop(), cleanUp: () => engine.cleanUp(), engine });
    await at.poll();
    await next.pass();
    await next.settled();
    expect(at.runs('story-build')).toEqual(['cancelled', 'succeeded']);
    expect(JSON.parse(readFileSync(`${at.mark('spec')}-1`, 'utf8'))).toEqual({ pullRequest: at.pull, change: 'add-order-export', commit: at.pushed(), folder: 'openspec/changes/add-order-export' });
  });

  const issueNotices = (at: { gitHub: { comments: { number: number; body: string }[] } }, number: number) =>
    at.gitHub.comments.filter(comment => comment.number === number && comment.body.startsWith(WORK_FAILED_COMMENT));

  test('a spec that cannot be validated: the issue told once, no spec pull request, and a comment starts story again', async () => {
    const at = await dispatchAt();
    at.answerWith('story');
    const { number, ref } = at.issue('Export orders');
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    at.step('story', 'echo "Change add-order-export has issues" >&2; exit 1');
    await at.pass();
    expect(at.workflows(ref).map(({ workflow, state }) => `${workflow} ${state}`)).toEqual(['triage succeeded', 'story failed']);
    expect(issueNotices(at, number)).toHaveLength(1);
    expect(at.gitHub.pulls).toHaveLength(0);
    expect(findTicket(at.store, ref)?.stage).toBe('spec');
    at.step('story', 'true');
    at.gitHub.act.comment(number, 'Try again', 'ana');
    await at.pass();
    expect(at.workflows(ref).map(({ workflow, state }) => `${workflow} ${state}`)).toEqual(['triage succeeded', 'story failed', 'story succeeded']);
  });

  const PROPOSE = `mkdir -p openspec/changes/export-orders .wozka/out; echo '## Why' > openspec/changes/export-orders/proposal.md; echo 'Propose the export' > .wozka/out/commit.md; printf 'Export orders\\n\\nText.' > .wozka/out/spec-pull-request.md`;
  const SETUP = `mkdir -p openspec; echo 'schema: spec-driven' > openspec/config.yaml`;

  test('escape: the proposing agent writes code beside the spec: no push, no spec pull request, and the run fails; control: the change alone ends with the spec pull request', async () => {
    const at = await dispatchAt();
    at.answerWith('story');
    const { number, ref } = at.issue('Export orders');
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    at.step('story', builtInSteps(at, 'story', { 'openspec-setup': SETUP, 'story-propose': `${PROPOSE}; mkdir -p test; echo planted > src/cart.ts; echo planted > test/planted.test.ts` }).replace('set -e', `exec 2>"${at.mark('said')}"; set -e`));
    await at.pass();
    expect(at.workflows(ref).at(-1)).toEqual({ workflow: 'story', state: 'failed' });
    const said = readFileSync(at.mark('said'), 'utf8');
    for (const name of ['src/cart.ts', 'test/planted.test.ts']) expect(said).toContain(`\n  ${name}`);
    const branches = async () => (await at.gitHub.git.text(['for-each-ref', '--format=%(refname:short)', 'refs/heads'])).trim().split('\n');
    expect(await branches()).toEqual(['main']);
    expect(at.gitHub.pulls).toHaveLength(0);
    expect(issueNotices(at, number)).toHaveLength(1);
    // The setup had its commit before, as a spec commit too.
    const folder = join(at.layout.worktrees, findWorktree(at.store, ref)!.folder);
    expect(existsSync(join(folder, 'openspec/config.yaml'))).toBe(true);
    // Control: an agent that takes the code back, and changes only the spec.
    at.step('story', builtInSteps(at, 'story', { 'openspec-setup': 'exit 1', 'story-propose': `${PROPOSE}; echo one > src/cart.ts; rm -r test` }));
    at.gitHub.act.comment(number, 'Only the spec', 'ana');
    await at.pass();
    expect(at.workflows(ref).at(-1)).toEqual({ workflow: 'story', state: 'succeeded' });
    expect(at.gitHub.pulls).toMatchObject([{ draft: true, state: 'open' }]);
    expect(findTicket(at.store, ref)?.stage).toBe('spec-approval');
  });

  test('escape: a revision that changes code: the spec branch stays, no reply is posted, and the run fails; control: a revision of the change alone is pushed and answered', async () => {
    const at = await inSpecApproval();
    const revise = (more: string) => builtInSteps(at, 'spec-fix', { 'spec-fix': `mkdir -p .wozka/out; echo "$RANDOM" > openspec/changes/add-order-export/proposal.md; echo 'Revise' > .wozka/out/commit.md; echo '{"replies":[],"answer":"Added."}' > .wozka/out/replies.json; ${more}` });
    at.step('spec-fix', revise(`echo '{}' > package.json`).replace('set -e', `exec 2>"${at.mark('said')}"; set -e`));
    const head = async () => (await at.gitHub.git.text(['rev-parse', `refs/heads/${findSpec(at.store, at.ref)!.branch}`])).trim();
    const before = await head();
    const answers = () => at.gitHub.comments.filter(({ number, body }) => number === at.pull && body.startsWith('Added.'));
    at.gitHub.act.comment(at.pull, 'Add a date filter', 'ana');
    await at.pass();
    expect(at.runs('spec-fix')).toEqual(['failed']);
    expect(readFileSync(at.mark('said'), 'utf8')).toContain('\n  package.json');
    expect([await head(), answers().length]).toEqual([before, 0]);
    at.step('spec-fix', revise('rm package.json'));
    at.gitHub.act.comment(at.pull, 'Only the spec', 'ana');
    await at.pass();
    expect(at.runs('spec-fix')).toEqual(['failed', 'succeeded']);
    expect(await head()).not.toBe(before);
    expect(answers()).toHaveLength(1);
  });

  test('a spec run succeeds with its spec pull request open: wozka watch says it waits for an approval, not that it missed review', async () => {
    const at = await dispatchAt();
    at.answerWith('story');
    const { number, ref } = at.issue('Export orders');
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    at.step('story', `touch "${at.mark('in')}"; while [ ! -f "${at.mark('go')}" ]; do sleep 0.1; done`);
    await at.start();
    await until(() => existsSync(at.mark('in')));
    // The story's host steps, while its run is active.
    const folder = join(at.layout.worktrees, findWorktree(at.store, ref)!.folder);
    writeFiles(folder, { 'openspec/changes/add-order-export/proposal.md': '## Why\n', '.wozka/out/commit.md': 'Propose the export' });
    await commitWork(at.options, ref, { author: AUTHOR, text: '.wozka/out/commit.md' });
    await pushWork(at.options, ref, { spec: true });
    writeFiles(folder, { '.wozka/out/spec-pull-request.md': 'Export orders' });
    await openPullRequest(at.options, ref, { text: '.wozka/out/spec-pull-request.md', spec: true, then: 'story-build' });
    writeFileSync(at.mark('go'), '');
    await at.dispatcher.settled();
    expect(at.out).toContain(`${REPO} #${number}: its spec pull request is open, and waits for an approval`);
    expect(at.err.filter(line => line.includes('did not reach review'))).toEqual([]);
  });

  test('an approval of the spec starts story-build; a comment on the spec starts spec-fix', async () => {
    const approved = await inSpecApproval();
    approved.gitHub.act.label(approved.pull, 'approved', 'ana');
    await approved.pass();
    expect([approved.runs('story-build'), approved.runs('spec-fix')]).toEqual([['succeeded'], []]);
    const commented = await inSpecApproval();
    commented.gitHub.act.comment(commented.pull, 'Add a date filter', 'ana');
    await commented.pass();
    expect([commented.runs('story-build'), commented.runs('spec-fix')]).toEqual([[], ['succeeded']]);
  });

  test('escape: a comment on the same number in another repo is no comment on the issue: it starts no revision, and is done; control: one on the issue starts it', async () => {
    const at = await inSpecApproval();
    recordEvent(at.store, { tracker: 'github.com/acme/platform-api', key: 'comment-9501', ticket: at.ref, thread: at.ref.key, kind: 'comment', actor: at.gitHub.people.get('ana')!.id, happenedAt: at.gitHub.now(), via: 'comment', comment: 'comment-9501' });
    await at.pass();
    expect(at.runs('spec-fix')).toEqual([]);
    expect(eventsOf(at.store, at.ref).find(({ key }) => key === 'comment-9501')).toMatchObject({ state: 'done' });
    at.gitHub.act.comment(Number(at.ref.key), 'Add a date filter', 'ana');
    await at.pass();
    expect(at.runs('spec-fix')).toEqual(['succeeded']);
  });

  test('a failed build that did not reach build: the issue told once, and a comment starts story-build, not spec-fix', async () => {
    const at = await inSpecApproval();
    at.step('story-build', 'exit 1');
    at.gitHub.act.label(at.pull, 'approved', 'ana');
    await at.pass();
    expect(at.runs('story-build')).toEqual(['failed']);
    expect(at.stage()).toBe('spec-approval');
    expect(at.err.filter(line => line.startsWith(`${at.at12}: story-build failed. `))).toHaveLength(1);
    expect(issueNotices(at, at.number)).toHaveLength(1);
    await at.pass();
    expect([at.runs('story-build').length, issueNotices(at, at.number).length]).toEqual([1, 1]);
    at.step('story-build', 'true');
    at.gitHub.act.comment(at.number, 'Try again', 'ana');
    await at.pass();
    expect(at.runs('story-build')).toEqual(['failed', 'succeeded']);
    expect(at.runs('spec-fix')).toEqual([]);
  });

  test('a build that fails in build: the issue told once, and a comment starts story-build, not story', async () => {
    const at = await inSpecApproval();
    at.step('story-build', `touch "${at.mark('in')}"; while [ ! -f "${at.mark('go')}" ]; do sleep 0.1; done; exit 1`);
    at.gitHub.act.label(at.pull, 'approved', 'ana');
    await at.start();
    await until(() => existsSync(at.mark('in')));
    // What its step `started` does.
    moveTicket(at.store, at.ref, 'spec-approval', 'build');
    writeFileSync(at.mark('go'), '');
    await at.dispatcher.settled();
    expect(at.runs('story-build')).toEqual(['failed']);
    expect(issueNotices(at, at.number)).toHaveLength(1);
    at.step('story-build', 'true');
    at.gitHub.act.comment(at.number, 'Try again', 'ana');
    await at.pass();
    expect(at.runs('story-build')).toEqual(['failed', 'succeeded']);
    expect(at.runs('story')).toEqual(['succeeded']);
  });

  test('a spec fix fails: said with spec-fix and why, the spec pull request told once, not the issue, and the next comment starts the next run', async () => {
    const at = await inSpecApproval({ fix: 'exit 1' });
    at.gitHub.act.comment(at.pull, 'Add a date filter', 'ana');
    await at.pass();
    expect(at.runs('spec-fix')).toEqual(['failed']);
    expect(at.err.filter(line => line.startsWith(`${at.at12}: spec-fix failed. `))).toHaveLength(1);
    const notices = () => at.gitHub.comments.filter(({ number, body }) => number === at.pull && body.startsWith(SPEC_FIX_FAILED_COMMENT));
    expect(notices()).toHaveLength(1);
    expect(issueNotices(at, at.number)).toHaveLength(0);
    await at.pass();
    expect([at.runs('spec-fix').length, notices().length]).toEqual([1, 1]);
    at.step('spec-fix', 'true');
    at.gitHub.act.comment(at.pull, 'And a status filter', 'ana');
    await at.pass();
    expect(at.runs('spec-fix')).toEqual(['failed', 'succeeded']);
    expect(at.runs('story-build')).toEqual([]);
  });

  test("a spec fix's notice that GitHub refused is posted at a later pass, once", async () => {
    const at = await inSpecApproval({ fix: 'exit 1' });
    at.gitHub.act.comment(at.pull, 'Add a date filter', 'ana');
    await at.poll();
    at.gitHub.intercept = request => (request.method === 'POST' && new URL(request.url).pathname.endsWith(`/issues/${at.pull}/comments`) ? Response.json({ message: 'Server Error' }, { status: 500 }) : undefined);
    await at.pass();
    const notices = () => at.gitHub.comments.filter(({ number, body }) => number === at.pull && body.startsWith(SPEC_FIX_FAILED_COMMENT));
    expect(notices()).toHaveLength(0);
    expect(at.err.some(line => line.includes('the notice that the changes to the spec did not finish could not be posted'))).toBe(true);
    at.gitHub.intercept = undefined;
    await at.pass();
    expect(notices()).toHaveLength(1);
    await at.pass();
    expect(notices()).toHaveLength(1);
    expect(at.runs('spec-fix')).toEqual(['failed']);
  });

  test('the spec pull request closed without a merge: no run starts, and the ticket is in questions', async () => {
    const at = await inSpecApproval();
    at.gitHub.act.close(at.pull, 'ana');
    await at.pass();
    expect(at.stage()).toBe('questions');
    expect([at.runs('story-build'), at.runs('spec-fix')]).toEqual([[], []]);
  });

  test('an approval of the closed spec pull request, read in review: nothing starts, and it is done', async () => {
    const at = await inSpecApproval();
    at.gitHub.act.label(at.pull, 'approved', 'ana');
    await at.pass();
    await moveStatus(at.options, at.ref, 'started');
    writeFiles(at.folder, { 'src/export.ts': 'export {}\n', '.wozka/out/commit.md': 'Export the orders' });
    await commitWork(at.options, at.ref, { author: AUTHOR, text: '.wozka/out/commit.md' });
    await pushWork(at.options, at.ref);
    writeFiles(at.folder, { '.wozka/out/pull-request.md': 'Export orders' });
    await openPullRequest(at.options, at.ref, { text: '.wozka/out/pull-request.md' });
    await closeSpec(at.options, at.ref);
    await at.pass();
    expect(at.stage()).toBe('review');
    at.gitHub.act.comment(at.pull, 'approved', 'ana');
    await at.pass();
    expect(at.stage()).toBe('review');
    expect(at.events('approval')).toEqual(['done', 'done']);
    expect([at.runs('review-fix'), at.runs('story-build')]).toEqual([[], ['succeeded']]);
  });
});
