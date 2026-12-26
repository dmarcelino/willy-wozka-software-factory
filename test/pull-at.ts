// Pull requests the factory did not open, handed to it, with the poller, the engine on the stand-ins and a dispatcher as
// `wozka watch` makes it: for test/pull-request-tickets.test.ts, test/review-loop.test.ts and test/ticket-close-story.test.ts.
// People as in triage-at.ts: ana is the developer, rui is on the project's list, bob can not start work.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Dispatcher } from '../src/dispatch/dispatch.ts';
import { Git } from '../src/git.ts';
import { findPull } from '../src/pull/records.ts';
import { eventsOf } from '../src/state/events.ts';
import { findTicket, type Ref } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { commit } from './git-repos.ts';
import { REPO } from './ticket-factory.ts';
import { triageAt } from './triage-at.ts';

const worker = (name: string) => `name: ${name}\ndescription: For a test.\nnodes:\n  - id: work\n    bash: echo\n`;

/** The workflows of a pull request ticket: each copies what its agent reads among the marks, numbered, then runs its script. */
export const PULL_WORKFLOWS = ['pr-fix', 'pr-check', 'review-fix'] as const;

export async function pullAt(more: Parameters<typeof triageAt>[1] = {}) {
  const at = await triageAt('', { raiseAgain: false, ...more });
  for (const name of PULL_WORKFLOWS) at.workflow(name, worker(name));
  const out: string[] = [];
  const err: string[] = [];
  /** Whether the CI of the repo lets runs start: the answer of src/ci/gates.ts. */
  const ci = { allows: true };
  const who = new Map([[REPO.toLowerCase(), { developer: at.gitHub.people.get('ana')!.id, people: new Set([at.gitHub.people.get('rui-acme')!.id]) }]]);
  const dispatcherOf = (more: Partial<ConstructorParameters<typeof Dispatcher>[0]> = {}) =>
    new Dispatcher({ ciAllows: () => ci.allows, ...at.options, out: line => out.push(line), err: line => err.push(line), stopRuns: () => at.engine.stop(), cleanUp: () => at.engine.cleanUp(), who, ...more });
  const dispatcher = dispatcherOf();
  const start = async (by = dispatcher) => {
    await at.pass();
    await by.pass();
  };
  const pass = async (by = dispatcher) => {
    await start(by);
    await by.settled();
  };
  const upstream = at.at.upstream.dir;
  const upstreamGit = new Git(join(upstream, '.git'), { worktree: upstream, protocol: 'file' });
  /** A commit with `files` on `onto` of GitHub's repo, put on GitHub as `branch`, or when `branch` is undefined nowhere. */
  const pushed = async (files: Record<string, string>, { branch, onto = 'main' }: { branch?: string | undefined; onto?: string } = {}): Promise<string> => {
    await upstreamGit.text(['fetch', '--quiet', at.gitHub.dir, `+${onto.startsWith('refs/') || /^[0-9a-f]{40}$/.test(onto) ? onto : `refs/heads/${onto}`}:refs/heads/scratch-base`]);
    await upstreamGit.text(['branch', '--force', 'scratch', 'scratch-base']);
    const made = await commit(upstream, files, { branch: 'scratch' });
    await upstreamGit.text(['checkout', '--quiet', 'main']);
    // Into GitHub's repo, also when no branch is to hold it, as for a fork's head that GitHub keeps.
    await upstreamGit.text(['push', '--quiet', '--force', at.gitHub.dir, `${made}:refs/heads/${branch ?? 'scratch-pushed'}`]);
    if (branch === undefined) await at.gitHub.git.text(['update-ref', '-d', 'refs/heads/scratch-pushed']);
    return made;
  };
  /** A pull request of the repo's own branch `head` with `files`, or of a fork when `fork` names it. */
  const pull = async ({ head = 'deps/lodash', files = { 'package.json': '{"lodash":"4.17.21"}\n' }, fork, by = 'dependabot[bot]', title = 'Bump lodash', draft = false }: { head?: string; files?: Record<string, string>; fork?: string; by?: string; title?: string; draft?: boolean } = {}) => {
    const sha = await pushed(files, { branch: fork === undefined ? head : undefined });
    const made = at.gitHub.act.pull({ head, by, title, draft, ...(fork !== undefined && { fork, commit: sha }) });
    return { number: made.number, made, sha, ref: { tracker: REPO, key: String(made.number) } as Ref };
  };
  /** The developer's trigger. */
  const trigger = (number: number) => at.gitHub.act.label(number, 'wozka', 'ana');
  /**
   * The run of `workflow` copies `.wozka/in/ci.json` and, when there, `change.diff` and `review.json` among the marks,
   * numbered from 0, then runs `script`.
   */
  const copying = (workflow: string, script = 'true') =>
    at.step(workflow, `n=$(ls "${at.mark('')}" | grep -c "^${workflow}-[0-9]*$"); for f in ci.json change.diff review.json; do [ ! -f .wozka/in/$f ] || cp .wozka/in/$f "${at.mark(workflow)}-$f-$n"; done; git rev-parse HEAD > "${at.mark(workflow)}-head-$n"; touch "${at.mark(workflow)}-$n"; ${script}`);
  for (const name of PULL_WORKFLOWS) copying(name);
  const copied = (workflow: string, file: string, n = 0) => readFileSync(`${at.mark(workflow)}-${file}-${n}`, 'utf8');
  const hasCopy = (workflow: string, file: string, n = 0) => existsSync(`${at.mark(workflow)}-${file}-${n}`);
  const workflows = (ref: Ref) =>
    at.store.transaction(db => db.query('SELECT workflow, state FROM run WHERE ticket_id = (SELECT id FROM ticket WHERE tracker = ? AND key = ?) ORDER BY id').all(ref.tracker, ref.key) as { workflow: string; state: string }[]);
  const stage = (ref: Ref) => findTicket(at.store, ref)?.stage;
  const events = (ref: Ref, kind?: string) => eventsOf(at.store, ref).filter(event => kind === undefined || event.kind === kind).map(({ state }) => state);
  const folder = (ref: Ref) => join(at.layout.worktrees, findWorktree(at.store, ref)!.folder);
  /** The factory's comments on a pull request or issue. */
  const commentsOn = (number: number) => at.comments(number);
  const headOf = async (branch: string) => (await at.gitHub.git.text(['rev-parse', `refs/heads/${branch}`])).trim();
  return {
    ...at, poll: at.pass, out, err, ci, who, dispatcher, dispatcherOf, start, pass, pushed, pull, trigger, copying, copied, hasCopy, workflows, stage, events, folder, commentsOn, headOf,
    record: (ref: Ref) => findPull(at.store, ref),
  };
}
export type PullAt = Awaited<ReturnType<typeof pullAt>>;
