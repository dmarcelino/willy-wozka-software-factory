// A ticket routed to `story` with its spec pull request open, in `spec-approval`, and a dispatcher as `wozka watch`
// makes it: for test/spec-approval.test.ts and test/dispatch-stories.test.ts. People as in triage-at.ts.
import { expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Dispatcher } from '../src/dispatch/dispatch.ts';
import { commitWork, openPullRequest, pushWork } from '../src/host-steps/host-steps.ts';
import { findSpec } from '../src/spec/records.ts';
import { eventsOf } from '../src/state/events.ts';
import { findTicket } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { AUTHOR } from './git-repos.ts';
import { REPO, writeFiles } from './ticket-factory.ts';
import { triageAt } from './triage-at.ts';

const worker = (name: string) => `name: ${name}\ndescription: For a test.\nnodes:\n  - id: work\n    bash: echo\n`;

/**
 * A ticket routed to `story`, whose run succeeded, with its spec pushed and its draft spec pull request open: in
 * `spec-approval`. `spec-fix` and `story-build` each copy what they read among the marks, numbered, and then run their
 * script. `before` runs after the story's run, before the spec pull request is opened.
 */
export async function inSpecApproval({ fix = 'true', build = 'true', app, config = '', before = async () => {} }: { fix?: string; build?: string; /** An app of this id, installed on the repo, and `config` that names it. */ app?: number; config?: string; before?: (at: Awaited<ReturnType<typeof triageAt>>, number: number) => Promise<void> } = {}) {
  const at = await triageAt(config, { raiseAgain: false });
  if (app !== undefined) at.gitHub.app({ id: app });
  at.workflow('spec-fix', worker('spec-fix'));
  at.workflow('story-build', worker('story-build'));
  const out: string[] = [];
  const err: string[] = [];
  const dispatcher = new Dispatcher({ ciAllows: () => true, ...at.options, out: line => out.push(line), err: line => err.push(line), stopRuns: () => at.engine.stop(), cleanUp: () => at.engine.cleanUp() });
  /** A pass of the poller, then of the dispatcher, without waiting for its runs. */
  const start = async () => {
    await at.pass();
    await dispatcher.pass();
  };
  const pass = async () => {
    await start();
    await dispatcher.settled();
  };
  at.answerWith('story');
  const made = at.issue('Export orders');
  at.gitHub.act.label(made.number, 'wozka', 'ana');
  await pass();
  await pass();
  expect(findTicket(at.store, made.ref)?.stage).toBe('spec');
  await before(at, made.number);
  const folder = join(at.layout.worktrees, findWorktree(at.store, made.ref)!.folder);
  writeFiles(folder, { 'openspec/changes/add-order-export/proposal.md': '## Why\n', '.wozka/out/commit.md': 'Propose the export of orders' });
  await commitWork(at.options, made.ref, { author: AUTHOR, text: '.wozka/out/commit.md' });
  await pushWork(at.options, made.ref, { spec: true });
  writeFiles(folder, { '.wozka/out/spec-pull-request.md': 'Export orders\n\nOrders can be exported.' });
  const pull = (await openPullRequest(at.options, made.ref, { text: '.wozka/out/spec-pull-request.md', spec: true, then: 'story-build' })).number;
  expect(findTicket(at.store, made.ref)?.stage).toBe('spec-approval');
  const copy = (name: string, script: string) => at.step(name, `n=$(ls "${at.mark('')}" | grep -c "^${name}-[0-9]*$"); cp .wozka/in/spec.json "${at.mark(name)}-spec-$n"; [ ! -f .wozka/in/review.json ] || cp .wozka/in/review.json "${at.mark(name)}-review-$n"; touch "${at.mark(name)}-$n"; ${script}`);
  copy('spec-fix', fix);
  copy('story-build', build);
  const runs = (workflow: string) => at.store.transaction(db =>
    db.query('SELECT state FROM run WHERE ticket_id = (SELECT id FROM ticket WHERE tracker = ? AND key = ?) AND workflow = ? ORDER BY id').all(made.ref.tracker, made.ref.key, workflow) as { state: string }[]
  ).map(({ state }) => state);
  const read = <T>(name: string, n = 0) => JSON.parse(readFileSync(`${at.mark(name)}-${n}`, 'utf8')) as T;
  /** A spec revision committed in the worktree, and pushed unless `push` is false, as a `spec-fix` run does. */
  const revise = async (text: string, push = true) => {
    writeFiles(folder, { 'openspec/changes/add-order-export/proposal.md': text, '.wozka/out/commit.md': 'Revise the export' });
    await commitWork(at.options, made.ref, { author: AUTHOR, text: '.wozka/out/commit.md' });
    if (push) await pushWork(at.options, made.ref, { spec: true });
  };
  const events = (kind: string) => eventsOf(at.store, made.ref).filter(event => event.kind === kind).map(({ state }) => state);
  const at12 = `${REPO} #${made.number}`;
  return {
    ...at, ...made, poll: at.pass, out, err, dispatcher, start, pass, pull, folder, runs, read, revise, events, at12,
    stage: () => findTicket(at.store, made.ref)?.stage,
    pushed: () => findSpec(at.store, made.ref)!.pushedCommit!,
  };
}
