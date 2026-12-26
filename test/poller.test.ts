// A pass of the poller over a repo of the stand-in for GitHub. People: `ana` is the developer, `rui-acme` is on the
// project's list, `bob` has write access, `eve` read access. Escape tests are marked: each has its control.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { join } from 'node:path';
import { GitHub, commentFingerprint } from '../src/github/api.ts';
import { Git } from '../src/git.ts';
import { layoutOf } from '../src/layout.ts';
import { MAX_PAGES, newMemory, readRepo, type RepoReader } from '../src/poller/read.ts';
import type { Labels } from '../src/poller/rules.ts';
import { readRecord } from '../src/poller/thread.ts';
import { announceComment } from '../src/state/comments.ts';
import { eventsOf, feedOf, newEvents } from '../src/state/events.ts';
import { openStore, type Store } from '../src/state/store.ts';
import { findThread, recordThread } from '../src/state/threads.ts';
import { findTicket, moveTicket, type Ref } from '../src/state/tickets.ts';
import { newUpstream } from './git-repos.ts';
import { tempDir } from './helpers.ts';
import { type StandInGitHub, standInGitHub, TOKEN } from './stand-in-github.ts';

setDefaultTimeout(60_000);

const REPO = 'github.com/acme/webshop';
const BOTH: Labels = { trigger: 'wozka', approved: 'approved', mode: 'label+assignee' };

let open: StandInGitHub[] = [];
afterEach(async () => {
  await Promise.all(open.map(gitHub => gitHub.stop()));
  open = [];
});

async function place({ labels = BOTH }: { labels?: Labels } = {}) {
  const gitHub = await standInGitHub();
  open.push(gitHub);
  await new Git(join((await newUpstream()).dir, '.git'), { protocol: 'file' }).text(['push', '--quiet', gitHub.dir, 'main']);
  const rui = gitHub.person('rui-acme');
  const layout = layoutOf(tempDir());
  const store = openStore(layout);
  const said: string[] = [];
  let clock = Date.now();
  const reader: RepoReader = {
    repo: REPO, gitHub: new GitHub({ repo: REPO, tokens: async () => TOKEN, address: gitHub.address }), store, layout,
    who: { developer: gitHub.people.get('ana')!.id, people: new Set([rui.id]) }, labels, memory: newMemory(), say: line => said.push(line), now: () => clock,
  };
  const pass = () => readRepo(reader);
  // The first pass only sets where reading starts.
  expect(await pass()).toEqual([]);
  const kinds = async () => (await pass()).map(({ kind, thread, by }) => `${kind} #${thread} by ${by?.login ?? 'nobody'}`);
  /** A ticket for an issue, triggered by the developer. */
  const ticket = async (title = 'Cart') => {
    const issue = gitHub.act.issue({ title, by: 'bob' });
    gitHub.act.label(issue.number, 'wozka', 'ana');
    gitHub.act.assign(issue.number, 'ana', 'ana');
    expect(await kinds()).toEqual([`triggered #${issue.number} by ana`]);
    return { issue, ref: { tracker: REPO, key: String(issue.number) } as Ref };
  };
  /** A pull request of a ticket, as the host step opens and records it. */
  const pullOf = async (ref: Ref) => {
    const branch = `wozka/${ref.key}-cart`;
    await gitHub.git.text(['update-ref', `refs/heads/${branch}`, 'refs/heads/main']);
    const pull = gitHub.act.pull({ head: branch, draft: true });
    recordThread(store, { tracker: REPO, key: String(pull.number) }, ref, 'pull-request', pull.created_at);
    return pull;
  };
  return { gitHub, layout, store, reader, said, pass, kinds, ticket, pullOf, advance: (ms: number) => void (clock += ms) };
}

const lastEvent = (store: Store, ref: Ref) => eventsOf(store, ref).at(-1)!;

/**
 * Announces a comment as the host step does, at a time of the stand-in's clock: the clocks of this machine and of
 * GitHub agree, as the docs ask. `minutesAgo` moves the announcement back.
 */
function announceAt(store: Store, gitHub: StandInGitHub, ref: Ref, thread: Ref, text: string, minutesAgo = 0): void {
  announceComment(store, { ticket: ref, thread, fingerprint: commentFingerprint(text) });
  const at = new Date(Date.parse(gitHub.now()) - minutesAgo * 60_000).toISOString();
  store.transaction(db => db.run('UPDATE announced_comment SET announced_at = ? WHERE id = (SELECT max(id) FROM announced_comment)', [at]));
}

describe('when unsure whose a comment is, it is ignored', () => {
  test('escape: the factory\'s comment changed by GitHub, while the factory had no answer, starts nothing', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    announceAt(at.store, at.gitHub, ref, ref, 'Which colour should the cart have?');
    // GitHub stores it with another text, so its fingerprint does not match; the factory was killed before the id came.
    const posted = at.gitHub.act.comment(Number(ref.key), 'Which colour should the cart have ?', 'ana');
    expect(await at.kinds()).toEqual([]);
    expect(at.said).toContain(`${REPO} #${ref.key}: ignored a comment that may be the factory's own (comment ${posted.id})`);
    expect(at.said.join('\n')).not.toContain('colour');
    expect(readRecord(at, ref)!.heldBack).toEqual([]);
  });

  test('control: the developer comments 10 minutes after that announcement', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    announceAt(at.store, at.gitHub, ref, ref, 'Which colour should the cart have?', 10);
    at.gitHub.act.comment(Number(ref.key), 'Blue', 'ana');
    expect(await at.kinds()).toEqual([`comment #${ref.key} by ana`]);
  });

  test('someone on the list who is not the developer, in that time, is not taken for the factory', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    announceAt(at.store, at.gitHub, ref, ref, 'Which colour should the cart have?');
    at.gitHub.act.comment(Number(ref.key), 'Blue', 'rui-acme');
    expect(await at.kinds()).toEqual([`comment #${ref.key} by rui-acme`]);
  });

  test('an announcement in another thread does not count', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    const pull = await at.pullOf(ref);
    announceAt(at.store, at.gitHub, ref, { tracker: REPO, key: String(pull.number) }, 'Done, have a look');
    at.gitHub.act.comment(Number(ref.key), 'Blue', 'ana');
    expect(await at.kinds()).toEqual([`comment #${ref.key} by ana`]);
  });
});

describe('a thread counts from when it was recorded', () => {
  test('a pull request recorded late, found already open: what came before it was recorded starts nothing', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    const branch = `wozka/${ref.key}-cart`;
    await at.gitHub.git.text(['update-ref', `refs/heads/${branch}`, 'refs/heads/main']);
    const pull = at.gitHub.act.pull({ head: branch, draft: true });
    at.gitHub.act.comment(pull.number, 'Use the blue one', 'ana');
    await at.gitHub.act.review(pull.number, 'ana', 'COMMENTED');
    // The host step finds it, and records it with GitHub's time of that answer.
    recordThread(at.store, { tracker: REPO, key: String(pull.number) }, ref, 'pull-request', at.gitHub.now());
    expect(await at.kinds()).toEqual([]);
    at.gitHub.act.comment(pull.number, 'Now the green one', 'ana');
    expect(await at.kinds()).toEqual([`comment #${pull.number} by ana`]);
  });

  test('a pull request the factory opens: the developer\'s comment a moment later is an event', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    const pull = await at.pullOf(ref);
    at.gitHub.act.comment(pull.number, 'Looks good', 'ana');
    expect(await at.kinds()).toEqual([`comment #${pull.number} by ana`]);
  });
});

describe('an event says what caused it', () => {
  test('two approvals: one by a label, one by a comment that it names', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    const pull = await at.pullOf(ref);
    at.gitHub.act.label(pull.number, 'approved', 'ana');
    const word = at.gitHub.act.comment(pull.number, 'approved', 'ana');
    await at.pass();
    expect(eventsOf(at.store, ref).filter(({ kind }) => kind === 'approval').map(({ via, comment }) => [via, comment])).toEqual([
      ['label', undefined], ['comment', `comment-${word.id}`],
    ]);
  });

  test('a trigger by the developer assigning it to themself after the label was added', async () => {
    const at = await place();
    const issue = at.gitHub.act.issue({ by: 'bob' });
    at.gitHub.act.label(issue.number, 'wozka', 'ana');
    at.gitHub.act.assign(issue.number, 'ana', 'ana');
    await at.pass();
    expect(eventsOf(at.store, { tracker: REPO, key: String(issue.number) })[0]).toMatchObject({ kind: 'triggered', via: 'assignment' });
  });
});

describe('the poller is the only source of events, and only reads', () => {
  test('a pass with news records events and makes no call that writes', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    at.gitHub.act.comment(Number(ref.key), 'The blue one', 'ana');
    expect(await at.kinds()).toEqual([`comment #${ref.key} by ana`]);
    // GraphQL is always a POST: the one question asked there reads.
    expect(at.gitHub.asked).toEqual(['query TextEdits']);
    expect(at.gitHub.requests.filter(request => !request.startsWith('GET ') && !request.includes('.git/') && request !== 'POST /api/graphql')).toEqual([]);
    expect(newEvents(at.store).map(({ kind }) => kind)).toEqual(['triggered', 'comment']);
  });
});

describe('label plus assignee triggers', () => {
  test('labelled and assigned by the developer: one trigger, the ticket in triage, its issue as a thread', async () => {
    const at = await place();
    const { issue, ref } = await at.ticket();
    expect(findTicket(at.store, ref)?.stage).toBe('triage');
    expect(findThread(at.store, ref)).toMatchObject({ kind: 'issue', open: true });
    expect(lastEvent(at.store, ref)).toMatchObject({ kind: 'triggered', key: `trigger-${issue.id}`, actor: at.gitHub.people.get('ana')!.id });
  });

  test('the label in one pass and the assignment in the next', async () => {
    const at = await place();
    const issue = at.gitHub.act.issue({});
    at.gitHub.act.label(issue.number, 'wozka', 'ana');
    expect(await at.kinds()).toEqual([]);
    at.gitHub.act.assign(issue.number, 'ana', 'rui-acme');
    expect(await at.kinds()).toEqual([`triggered #${issue.number} by rui-acme`]);
  });

  test('escape: labelled by someone who is not on the list, and the control by the developer', async () => {
    const at = await place();
    const issue = at.gitHub.act.issue({});
    at.gitHub.act.assign(issue.number, 'ana', 'ana');
    at.gitHub.act.label(issue.number, 'wozka', 'bob');
    expect(await at.kinds()).toEqual([]);
    expect(at.said).toContain(`${REPO} #${issue.number}: ignored the trigger label was added by bob, who cannot start work`);
    expect(findTicket(at.store, { tracker: REPO, key: String(issue.number) })).toBeUndefined();
    at.gitHub.act.unlabel(issue.number, 'wozka', 'ana');
    at.gitHub.act.label(issue.number, 'wozka', 'ana');
    expect(await at.kinds()).toEqual([`triggered #${issue.number} by ana`]);
  });

  test('escape: assigned to the developer by someone else, and the control', async () => {
    const at = await place();
    const issue = at.gitHub.act.issue({});
    at.gitHub.act.label(issue.number, 'wozka', 'ana');
    at.gitHub.act.assign(issue.number, 'ana', 'bob');
    expect(await at.kinds()).toEqual([]);
    expect(at.said.join('\n')).toContain('assigned to the developer by bob');
    at.gitHub.act.assign(issue.number, 'ana', 'ana');
    expect(await at.kinds()).toEqual([`triggered #${issue.number} by ana`]);
  });

  test('assigned to another person: nothing', async () => {
    const at = await place();
    const issue = at.gitHub.act.issue({});
    at.gitHub.act.assign(issue.number, 'bob', 'ana');
    at.gitHub.act.label(issue.number, 'wozka', 'ana');
    expect(await at.kinds()).toEqual([]);
  });

  test('a pull request the factory did not open', async () => {
    const at = await place();
    await at.gitHub.git.text(['update-ref', 'refs/heads/deps', 'refs/heads/main']);
    const pull = at.gitHub.act.pull({ head: 'deps', by: 'dependabot[bot]' });
    at.gitHub.act.label(pull.number, 'wozka', 'ana');
    at.gitHub.act.assign(pull.number, 'ana', 'ana');
    expect(await at.kinds()).toEqual([`triggered #${pull.number} by ana`]);
    expect(findThread(at.store, { tracker: REPO, key: String(pull.number) })).toMatchObject({ kind: 'pull-request' });
  });
});

// A developer's spec is built from the head recorded with its trigger: design decision 2 of developer-spec.
describe('the head commit with a trigger', () => {
  /** The reads of the issue or pull request itself in the last pass, not of its lists. */
  const reads = (gitHub: StandInGitHub, number: number) => gitHub.requests.filter(request => new RegExp(`^GET /api/repos/acme/webshop/(?:issues|pulls)/${number}$`).test(request));

  test('a trigger on a pull request records its head as the poller read it, after a push that came after the label; one on an issue records none', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    expect(lastEvent(at.store, ref)).toMatchObject({ kind: 'triggered' });
    expect(lastEvent(at.store, ref).commit).toBeUndefined();

    await at.gitHub.git.text(['update-ref', 'refs/heads/deps', 'refs/heads/main']);
    const pull = at.gitHub.act.pull({ head: 'deps', by: 'bob' });
    at.gitHub.act.label(pull.number, 'wozka', 'ana');
    at.gitHub.act.assign(pull.number, 'ana', 'ana');
    const later = (await at.gitHub.git.text(['commit-tree', 'main^{tree}', '-p', 'main', '-m', 'later'], { author: { name: 'Bob', email: 'bob@acme.example' } })).trim();
    await at.gitHub.git.text(['update-ref', 'refs/heads/deps', later]);
    expect(await at.kinds()).toEqual([`triggered #${pull.number} by ana`]);
    expect(lastEvent(at.store, { tracker: REPO, key: String(pull.number) })).toMatchObject({ kind: 'triggered', via: 'assignment', commit: later });
  });

  test('reading the head adds no call: the pull request is read in the place of its issue', async () => {
    const at = await place();
    const issue = at.gitHub.act.issue({ by: 'bob' });
    at.gitHub.act.label(issue.number, 'wozka', 'ana');
    at.gitHub.act.assign(issue.number, 'ana', 'ana');
    at.gitHub.requests.length = 0;
    expect(await at.kinds()).toEqual([`triggered #${issue.number} by ana`]);
    const ofIssue = reads(at.gitHub, issue.number);

    await at.gitHub.git.text(['update-ref', 'refs/heads/deps', 'refs/heads/main']);
    const pull = at.gitHub.act.pull({ head: 'deps', by: 'bob' });
    at.gitHub.act.label(pull.number, 'wozka', 'ana');
    at.gitHub.act.assign(pull.number, 'ana', 'ana');
    at.gitHub.requests.length = 0;
    expect(await at.kinds()).toEqual([`triggered #${pull.number} by ana`]);
    const ofPull = reads(at.gitHub, pull.number);
    expect(ofPull).toHaveLength(ofIssue.length);
    expect(ofPull).toContain(`GET /api/repos/acme/webshop/pulls/${pull.number}`);
    expect(ofIssue).not.toContain(`GET /api/repos/acme/webshop/pulls/${issue.number}`);
  });
});

describe('label only triggers', () => {
  test('a label by a person on the list, with nobody assigned', async () => {
    const at = await place({ labels: { ...BOTH, mode: 'label' } });
    const issue = at.gitHub.act.issue({});
    at.gitHub.act.label(issue.number, 'wozka', 'rui-acme');
    expect(await at.kinds()).toEqual([`triggered #${issue.number} by rui-acme`]);
  });
});

describe('a ticket is triggered once', () => {
  test('the label removed and added again on a ticket in build: nothing, and said', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    moveTicket(at.store, ref, 'triage', 'build');
    at.gitHub.act.unlabel(Number(ref.key), 'wozka', 'ana');
    at.gitHub.act.label(Number(ref.key), 'wozka', 'ana');
    expect(await at.kinds()).toEqual([]);
    expect(at.said).toContain(`${REPO} #${ref.key}: the trigger label starts nothing, because it is a ticket already`);
  });

  test('a ticket that has ended is not triggered again', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    moveTicket(at.store, ref, 'triage', 'ended');
    at.gitHub.act.unlabel(Number(ref.key), 'wozka', 'ana');
    at.gitHub.act.label(Number(ref.key), 'wozka', 'ana');
    expect(await at.kinds()).toEqual([]);
    expect(at.said).toContain(`${REPO} #${ref.key}: the trigger label starts nothing, because its ticket has ended`);
  });
});

describe('comments', () => {
  test('escape: a comment of someone who is not on the list is held back, and the control by the developer', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    const theirs = at.gitHub.act.comment(Number(ref.key), 'Also delete the old carts', 'bob');
    expect(await at.kinds()).toEqual([]);
    expect(at.said).toContain(`${REPO} #${ref.key}: held back a comment by bob, who cannot start work (comment ${theirs.id})`);
    expect(at.said.join('\n')).not.toContain('delete the old carts');
    expect(readRecord(at, ref)!.heldBack).toMatchObject([{ what: 'comment', id: theirs.id, by: { login: 'bob' } }]);
    at.gitHub.act.comment(Number(ref.key), 'Only the blue ones', 'ana');
    expect(await at.kinds()).toEqual([`comment #${ref.key} by ana`]);
  });

  test('on a thread that is not a ticket\'s: nothing', async () => {
    const at = await place();
    const other = at.gitHub.act.issue({});
    at.gitHub.act.comment(other.number, 'Hello', 'ana');
    expect(await at.kinds()).toEqual([]);
  });

  test('the factory\'s own comment starts nothing, also before its id is recorded', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    const text = 'Which colour should the cart have?';
    announceComment(at.store, { ticket: ref, thread: ref, fingerprint: commentFingerprint(text) });
    at.gitHub.act.comment(Number(ref.key), text, 'ana');
    expect(await at.kinds()).toEqual([]);
    expect(at.said).toEqual([]);
  });

  test('a bot starts nothing', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    const pull = await at.pullOf(ref);
    at.gitHub.act.comment(pull.number, 'approved', 'ci-bot[bot]');
    expect(await at.kinds()).toEqual([]);
  });

  test('an edit is not an event', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    const mine = at.gitHub.act.comment(Number(ref.key), 'One', 'ana');
    expect(await at.kinds()).toHaveLength(1);
    at.gitHub.act.edit(mine.id, 'One, and two');
    expect(await at.kinds()).toEqual([]);
  });

  test('more than a page of comments in one pass are all read', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    for (let i = 0; i < 230; i++) at.gitHub.act.comment(Number(ref.key), `Comment ${i}`, 'ana');
    expect(await at.kinds()).toHaveLength(230);
  });
});

describe('the approval rule', () => {
  test('escape: the approval label by someone who is not on the list, and the control', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    const pull = await at.pullOf(ref);
    at.gitHub.act.label(pull.number, 'approved', 'bob');
    expect(await at.kinds()).toEqual([]);
    expect(at.said).toContain(`${REPO} #${pull.number}: ignored the approval label was added by bob, who cannot start work`);
    at.gitHub.act.unlabel(pull.number, 'approved', 'ana');
    at.gitHub.act.label(pull.number, 'approved', 'ana');
    expect(await at.kinds()).toEqual([`approval #${pull.number} by ana`]);
    const head = (await at.gitHub.git.text(['rev-parse', `refs/heads/${pull.head}`])).trim();
    expect(lastEvent(at.store, ref)).toMatchObject({ kind: 'approval', commit: head, thread: String(pull.number) });
  });

  test('the exact comment is one approval and no comment; the word in a sentence is a comment', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    const pull = await at.pullOf(ref);
    at.gitHub.act.comment(pull.number, 'approved\n', 'ana');
    expect(await at.kinds()).toEqual([`approval #${pull.number} by ana`]);
    at.gitHub.act.comment(pull.number, 'looks approved to me', 'ana');
    expect(await at.kinds()).toEqual([`comment #${pull.number} by ana`]);
  });

  test('label and comment on the same pull request: two approvals, each with its key, for the same commit', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    const pull = await at.pullOf(ref);
    at.gitHub.act.label(pull.number, 'approved', 'ana');
    at.gitHub.act.comment(pull.number, 'approved', 'ana');
    expect(await at.kinds()).toEqual([`approval #${pull.number} by ana`, `approval #${pull.number} by ana`]);
    const approvals = eventsOf(at.store, ref).filter(({ kind }) => kind === 'approval');
    expect(new Set(approvals.map(({ key }) => key)).size).toBe(2);
    expect(approvals[0]!.commit).toBe(approvals[1]!.commit!);
  });
});

describe('the app\'s account decides nothing', () => {
  const APP = 'acme-wozka[bot]';
  /** A ticket with its pull request. The store never heard of anything the app posted, as after it was lost. */
  const withApp = async () => {
    const at = await place();
    const app = at.gitHub.app();
    app.account.permission = 'write';
    at.reader.who = { ...at.reader.who, apps: new Set([app.account.id]) };
    const { ref } = await at.ticket();
    return { ...at, ref, pull: await at.pullOf(ref) };
  };

  test('escape: the approval label by the app; control: by the developer it is an approval', async () => {
    const at = await withApp();
    at.gitHub.act.label(at.pull.number, 'approved', APP);
    expect(await at.kinds()).toEqual([]);
    expect(at.said).toContain(`${REPO} #${at.pull.number}: ignored the approval label was added by ${APP}, who cannot start work`);
    at.gitHub.act.unlabel(at.pull.number, 'approved', 'ana');
    at.gitHub.act.label(at.pull.number, 'approved', 'ana');
    expect(await at.kinds()).toEqual([`approval #${at.pull.number} by ana`]);
  });

  test('escape: a comment of the app\'s that the store does not know, as after it was lost; control: the same by the developer', async () => {
    const at = await withApp();
    at.gitHub.act.comment(Number(at.ref.key), 'Which colour?', APP);
    at.gitHub.act.comment(at.pull.number, 'approved', APP);
    expect(await at.kinds()).toEqual([]);
    expect(readRecord(at, at.ref)!.heldBack).toEqual([]);
    at.gitHub.act.comment(Number(at.ref.key), 'Which colour?', 'ana');
    expect(await at.kinds()).toEqual([`comment #${at.ref.key} by ana`]);
    // In the record it is marked as not a person's, so it vouches for nothing.
    expect(readRecord(at, at.ref)!.comments.map(({ by, from }) => [by?.login, from])).toEqual([[APP, 'bot'], ['ana', 'person'], [APP, 'bot']]);
  });

  test('escape: a review of the app\'s that the store does not know, with write access, and one of a reply; control: a colleague\'s with write access', async () => {
    const at = await withApp();
    for (const state of ['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED'] as const) await at.gitHub.act.review(at.pull.number, APP, state);
    at.gitHub.requests.length = 0;
    expect(await at.kinds()).toEqual([]);
    // GitHub is not even asked.
    expect(at.gitHub.requests.filter(request => request.includes('/collaborators/'))).toEqual([]);
    await at.gitHub.act.review(at.pull.number, 'bob', 'APPROVED');
    expect(await at.kinds()).toEqual([`review #${at.pull.number} by bob`]);
  });
});

describe('reviews', () => {
  test('escape: a review by someone with read access, and the control by a colleague with write access', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    const pull = await at.pullOf(ref);
    await at.gitHub.act.review(pull.number, 'eve', 'CHANGES_REQUESTED');
    expect(await at.kinds()).toEqual([]);
    expect(at.said.join('\n')).toContain(`${REPO} #${pull.number}: ignored a review by eve, who has only read access (review `);
    await at.gitHub.act.review(pull.number, 'bob', 'CHANGES_REQUESTED');
    expect(await at.kinds()).toEqual([`review #${pull.number} by bob`]);
    expect(lastEvent(at.store, ref).commit).toMatch(/^[0-9a-f]{40}$/);
  });

  test('when GitHub does not tell the rights, the review does not count', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    const pull = await at.pullOf(ref);
    at.gitHub.intercept = request => (request.url.includes('/collaborators/') ? Response.json({ message: 'Resource not accessible by personal access token' }, { status: 403 }) : undefined);
    await at.gitHub.act.review(pull.number, 'bob');
    expect(await at.kinds()).toEqual([]);
    expect(at.said.join('\n')).toContain('whose rights GitHub did not tell');
  });

  test('a pending review counts once it is submitted, also after a later one', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    const pull = await at.pullOf(ref);
    const pending = await at.gitHub.act.review(pull.number, 'bob', 'PENDING');
    await at.gitHub.act.review(pull.number, 'rui-acme', 'COMMENTED');
    expect(await at.kinds()).toEqual([`review #${pull.number} by rui-acme`]);
    // Submitted now: GitHub keeps its id.
    at.gitHub.act.editIssue(pull.number, {});
    Object.assign(pending, { state: 'CHANGES_REQUESTED', submitted_at: at.gitHub.now() });
    expect(await at.kinds()).toEqual([`review #${pull.number} by bob`]);
  });
});

describe('merges and closes', () => {
  test('a merge is one merge event, and the pull request is no longer read', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    const pull = await at.pullOf(ref);
    at.gitHub.act.merge(pull.number, 'bob');
    expect(await at.kinds()).toEqual([`merged #${pull.number} by bob`]);
    expect(findThread(at.store, { tracker: REPO, key: String(pull.number) })?.open).toBe(false);
    at.gitHub.requests.length = 0;
    await at.pass();
    expect(at.gitHub.requests.filter(request => request.includes('/reviews'))).toEqual([]);
  });

  test('closed without a merge, and the issue closed', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    const pull = await at.pullOf(ref);
    at.gitHub.act.close(pull.number, 'eve');
    at.gitHub.act.close(Number(ref.key), 'bob');
    expect(await at.kinds()).toEqual([`closed #${pull.number} by eve`, `ticket-closed #${ref.key} by bob`]);
  });
});

describe('a pull request marked ready', () => {
  test('marked ready by anyone: one event; back to a draft: none', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    const pull = await at.pullOf(ref);
    // Whoever did it: it starts nothing, and only moves the ticket to review.
    at.gitHub.act.ready(pull.number, 'eve');
    expect(await at.kinds()).toEqual([`ready #${pull.number} by eve`]);
    expect(lastEvent(at.store, ref)).toMatchObject({ kind: 'ready', via: 'ready', key: expect.stringMatching(/^ready-\d+$/) });
    expect(findThread(at.store, { tracker: REPO, key: String(pull.number) })?.open).toBe(true);
    at.gitHub.act.draft(pull.number, 'bob');
    expect(await at.kinds()).toEqual([]);
  });

  test('on an issue there is no such event', async () => {
    const at = await place();
    const { issue } = await at.ticket();
    at.gitHub.events.push({ id: 99_999, event: 'ready_for_review', actor: at.gitHub.people.get('ana')!, number: issue.number, created_at: at.gitHub.now() });
    expect(await at.kinds()).toEqual([]);
  });
});

describe('an event says what caused it: a review', () => {
  test('a colleague with write access submits a review: it came by a review, and names it', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    const pull = await at.pullOf(ref);
    const review = await at.gitHub.act.review(pull.number, 'bob', 'CHANGES_REQUESTED');
    expect(await at.kinds()).toEqual([`review #${pull.number} by bob`]);
    expect(lastEvent(at.store, ref)).toMatchObject({ kind: 'review', via: 'review', comment: `review-${review.id}` });
  });
});

describe('an event is recorded once, and nothing is missed or taken from before', () => {
  test('read again after a restart: no second event', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    at.gitHub.act.comment(Number(ref.key), 'Yes', 'ana');
    await at.pass();
    // As if killed before where reading stopped was kept: the same lists come again.
    at.store.transaction(db => db.run("DELETE FROM feed WHERE list <> 'comments'"));
    at.store.transaction(db => db.run("UPDATE feed SET position = '2026-01-01T00:00:00Z', etag = NULL WHERE list = 'comments'"));
    at.reader.memory = newMemory();
    await at.pass();
    expect(await at.kinds()).toEqual([]);
    expect(eventsOf(at.store, ref).map(({ kind }) => kind)).toEqual(['triggered', 'comment']);
  });

  test('killed between two pages: the next start reads on from the end of the first page', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    for (let i = 0; i < 230; i++) at.gitHub.act.comment(Number(ref.key), `Comment ${i}`, 'ana');
    at.store.close();
    const src = join(import.meta.dir, '..', 'src');
    const script = `
      import { GitHub } from '${src}/github/api.ts';
      import { layoutOf } from '${src}/layout.ts';
      import { newMemory, readRepo } from '${src}/poller/read.ts';
      import { openStore } from '${src}/state/store.ts';
      const layout = layoutOf(${JSON.stringify(at.layout.home)});
      await readRepo({ repo: '${REPO}', gitHub: new GitHub({ repo: '${REPO}', tokens: async () => '${TOKEN}', address: '${at.gitHub.address}' }), store: openStore(layout), layout,
        who: { developer: ${at.reader.who.developer}, people: new Set() }, labels: ${JSON.stringify(BOTH)}, memory: newMemory(), say: () => {} });
      console.log('not killed');`;
    const child = Bun.spawn([process.execPath, '--no-env-file', '-e', script], { cwd: '/', env: {}, stdout: 'pipe', stderr: 'ignore' });
    let calls = 0;
    at.gitHub.intercept = request => {
      if (!request.url.includes('/issues/comments?')) return undefined;
      // The first page is answered and recorded; the process is killed when it asks for the next.
      if (++calls === 2) child.kill('SIGKILL');
      return calls >= 2 ? new Response('', { status: 502 }) : undefined;
    };
    expect(await child.exited).not.toBe(0);
    expect(await new Response(child.stdout).text()).toBe('');
    at.reader.store = openStore(at.layout);
    const comments = () => eventsOf(at.reader.store, ref).filter(({ kind }) => kind === 'comment');
    expect(comments()).toHaveLength(100);
    const position = feedOf(at.reader.store, REPO, 'comments')!.position;
    const asked: string[] = [];
    at.gitHub.intercept = request => void asked.push(request.url);
    expect(await at.pass()).toHaveLength(130);
    expect(comments()).toHaveLength(230);
    // On from the end of the first page, a second before it.
    const since = new URL(asked.find(url => url.includes('/issues/comments?'))!).searchParams.get('since')!;
    expect(Date.parse(position) - Date.parse(since)).toBe(1000);
  });

  test('a pass that fails between two pages of events records none of them, and the next pass records each once', async () => {
    const at = await place();
    const busy = at.gitHub.act.issue({});
    for (let i = 0; i < 150; i++) at.gitHub.act.label(busy.number, `noise-${i % 3}`, 'bob');
    const issue = at.gitHub.act.issue({});
    at.gitHub.act.label(issue.number, 'wozka', 'ana');
    at.gitHub.act.assign(issue.number, 'ana', 'ana');
    for (let i = 0; i < 150; i++) at.gitHub.act.label(busy.number, `noise-${i % 3}`, 'bob');
    const position = feedOf(at.store, REPO, 'events')!.position;
    at.gitHub.intercept = request => (request.url.includes('/issues/events?') && request.url.includes('page=3') ? new Response('', { status: 502 }) : undefined);
    expect(at.pass()).rejects.toThrow();
    await Bun.sleep(50);
    expect(feedOf(at.store, REPO, 'events')!.position).toBe(position);
    expect(newEvents(at.store)).toEqual([]);
    at.gitHub.intercept = undefined;
    expect(await at.kinds()).toEqual([`triggered #${issue.number} by ana`]);
  });

  test('a ticket labelled before the first pass is not triggered until the label is added again', async () => {
    const gitHub = await standInGitHub();
    open.push(gitHub);
    const issue = gitHub.act.issue({});
    gitHub.act.label(issue.number, 'wozka', 'ana');
    gitHub.act.assign(issue.number, 'ana', 'ana');
    const layout = layoutOf(tempDir());
    const store = openStore(layout);
    const reader: RepoReader = {
      repo: REPO, gitHub: new GitHub({ repo: REPO, tokens: async () => TOKEN, address: gitHub.address }), store, layout,
      who: { developer: gitHub.people.get('ana')!.id, people: new Set() }, labels: BOTH, memory: newMemory(), say: () => {},
    };
    expect(await readRepo(reader)).toEqual([]);
    expect(await readRepo(reader)).toEqual([]);
    gitHub.act.unlabel(issue.number, 'wozka', 'ana');
    gitHub.act.label(issue.number, 'wozka', 'ana');
    expect((await readRepo(reader)).map(({ kind }) => kind)).toEqual(['triggered']);
  });

  test('what happened while nothing was read is read at the next start', async () => {
    const at = await place();
    const issue = at.gitHub.act.issue({});
    at.gitHub.act.label(issue.number, 'wozka', 'ana');
    at.gitHub.act.assign(issue.number, 'ana', 'ana');
    at.reader.memory = newMemory();
    expect(await at.kinds()).toEqual([`triggered #${issue.number} by ana`]);
  });

  test('were GitHub to list the events oldest first, the newest are still read', async () => {
    const at = await place();
    at.gitHub.oldestFirst = true;
    const busy = at.gitHub.act.issue({});
    for (let i = 0; i < 250; i++) at.gitHub.act.label(busy.number, `noise-${i % 3}`, 'bob');
    const issue = at.gitHub.act.issue({});
    at.gitHub.act.label(issue.number, 'wozka', 'ana');
    at.gitHub.act.assign(issue.number, 'ana', 'ana');
    expect(await at.kinds()).toEqual([`triggered #${issue.number} by ana`]);
    at.gitHub.act.comment(issue.number, 'Go', 'ana');
    at.gitHub.act.close(issue.number, 'bob');
    expect(await at.kinds()).toEqual([`ticket-closed #${issue.number} by bob`, `comment #${issue.number} by ana`]);
    expect(at.said).toEqual([]);
  });

  test('more than one pass reads: what was read is recorded, and since when events may be missing is said', async () => {
    const at = await place();
    const busy = at.gitHub.act.issue({});
    for (let i = 0; i < MAX_PAGES * 100 + 5; i++) at.gitHub.act.label(busy.number, `noise-${i % 3}`, 'bob');
    const issue = at.gitHub.act.issue({});
    at.gitHub.act.label(issue.number, 'wozka', 'ana');
    at.gitHub.act.assign(issue.number, 'ana', 'ana');
    expect(await at.kinds()).toEqual([`triggered #${issue.number} by ana`]);
    expect(at.said.join('\n')).toContain('may be missing');
  });
});

describe('few calls, and GitHub\'s limits', () => {
  test('a pass without news is answered with not modified', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    await at.pullOf(ref);
    at.gitHub.act.comment(Number(ref.key), 'Yes', 'ana');
    await at.pass();
    await at.pass();
    at.gitHub.answered.length = 0;
    await at.pass();
    expect(at.gitHub.answered.length).toBeGreaterThanOrEqual(3);
    expect(at.gitHub.answered.filter(line => !line.startsWith('304 '))).toEqual([]);
  });

  test('a list is not read again before the time GitHub asks for', async () => {
    const at = await place();
    at.gitHub.pollInterval = 60;
    await at.pass();
    at.gitHub.requests.length = 0;
    await at.pass();
    expect(at.gitHub.requests).toEqual([]);
    at.advance(61_000);
    await at.pass();
    expect(at.gitHub.requests.some(request => request.endsWith('/issues/events'))).toBe(true);
  });

  test('the record at a comment adds one call, for the issue\'s events, who added its labels', async () => {
    const at = await place();
    const { ref } = await at.ticket();
    at.gitHub.requests.length = 0;
    at.gitHub.act.comment(Number(ref.key), 'Yes', 'ana');
    await at.pass();
    expect(at.gitHub.requests.filter(request => request.endsWith(`/issues/${ref.key}/events`))).toHaveLength(1);
  });

  test('where reading stopped is kept per list', async () => {
    const at = await place();
    await at.ticket();
    expect(Number(feedOf(at.store, REPO, 'events')?.position)).toBeGreaterThan(9000);
    expect(feedOf(at.store, REPO, 'comments')?.position).toMatch(/^2026-/);
  });
});
