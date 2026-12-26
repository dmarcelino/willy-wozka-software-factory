// The factory of test/jira-triage-at.ts with a dispatcher as `wozka watch` makes it, that reads Jira and GitHub in one pass:
// for test/jira-dispatch.test.ts and test/jira-close.test.ts. ana is the developer on both sides.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Dispatcher } from '../src/dispatch/dispatch.ts';
import { commitWork, openPullRequest, pushWork } from '../src/host-steps/host-steps.ts';
import { eventsOf } from '../src/state/events.ts';
import { findTicket, moveTicket, type Ref } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { AUTHOR } from './git-repos.ts';
import { readersOf } from './jira-at.ts';
import { jiraTriageAt } from './jira-triage-at.ts';
import { textOf } from './ticket-at-jira.ts';
import { REPO, writeFiles } from './ticket-factory.ts';
import { APP } from './repos-at.ts';

export async function jiraDispatchAt(wanted: Parameters<typeof jiraTriageAt>[0] = {}) {
  const at = await jiraTriageAt(wanted);
  const repos = wanted.repos ?? [REPO, APP];
  const gitHubs = new Map([[REPO, at.gitHub], [APP, at.app]]);
  const { pass: poll } = readersOf({ jira: at.jira, store: at.store, layout: at.layout, gitHubs: new Map(repos.map(repo => [repo, gitHubs.get(repo)!])), labels: { trigger: 'wozka', approved: 'approved', mode: 'label' } });
  // The first pass only sets where reading starts.
  await poll();
  const out: string[] = [];
  const err: string[] = [];
  const dispatcher = new Dispatcher({ ciAllows: () => true, ...at.options, out: line => out.push(line), err: line => err.push(line), stopRuns: () => at.engine.stop(), cleanUp: () => at.engine.cleanUp() });
  /** A pass of the poller and of the dispatcher, until what it started has ended. */
  const pass = async () => {
    await poll();
    await dispatcher.pass();
    await dispatcher.settled();
  };
  const runs = (ref: Ref) =>
    at.store.transaction(db => db.query('SELECT workflow, state FROM run WHERE ticket_id = (SELECT id FROM ticket WHERE tracker = ? AND key = ?) ORDER BY id').all(ref.tracker, ref.key) as { workflow: string; state: string }[]).map(({ workflow, state }) => `${workflow} ${state}`);
  const folder = (ref: Ref) => join(at.layout.worktrees, findWorktree(at.store, ref)!.folder);
  /** What `wozka watch` reads and does until PLAT's triggered ticket has had the run of `bugfix` in `repo`. */
  const routed = async (repo: string = REPO, fields: Parameters<typeof at.issue>[0] = {}) => {
    at.answerWith('bugfix', repos.length > 1 ? repo : undefined);
    // The step copies what its agents read.
    at.step('bugfix', `cp .wozka/in/ticket.json "${at.mark('ticket')}"`);
    const ref = at.issue(fields);
    at.jira.act.label(ref.key, 'wozka', 'ana');
    await pass();
    await pass();
    return ref;
  };
  /** Then what the steps of a good run leave: the pull request open, and the ticket in `review`. */
  const inReview = async (repo: string = REPO) => {
    const ref = await routed(repo);
    return { ref, pull: await finish(ref) };
  };
  const finish = async (ref: Ref) => {
    moveTicket(at.store, ref, 'spec', 'build');
    writeFiles(folder(ref), { 'src/cart.ts': 'fixed\n', '.wozka/out/commit.md': 'Fix the total', '.wozka/out/pull-request.md': 'Fix the total' });
    await commitWork(at.options, ref, { author: AUTHOR, text: '.wozka/out/commit.md' });
    await pushWork(at.options, ref);
    const pull = (await openPullRequest(at.options, ref, { text: '.wozka/out/pull-request.md' })).number;
    at.step('review-fix', `cp .wozka/in/review.json "${at.mark('review')}"`);
    return pull;
  };
  /** A ticket whose pull request in `REPO` was closed without a merge, and that is in review again in `APP`. */
  const inReviewElsewhere = async () => {
    const { ref, pull: old } = await inReview();
    at.gitHub.act.close(old, 'ana');
    await pass();
    at.answerWith('bugfix', APP);
    at.jira.act.comment(ref.key, 'It belongs in the app.', 'ana');
    await pass();
    await pass();
    return { ref, old, pull: await finish(ref) };
  };
  return {
    ...at, out, err, dispatcher, poll, pass, runs, folder, routed, inReview, inReviewElsewhere,
    stage: (ref: Ref) => findTicket(at.store, ref)?.stage,
    states: (ref: Ref, kind: string) => eventsOf(at.store, ref).filter(event => event.kind === kind).map(({ state }) => state),
    mine: (ref: Ref) => at.jira.comments.filter(({ issue, author }) => issue === at.jira.issue(ref.key).id && author.login === 'ana').map(({ body }) => textOf(body)),
    read: (mark: string) => JSON.parse(readFileSync(at.mark(mark), 'utf8')) as Record<string, any>,
    onGitHub: async (branch: string, repo = REPO) => (await gitHubs.get(repo)!.git.run(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { accept: [0, 1] })).code === 0,
  };
}
export type JiraDispatchAt = Awaited<ReturnType<typeof jiraDispatchAt>>;
