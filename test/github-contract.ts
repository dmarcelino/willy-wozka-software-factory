// What the factory takes for granted about GitHub. `github-api.test.ts` tries it with the stand-in, and `github/contract.test.ts` with GitHub itself.
import { expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { commentFingerprint, developerPoster, GitHub, type GitHubError, type TextEdits } from '../src/github/api.ts';
import { appClient, type AppOptions, findApp, signedToken } from '../src/github/app.ts';
import type { AppKeys } from '../src/github/app-key.ts';
import { readCi } from '../src/github/ci.ts';
import { headOf, issueEventOf, issueOf, pullAsIssueOf } from '../src/poller/items.ts';
import type { Tokens } from '../src/github/token.ts';
import { Git, initRepo } from '../src/git.ts';
import { Outgoing } from '../src/outgoing/text.ts';
import { Clone, type CloneOptions } from '../src/worktree/clone.ts';
import { AUTHOR } from './git-repos.ts';
import { layoutOf } from '../src/layout.ts';
import { tempDir } from './helpers.ts';

export interface GitHubPlace {
  repo: string;
  tokens: Tokens;
  url: string;
  /** The server of the API. Undefined for GitHub itself. */
  address?: string | undefined;
  protocol?: 'http';
  /** Removes the branches that a test made, with their pull requests. Throws with the name of what is left. */
  clean: (branches: readonly string[]) => Promise<void>;
  /** What the owner of the token does on issues, for the facts about the poller's lists. */
  acts: IssueActs;
}

/** Actions of the owner of the token. On GitHub they are calls that the factory itself never makes. */
export interface IssueActs {
  issue(title: string): Promise<number>;
  label(number: number, label: string): Promise<void>;
  assign(number: number, login: string): Promise<void>;
  comment(number: number, body: string): Promise<number>;
  edit(commentId: number, body: string): Promise<void>;
  /** Changes the title or the text of an issue or a pull request. */
  editText(number: number, fields: { title?: string; body?: string }): Promise<void>;
  /** Closes the issue, which is all a token can do to remove it. */
  close(number: number): Promise<void>;
  /** A review of the owner's own pull request, with one comment on a line: its id and that of the comment. */
  review(number: number, comment: { path: string; line: number; body: string }): Promise<{ review: number; comment: number }>;
  /** Marks a draft pull request ready for review, as a person does on GitHub's page. */
  ready(number: number): Promise<void>;
  /** Converts a pull request to a draft. */
  draft(number: number): Promise<void>;
}

/** A call of the factory's own git on a repo with one new commit on the default branch of the place. */
export async function cloned({ url, repo, tokens, protocol }: GitHubPlace) {
  const dir = tempDir();
  const clone = `${dir}/clone.git`;
  await initRepo(clone, { bare: true });
  const git = new Git(clone, { protocol, signIn: { url, token: () => tokens(repo) } });
  const said = await git.text(['ls-remote', '--symref', url, 'HEAD'], { network: true });
  const main = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(said)![1]!;
  await git.text(['fetch', '--quiet', '--no-tags', url, `+refs/heads/${main}:refs/heads/start`], { network: true });
  const commit = async (parent: string, message: string) => (await git.text(['commit-tree', `${parent}^{tree}`, '-p', parent, '-m', message], { author: AUTHOR })).trim();
  /** A commit that adds one file at the top, for a review to comment on. */
  const withFile = async (parent: string, file: string, content: string) => {
    let blob = '';
    await git.feed(['hash-object', '-w', '--stdin'], content, chunk => void (blob += chunk.toString()));
    const entries = (await git.text(['ls-tree', `${parent}^{tree}`])).split('\n').filter(line => line !== '' && !line.endsWith(`\t${file}`));
    let tree = '';
    await git.feed(['mktree'], [...entries, `100644 blob ${blob.trim()}\t${file}`].join('\n') + '\n', chunk => void (tree += chunk.toString()));
    return (await git.text(['commit-tree', tree.trim(), '-p', parent, '-m', `Add ${file}`], { author: AUTHOR })).trim();
  };
  return { git, main, commit, withFile, push: (commit: string, branch: string) => git.run(['push', '--porcelain', url, `${commit}:refs/heads/${branch}`], { network: true, accept: [0, 1] }) };
}

/** The factory's clone of the place's repo, from its server. */
const cloneOptions = ({ url, protocol, tokens }: GitHubPlace): CloneOptions => ({ remote: () => ({ url, lfsUrl: `${url}/info/lfs`, ...(protocol !== undefined && { protocol }) }), tokens });

/** Fetches one commit by its id alone, into a repo that has nothing yet: the exit code of git, and whether the commit came. */
async function fetchedById({ url, repo, tokens, protocol }: GitHubPlace, commit: string): Promise<{ code: number | null; fetched: boolean }> {
  const dir = `${tempDir()}/empty.git`;
  await initRepo(dir, { bare: true });
  const git = new Git(dir, { protocol, signIn: { url, token: () => tokens(repo) } });
  const { code } = await git.run(['fetch', '--quiet', '--no-tags', url, `${commit}:refs/fetched`], { network: true, accept: [0, 1, 128] });
  return { code, fetched: (await git.run(['cat-file', '-e', `${commit}^{commit}`], { accept: [0, 1, 128] })).code === 0 };
}

/** Reads a list until `found` says it has what it waits for. GitHub can show an action a few seconds late. */
async function waitForList(gitHub: GitHub, path: string, found: (items: Record<string, any>[]) => boolean): Promise<Record<string, any>[]> {
  const until = Date.now() + 60_000;
  for (;;) {
    const listed = await gitHub.list(path, { pages: 1 });
    const items = (listed.modified ? listed.items : []) as Record<string, any>[];
    if (found(items) || Date.now() > until) return items;
    await Bun.sleep(2000);
  }
}

export function describeGitHub(place: () => GitHubPlace): void {
  const gitHub = () => {
    const { repo, tokens, address } = place();
    return new GitHub({ repo, tokens, address });
  };
  const poster = () => {
    const { repo, tokens, address } = place();
    return developerPoster({ repo, tokens, address });
  };
  /** Does `work` with a branch of its own, and cleans up, also after a failure. */
  const withBranch = async (work: (branch: string) => Promise<void>) => {
    const branch = `wozka/contract-${randomBytes(4).toString('hex')}`;
    try {
      await work(branch);
    } finally {
      await place().clean([branch]);
    }
  };
  const refusal = (call: Promise<unknown>) => call.then(() => undefined, (error: GitHubError) => error);

  test('GET of the repo and of its administration settings: the token passes the check', async () => {
    await gitHub().checkToken();
  });

  test('git: a push of a new branch, of a later commit, and one that is no fast-forward', () => withBranch(async branch => {
    const { commit, push } = await cloned(place());
    const [one, other] = [await commit('start', 'one'), await commit('start', 'other')];
    expect((await push(one, branch)).stdout).toContain('[new branch]');
    expect((await push(one, branch)).stdout).toContain('[up to date]');
    const refused = await push(other, branch);
    expect(refused.code).toBe(1);
    expect(refused.stdout).toMatch(/^!\t\S+\t\[rejected\] \((?:fetch first|non-fast-forward)\)$/m);
    expect((await push(await commit(one, 'two'), branch)).code).toBe(0);
  }));

  test('POST and GET /pulls: a pull request is found by its branch, and there is no second one', () => withBranch(async branch => {
    const { main, commit, push } = await cloned(place());
    const wanted = { branch, base: main, title: Outgoing.title('Contract'), text: Outgoing.comment('For a test.', place().repo), draft: true };
    expect(await gitHub().openPullRequest(branch, main)).toBeUndefined();
    expect(await refusal(gitHub().createPullRequest(wanted))).toMatchObject({ status: 422, refused: true });
    await push(await commit('start', 'one'), branch);
    const made = await gitHub().createPullRequest(wanted);
    // The same pull request; the time is GitHub's of each answer, which can be a second later.
    expect(await gitHub().openPullRequest(branch, main)).toEqual({ ...made, answeredAt: expect.any(String) });
    expect(await gitHub().openPullRequest(`${branch}-x`, main)).toBeUndefined();
    const again = await refusal(gitHub().createPullRequest(wanted));
    expect(again).toMatchObject({ status: 422 });
    expect(again!.message).toContain('already exists');
    expect(await poster().comment(made.number, Outgoing.comment('A comment for a test.', place().repo))).toMatch(/^comment-\d+$/);
  }));

  test('a draft marked ready and converted back: the events ready_for_review and convert_to_draft', () => withBranch(async branch => {
    const { main, withFile, push } = await cloned(place());
    await push(await withFile('start', 'contract.txt', 'one\ntwo\n'), branch);
    const made = await gitHub().createPullRequest({ branch, base: main, title: Outgoing.title('Contract: ready'), text: Outgoing.comment('For a test.', place().repo), draft: true });
    await place().acts.ready(made.number);
    await place().acts.draft(made.number);
    const items = await waitForList(gitHub(), `/issues/${made.number}/events?per_page=100`, items => items.some(item => item.event === 'convert_to_draft'));
    expect(items.map(({ event }) => event).filter(event => event === 'ready_for_review' || event === 'convert_to_draft')).toEqual(['ready_for_review', 'convert_to_draft']);
    // The repo's list names the pull request, as the poller reads it.
    const repo = await waitForList(gitHub(), '/issues/events?per_page=100', items => items.some(item => item.issue?.number === made.number && item.event === 'ready_for_review'));
    expect(repo.find(item => item.issue?.number === made.number && item.event === 'ready_for_review')?.issue?.pull_request).toBeDefined();
  }));

  test('a reply in a review comment\'s thread: its id, a review of its own by the owner of the token, and the thread it names', () => withBranch(async branch => {
    const { main, withFile, push } = await cloned(place());
    await push(await withFile('start', 'contract.txt', 'one\ntwo\n'), branch);
    const made = await gitHub().createPullRequest({ branch, base: main, title: Outgoing.title('Contract: a reply'), text: Outgoing.comment('For a test.', place().repo), draft: false });
    const asked = await place().acts.review(made.number, { path: 'contract.txt', line: 1, body: 'Why one?' });
    const owner = await gitHub().tokenOwner();
    const reply = await poster().reply(made.number, asked.comment, Outgoing.comment('Because it comes first.', place().repo));
    expect(reply.id).toMatch(/^review-comment-[1-9]\d*$/);
    expect(reply.review).toMatch(/^review-[1-9]\d*$/);
    const reviewId = Number(reply.review!.slice('review-'.length));
    expect(reviewId).not.toBe(asked.review);
    const reviews = await waitForList(gitHub(), `/pulls/${made.number}/reviews?per_page=100`, items => items.some(item => item.id === reviewId));
    expect(reviews.find(item => item.id === reviewId)).toMatchObject({ user: { id: owner.id }, state: 'COMMENTED' });
    const comments = await waitForList(gitHub(), `/pulls/${made.number}/comments?per_page=100`, items => items.some(item => `review-comment-${item.id}` === reply.id));
    expect(comments.find(item => `review-comment-${item.id}` === reply.id)).toMatchObject({
      in_reply_to_id: asked.comment, pull_request_review_id: reviewId, path: 'contract.txt', user: { id: owner.id }, body: 'Because it comes first.',
    });
    expect(comments.find(item => item.id === asked.comment)).toMatchObject({ pull_request_review_id: asked.review, path: 'contract.txt' });
    expect(comments.find(item => item.id === asked.comment)?.in_reply_to_id).toBeUndefined();
    // A comment that is not on this pull request.
    expect(await refusal(poster().reply(made.number, 1, Outgoing.comment('Nothing.', place().repo)))).toMatchObject({ status: 404 });
  }));

  test('PATCH /pulls and DELETE /git/refs: closed, closed again, and a branch deleted, then gone', () => withBranch(async branch => {
    const { main, withFile, push } = await cloned(place());
    await push(await withFile('start', 'contract.txt', 'one\n'), branch);
    const made = await gitHub().createPullRequest({ branch, base: main, title: Outgoing.title('Contract: closed'), text: Outgoing.comment('For a test.', place().repo), draft: false });
    expect(await gitHub().closePullRequest(made.number)).toBe('closed');
    expect(await gitHub().closePullRequest(made.number)).toBe('closed');
    expect(await gitHub().openPullRequest(branch, main)).toBeUndefined();
    expect(await gitHub().deleteBranch(branch)).toEqual({ result: 'deleted' });
    expect(await gitHub().deleteBranch(branch)).toEqual({ result: 'gone' });
    expect(await gitHub().deleteBranch(`${branch}-never-made`)).toEqual({ result: 'gone' });
  }));

  test('PATCH /issues: an issue is closed as completed, one that is closed already stays as it is, and a pull request is refused', async () => {
    const number = await place().acts.issue('Contract: closed as completed');
    expect(await gitHub().issue(number)).toMatchObject({ state: 'open' });
    expect(await gitHub().closeIssue(number)).toBe('closed');
    const closed = await gitHub().issue(number);
    expect(closed).toMatchObject({ state: 'closed', state_reason: 'completed' });
    expect(await gitHub().closeIssue(number)).toBe('already');
    expect((await gitHub().issue(number)).updated_at).toBe(closed.updated_at);
    // The poller reads it as a close of the issue.
    const events = await waitForList(gitHub(), '/issues/events?per_page=100', items => items.some(item => item.issue?.number === number && item.event === 'closed'));
    expect(events.filter(item => item.issue?.number === number && item.event === 'closed')).toHaveLength(1);
    await withBranch(async branch => {
      const { main, withFile, push } = await cloned(place());
      await push(await withFile('start', 'contract.txt', 'one\n'), branch);
      const made = await gitHub().createPullRequest({ branch, base: main, title: Outgoing.title('Contract: no issue'), text: Outgoing.comment('For a test.', place().repo), draft: true });
      expect((await refusal(gitHub().closeIssue(made.number)))!.message).toContain('is a pull request and no issue');
      expect(await gitHub().pullRequest(made.number)).toMatchObject({ state: 'open' });
    });
  });

  // A story's spec pull request: change story-and-spec-pr, design decisions 3 to 5.
  test('a draft from a second branch of commits the first never had: found by that branch, labelled and commented as approved with the head the poller reads, then closed', async () => {
    const branch = `wozka/contract-${randomBytes(4).toString('hex')}`;
    const spec = `${branch}-spec`;
    try {
      const { main, withFile, commit, push } = await cloned(place());
      const one = await withFile('start', 'contract.txt', 'one\n');
      // Only the second branch gets the commits; the first is never pushed.
      expect((await push(one, spec)).stdout).toContain('[new branch]');
      const made = await gitHub().createPullRequest({ branch: spec, base: main, title: Outgoing.title('Contract: spec'), text: Outgoing.comment('For a test.', place().repo), draft: true });
      expect(await gitHub().openPullRequest(spec, main)).toEqual({ ...made, answeredAt: expect.any(String) });
      expect(await gitHub().openPullRequest(branch, main)).toBeUndefined();
      const read = await gitHub().pullRequest(made.number);
      expect(read).toMatchObject({ draft: true, state: 'open', head: { ref: spec, sha: one } });

      await place().acts.label(made.number, 'wozka-contract');
      const approved = await place().acts.comment(made.number, 'approved');
      const events = await waitForList(gitHub(), '/issues/events?per_page=100', items => items.some(item => item.issue?.number === made.number && item.event === 'labeled'));
      expect(events.find(item => item.issue?.number === made.number && item.event === 'labeled')).toMatchObject({ label: { name: 'wozka-contract' }, issue: { pull_request: expect.anything() } });
      const comments = await waitForList(gitHub(), `/issues/${made.number}/comments?per_page=100`, items => items.some(item => item.id === approved));
      expect(comments.find(item => item.id === approved)).toMatchObject({ body: 'approved' });
      // The poller reads the head when it reads the approval: a commit pushed before that is what it names.
      const two = await commit(one, 'two');
      expect((await push(two, spec)).code).toBe(0);
      let head = '';
      for (const until = Date.now() + 60_000; head !== two && Date.now() < until; await Bun.sleep(1000)) head = headOf(await gitHub().pullRequest(made.number));
      expect(head).toBe(two);

      expect(await gitHub().closePullRequest(made.number)).toBe('closed');
      expect(await gitHub().pullRequest(made.number)).toMatchObject({ state: 'closed', merged: false, draft: true });
      expect(await gitHub().openPullRequest(spec, main)).toBeUndefined();
    } finally {
      await place().clean([spec, branch]);
    }
  });

  // A developer's spec: the commit recorded with its trigger is fetched by its id when its branch moved on. Design decision 2 of developer-spec.
  test('git: a commit fetched by its id alone, after its branch moved on and after a force push left nothing leading to it; one never pushed is not there', () => withBranch(async branch => {
    const { commit, push, git } = await cloned(place());
    const one = await commit('start', 'one');
    const two = await commit(one, 'two');
    const never = await commit('start', 'never pushed');
    expect((await push(one, branch)).code).toBe(0);
    expect((await push(two, branch)).code).toBe(0);
    // The branch moved on with a fast-forward: the commit is still in its history.
    expect(await fetchedById(place(), one)).toEqual({ code: 0, fetched: true });
    // A force push: nothing on the server leads to either commit any more. Both still come, as long as the server keeps them.
    const forced = await git.run(['push', '--porcelain', '--force', place().url, `${await commit('start', 'other')}:refs/heads/${branch}`], { network: true, accept: [0, 1] });
    expect(forced.stdout).toContain('(forced update)');
    expect(await fetchedById(place(), two)).toEqual({ code: 0, fetched: true });
    expect(await fetchedById(place(), one)).toEqual({ code: 0, fetched: true });
    // A commit the server never had: git fails, and says so.
    expect(await fetchedById(place(), never)).toEqual({ code: 128, fetched: false });

    // The same with the factory's own clone, which tries the branch first.
    const fetch = async (wanted: string) => await Clone.use(layoutOf(tempDir()), place().repo, cloneOptions(place()), async clone => {
      await clone.fetchCommit(`refs/heads/${branch}`, wanted);
      return (await clone.git.text(['rev-parse', `refs/wozka/commits/${wanted}^{commit}`])).trim();
    });
    expect(await fetch(two)).toBe(two);
    expect(await fetch(never).catch((error: Error) => error.message)).toBe(`Commit ${never} is no longer on GitHub: its branch moved on and nothing leads to it any more. Nothing was made from it.`);
  }));

  test('a trigger label on a pull request: the repo\'s list names its issue, and the pull request, read in the place of the issue, gives what the trigger rule reads and the head at that read', () => withBranch(async branch => {
    const { main, withFile, commit, push, git } = await cloned(place());
    const one = await withFile('start', 'contract.txt', 'one\n');
    expect((await push(one, branch)).code).toBe(0);
    const made = await gitHub().createPullRequest({ branch, base: main, title: Outgoing.title('Contract: a trigger'), text: Outgoing.comment('For a test.', place().repo), draft: true });
    const owner = await gitHub().tokenOwner();
    await place().acts.label(made.number, 'wozka-contract');
    await place().acts.assign(made.number, owner.login);
    // A commit pushed after the label, before the poller reads: the head it reads is this one.
    const two = await commit(one, 'two');
    expect((await push(two, branch)).code).toBe(0);
    const ofPull = (item: Record<string, any>) => item.issue?.number === made.number && item.event === 'labeled';
    const events = await waitForList(gitHub(), '/issues/events?per_page=100', items => items.some(ofPull));
    const labelled = issueEventOf(events.find(ofPull));
    expect(labelled).toMatchObject({ number: made.number, isPull: true, label: 'wozka-contract', actor: { id: owner.id } });
    const issue = issueOf(await gitHub().issue(made.number));
    expect(issue).toMatchObject({ id: labelled.issueId, isPull: true, labels: ['wozka-contract'], assignees: [owner.id] });
    let pull: Record<string, unknown> = {};
    for (const until = Date.now() + 60_000; headOf((pull = await gitHub().pullRequest(made.number))) !== two && Date.now() < until; ) await Bun.sleep(1000);
    expect(headOf(pull)).toBe(two);
    // The pull request's own id is another than its issue's, so the issue's comes from the event.
    expect(pull.id).not.toBe(issue.id);
    expect(pullAsIssueOf(pull, labelled.issueId)).toEqual({ ...issue, updatedAt: expect.any(String) });

    // Someone force pushes to the pull request: the head recorded with the trigger is still fetched, by its id.
    expect((await git.run(['push', '--porcelain', '--force', place().url, `${await commit('start', 'other')}:refs/heads/${branch}`], { network: true, accept: [0, 1] })).stdout).toContain('(forced update)');
    expect(await Clone.use(layoutOf(tempDir()), place().repo, cloneOptions(place()), async clone => {
      await clone.fetchCommit(`refs/heads/${branch}`, two);
      return (await clone.git.text(['rev-parse', `refs/wozka/commits/${two}^{commit}`])).trim();
    })).toBe(two);
  }));

  // What `wozka watch` reads to see what CI gives to code that nobody read: src/ci/read.ts.
  test('the default branch, its root with a tag, a folder that is not there, and a file by its hash', async () => {
    const { git, main } = await cloned(place());
    expect(await gitHub().defaultBranch()).toBe(main);
    const root = await gitHub().folder('', main);
    if (!root.modified || !Array.isArray(root.entries)) throw new Error('The root was not read');
    const listed = (await git.text(['ls-tree', '-z', 'start'])).split('\0').filter(line => line !== '').map(line => /^(\d+) \S+ (\S+)\t(.*)$/s.exec(line)!.slice(1));
    expect(root.entries.map(({ name, sha }) => `${name} ${sha}`).sort()).toEqual(listed.map(([, sha, name]) => `${name} ${sha}`).sort());
    expect(await gitHub().folder('', main, root.etag)).toEqual({ modified: false });
    expect(await gitHub().folder('no-such-folder/inside', main)).toMatchObject({ modified: true, entries: 'none' });
    const file = root.entries.find(({ type, size }) => type === 'file' && size > 0 && size < 100_000)!;
    expect(await gitHub().folder(file.name, main)).toMatchObject({ modified: true, entries: 'other' });
    expect(await gitHub().fileText(file.sha)).toBe(await git.text(['cat-file', 'blob', file.sha]));
  });

  test('an environment that is not there, or that the token may not see: hidden', async () => {
    expect(await gitHub().environmentWaits('wozka contract/none')).toBe('hidden');
  });

  test('GET /user, /users and the rights: the owner of the token is found by login with the same id', async () => {
    const owner = await gitHub().tokenOwner();
    expect(owner.bot).toBe(false);
    expect(await gitHub().account(owner.login)).toEqual(owner);
    expect(['admin', 'write']).toContain(await gitHub().rightsOf(owner.login));
  });

  test('GET /users of a bot: GitHub marks it as one', async () => {
    expect(await gitHub().account('dependabot[bot]')).toMatchObject({ login: 'dependabot[bot]', bot: true });
  });

  test('GET /issues/events: newest first, ids that grow, and who labelled and who assigned; the list of one issue does not name it', async () => {
    const { acts } = place();
    const owner = await gitHub().tokenOwner();
    const number = await acts.issue('Contract: events');
    try {
      await acts.label(number, 'wozka-contract');
      await acts.assign(number, owner.login);
      const items = await waitForList(gitHub(), '/issues/events?per_page=100', items => items.filter(item => item.issue?.number === number).length >= 2);
      const ids = items.map(({ id }) => id as number);
      expect(ids).toEqual([...ids].sort((a, b) => b - a));
      const ours = items.filter(item => item.issue?.number === number);
      expect(ours.map(({ event }) => event)).toEqual(['assigned', 'labeled']);
      const [assigned, labeled] = ours as [Record<string, any>, Record<string, any>];
      expect(labeled).toMatchObject({ actor: { id: owner.id }, label: { name: 'wozka-contract' } });
      expect(assigned).toMatchObject({ actor: { id: owner.id }, assignee: { id: owner.id } });
      // Where both are there, they name the same person.
      if (assigned.assigner != null) expect(assigned.assigner.id).toBe(assigned.actor.id);
      expect(typeof assigned.issue.id).toBe('number');
      // The list of the issue itself has the same events, but they do not name their issue.
      const own = await waitForList(gitHub(), `/issues/${number}/events?per_page=100`, items => items.length >= 2);
      expect(own.map(({ id, event }) => [id, event])).toEqual(expect.arrayContaining([[labeled.id, 'labeled'], [assigned.id, 'assigned']]));
      expect(own.filter(item => 'issue' in item)).toEqual([]);
      const first = await gitHub().list('/issues/events?per_page=100', { pages: 1 });
      if (!first.modified) throw new Error('A first call is never "not modified"');
      expect(await gitHub().list('/issues/events?per_page=100', { pages: 1, etag: first.etag })).toMatchObject({ modified: false });
      // A next page is followed where GitHub names it: for this list, by the repo's id.
      const two = await gitHub().list('/issues/events?per_page=1', { pages: 2 });
      expect(two.modified && two.items.length).toBe(2);
    } finally {
      await acts.close(number);
    }
  });

  test('POST and GET: a comment comes back with its fingerprint, from the owner of the token', async () => {
    const { acts, repo } = place();
    const number = await acts.issue('Contract: a comment of the factory');
    try {
      // Windows line breaks and white space at the ends of lines, which the factory cleans before it sends, and the
      // zero-width space that it puts into a mention, which it sends.
      const text = Outgoing.comment('Which colour, @ana?  \r\nBlue or green.\r\n\r\n  \n', repo);
      expect(text.text).toBe('Which colour, @\u200Bana?\nBlue or green.');
      const id = await poster().comment(number, text);
      const items = await waitForList(gitHub(), `/issues/${number}/comments?per_page=100`, items => items.some(item => `comment-${item.id}` === id));
      const back = items.find(item => `comment-${item.id}` === id)!;
      expect(commentFingerprint(String(back.body))).toBe(commentFingerprint(text.text));
      expect(String(back.body)).toContain('@\u200Bana');
      expect(back.user.id).toBe((await gitHub().tokenOwner()).id);
    } finally {
      await acts.close(number);
    }
  });

  test('GET /issues/comments with since: what was updated after it, in the order of the update', async () => {
    const { acts } = place();
    const number = await acts.issue('Contract: comments');
    try {
      const one = await acts.comment(number, 'One');
      const two = await acts.comment(number, 'Two');
      await acts.edit(one, 'One, edited');
      const issue = await gitHub().issue(number);
      const since = String(issue.created_at);
      const items = await waitForList(gitHub(), `/issues/comments?since=${since}&sort=updated&direction=asc&per_page=100`, items => items.some(item => item.id === one && item.body === 'One, edited'));
      const ours = items.filter(item => item.id === one || item.id === two);
      expect(ours.map(({ id }) => id)).toEqual([two, one]);
      expect(ours[1]).toMatchObject({ body: 'One, edited', user: { id: (await gitHub().tokenOwner()).id } });
      expect(ours[1]!.updated_at >= ours[1]!.created_at).toBe(true);
      for (const item of items) expect(item.updated_at >= since).toBe(true);
    } finally {
      await acts.close(number);
    }
  });

  describeEdits(place, gitHub, withBranch);
}

/** Asks who edited a text until `found` says it has what it waits for. GitHub can show an edit a few seconds late. */
async function waitForEdits(gitHub: GitHub, number: number, found: (edits: TextEdits) => boolean): Promise<TextEdits> {
  for (const until = Date.now() + 60_000; ; await Bun.sleep(2000)) {
    const edits = await gitHub.textEdits(number);
    if (edits === undefined) throw new Error('GitHub does not show this token who edited a text');
    if (found(edits) || Date.now() > until) return edits;
  }
}

/** Who edited a text, for the first record of a ticket. */
function describeEdits(place: () => GitHubPlace, gitHub: () => GitHub, withBranch: (work: (branch: string) => Promise<void>) => Promise<void>): void {
  /** GitHub gives times to the second, and the stand-in's clock moves by itself. */
  const nextSecond = () => (place().address === undefined ? Bun.sleep(1500) : undefined);
  const eventsOf = async (number: number, found: (items: Record<string, any>[]) => boolean) => await waitForList(gitHub(), `/issues/${number}/events?per_page=100`, found);

  test('GraphQL TextEdits of an issue: none at first, then who edited and when, newest first and without the created text; a change of the title is the event renamed', async () => {
    const { acts } = place();
    const owner = await gitHub().tokenOwner();
    const number = await acts.issue('Contract: edits');
    try {
      expect(await gitHub().textEdits(number)).toEqual({ edits: [], more: false });
      const { created_at: created } = await gitHub().issue(number);
      await nextSecond();
      await acts.editText(number, { body: 'Edited once.' });
      await nextSecond();
      await acts.editText(number, { body: 'Edited twice.' });
      await nextSecond();
      await acts.editText(number, { title: 'Contract: edits, renamed' });
      const { edits, more } = await waitForEdits(gitHub(), number, ({ edits }) => edits.length >= 2);
      expect(more).toBe(false);
      expect(edits.map(({ by }) => by)).toEqual([{ id: owner.id, login: owner.login, bot: false }, { id: owner.id, login: owner.login, bot: false }]);
      expect(edits[0]!.at > edits[1]!.at).toBe(true);
      expect(edits[1]!.at > String(created)).toBe(true);
      const renamed = (await eventsOf(number, items => items.some(({ event }) => event === 'renamed'))).filter(({ event }) => event === 'renamed');
      expect(renamed).toHaveLength(1);
      expect(renamed[0]).toMatchObject({ actor: { id: owner.id } });
      expect(renamed[0]!.created_at > edits[0]!.at).toBe(true);
      // Both count as a change of the issue.
      expect(String((await gitHub().issue(number)).updated_at) >= renamed[0]!.created_at).toBe(true);
    } finally {
      await acts.close(number);
    }
  });

  test('GraphQL TextEdits of a pull request: as of an issue', () => withBranch(async branch => {
    const { main, commit, push } = await cloned(place());
    await push(await commit('start', 'edits'), branch);
    const { number } = await gitHub().createPullRequest({ branch, base: main, title: Outgoing.title('Contract: edits'), text: Outgoing.comment('For a test.', place().repo), draft: true });
    expect(await gitHub().textEdits(number)).toEqual({ edits: [], more: false });
    await nextSecond();
    await place().acts.editText(number, { body: 'Edited.' });
    const { edits } = await waitForEdits(gitHub(), number, ({ edits }) => edits.length > 0);
    expect(edits.map(({ by }) => by?.id)).toEqual([(await gitHub().tokenOwner()).id]);
    await nextSecond();
    await place().acts.editText(number, { title: 'Contract: edits, renamed' });
    expect((await eventsOf(number, items => items.some(({ event }) => event === 'renamed'))).some(({ event, actor }) => event === 'renamed' && actor.id === edits[0]!.by!.id)).toBe(true);
  }));

  test('GET /issues after a comment and after a label: the time of the last change is that of the comment, and of the label', async () => {
    const { acts } = place();
    const number = await acts.issue('Contract: times');
    try {
      for (const body of ['One', 'Two', 'Three']) {
        await nextSecond();
        const id = await acts.comment(number, body);
        const comments = await waitForList(gitHub(), `/issues/${number}/comments?per_page=100`, items => items.some(item => item.id === id));
        expect((await gitHub().issue(number)).updated_at).toBe(comments.find(item => item.id === id)!.created_at);
      }
      await nextSecond();
      await acts.label(number, 'wozka-contract');
      const labeled = (await eventsOf(number, items => items.some(({ event }) => event === 'labeled'))).find(({ event }) => event === 'labeled')!;
      expect((await gitHub().issue(number)).updated_at).toBe(labeled.created_at);
    } finally {
      await acts.close(number);
    }
  });
}

/** Another account than the owner of the token, which may change issues of the repo. */
export interface OtherPlace extends GitHubPlace {
  other: { editText: IssueActs['editText']; id: () => Promise<number> };
}

export function describeGitHubEditsOfOthers(place: () => OtherPlace): void {
  test('GraphQL TextEdits and the event renamed name the other account that edited, also behind a later edit by the owner of the token', async () => {
    const { acts, other, repo, tokens, address } = place();
    const gitHub = new GitHub({ repo, tokens, address });
    const [owner, theirs] = [(await gitHub.tokenOwner()).id, await other.id()];
    const number = await acts.issue('Contract: edits of another account');
    try {
      await other.editText(number, { body: 'Edited by the other account.', title: 'Contract: renamed by the other account' });
      if (address === undefined) await Bun.sleep(1500);
      await acts.editText(number, { body: 'Edited by the owner of the token.' });
      const { edits } = await waitForEdits(gitHub, number, ({ edits }) => edits.length >= 2);
      expect(edits.map(({ by }) => by?.id)).toEqual([owner, theirs]);
      const events = await waitForList(gitHub, `/issues/${number}/events?per_page=100`, items => items.some(({ event }) => event === 'renamed'));
      expect(events.filter(({ event }) => event === 'renamed').map(({ actor }) => actor.id)).toEqual([theirs]);
    } finally {
      await acts.close(number);
    }
  });
}

/** An issue, or a pull request, of the place's repo that is on a Project whose field `Status` has at least two options, and has one of them. */
export interface ProjectPlace {
  repo: string;
  tokens: Tokens;
  address?: string | undefined;
  issue: number;
}

/** The two GraphQL operations for ticket statuses. The Status of the item is put back at the end. */
export function describeGitHubProjects(place: () => ProjectPlace): void {
  test('GraphQL IssueProjects and MoveItem: the issue is found on its Project, with the options in order, and its Status moves', () => moveAndBack(place(), 'issue'));
}

/** The same for a pull request handed to the factory: design decision 8 of existing-pull-requests. `issue` is its number. */
export function describeGitHubPullProjects(place: () => ProjectPlace): void {
  test('GraphQL PullRequestProjects and MoveItem: the pull request is found on its Project as a pull request, and its Status moves', () => moveAndBack(place(), 'pull-request'));
}

async function moveAndBack({ repo, tokens, address, issue }: ProjectPlace, kind: 'issue' | 'pull-request'): Promise<void> {
  const gitHub = new GitHub({ repo, tokens, address });
  await gitHub.checkToken();
  const read = () => (kind === 'issue' ? gitHub.issueProjects(issue) : gitHub.pullRequestProjects(issue));
  const before = await read();
  if (before === undefined) throw new Error(`#${issue} of ${repo} is no ${kind === 'issue' ? 'issue' : 'pull request'}`);
  const item = before.items.find(one => (one.field?.options.length ?? 0) >= 2 && one.current !== undefined);
  if (item === undefined) throw new Error(`#${issue} of ${repo} is on no Project the token can see whose Status has two options and is set: ${JSON.stringify(before)}`);
  expect(item.content).toEqual({ repo: repo.slice('github.com/'.length), number: issue, kind });
  const [field, current, project] = [item.field!, item.current!, item.project];
  const target = field.options.find(option => option.id !== current)!;
  try {
    await gitHub.moveItem({ project: project.id, item: item.id, field: field.id, option: target.id });
    const after = await read();
    expect(after?.items.find(one => one.id === item.id)?.current).toBe(target.id);
  } finally {
    await gitHub.moveItem({ project: project.id, item: item.id, field: field.id, option: current });
  }
}

/**
 * Where the CI of a commit is read. `ciRights` says what the developer gave the token: `none` on a private repo without
 * the rights to read commit statuses and Actions, `read` with them. The commit read is the head of the default branch.
 */
export type CiPlace = GitHubPlace & { ciRights: 'none' | 'read' };

/**
 * Reading CI: design decision 4 of existing-pull-requests. Only reads; nothing is written. `log` is a line that the log
 * of a failed job of GitHub Actions on the head of the default branch holds: without it, the test of the log is skipped.
 */
export function describeGitHubCi(place: () => CiPlace, { log }: { log?: string | undefined } = {}): void {
  const head = async () => {
    const { git } = await cloned(place());
    return (await git.text(['rev-parse', 'start'])).trim();
  };
  const gitHub = () => {
    const { repo, tokens, address } = place();
    return new GitHub({ repo, tokens, address });
  };

  test('GET check-runs, status and actions/runs of a commit: refused with 403 without the rights, statuses and runs read with them; check runs always refused', async () => {
    const { ciRights } = place();
    const commit = await head();
    const [checkRuns, ...rest] = await Promise.all([
      gitHub().listIn(`/commits/${commit}/check-runs?per_page=100`, 'check_runs', { what: 'Check runs', right: 'Checks: read' }),
      gitHub().listIn(`/commits/${commit}/status?per_page=100`, 'statuses', { what: 'Statuses', right: 'Commit statuses: read' }),
      gitHub().listIn(`/actions/runs?head_sha=${commit}&per_page=100`, 'workflow_runs', { what: 'Workflow runs', right: 'Actions: read' }),
    ]);
    // A fine-grained token has no right for check runs ("Checks"), so a private repo refuses them also with the rights.
    expect(checkRuns).toMatchObject({ refused: 403 });
    for (const answer of rest) {
      if (ciRights === 'none') expect(answer).toMatchObject({ refused: 403 });
      else expect(answer).toMatchObject({ items: expect.any(Array), more: false });
    }
  });

  test('readCi: without the rights the CI cannot be read, and the rights are named; with them it is read, with the jobs of Actions for the check runs', async () => {
    const { ciRights } = place();
    const found = await readCi(gitHub(), await head());
    if (ciRights === 'none') {
      expect(found).toEqual({ readable: false, reason: expect.stringContaining('"Commit statuses: Read" and "Actions: Read"') });
    } else {
      expect(found).toMatchObject({ readable: true, ci: { checkRuns: expect.any(Array), statuses: expect.any(Array), workflowRuns: expect.any(Array) } });
      // The check runs refused, the jobs of GitHub Actions stand in for them: design decision D3 of existing-pull-requests.
      if (found.readable) expect(found.ci.notes).toContainEqual(expect.stringContaining('so the jobs of GitHub Actions were read in their place'));
    }
  });

  (log === undefined ? test.skip : test)(`readCi with logs: the log of a failed job is read through GitHub's redirect, whole${log === undefined ? ' (no line of such a log is named)' : ''}`, async () => {
    const found = await readCi(gitHub(), await head(), { logs: true });
    if (!found.readable) throw new Error(found.reason);
    const failed = found.ci.checkRuns.filter(run => run.jobId !== undefined && run.conclusion === 'failure');
    expect(failed).not.toEqual([]);
    expect(failed.map(run => found.ci.logs.get(run.id))).toContainEqual({ text: expect.stringContaining(log!), cut: false });
  });
}

export interface AppPlace extends GitHubPlace {
  app: { id: number; keys: AppKeys };
  /** A repo that the app is not installed on. */
  without: string;
  /** The owner of the token approves a pull request in a review: its id. */
  approve(number: number): Promise<number>;
}

/** What the factory takes for granted about GitHub Apps: docs/github-app.md. The app is installed on the repo of the place, with the rights it needs. */
export function describeGitHubApp(place: () => AppPlace): void {
  const gitHub = () => {
    const { repo, tokens, address } = place();
    return new GitHub({ repo, tokens, address });
  };
  const options = (more: Partial<AppOptions> = {}): AppOptions => {
    const { repo, tokens, address, app } = place();
    return { repo, tokens, address, id: app.id, keys: app.keys, ...more };
  };
  /** A call with a token of the app that the factory itself never makes. Returns the status and the answer. */
  const asApp = async (permissions: Record<string, string>, path: string, body: Record<string, unknown>) => {
    const { repo, address = 'https://api.github.com', app } = place();
    const call = async (path: string, bearer: string, body: Record<string, unknown>) => {
      const answer = await fetch(`${address}${path}`, {
        method: 'POST', redirect: 'manual', body: JSON.stringify(body),
        headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${bearer}`, 'x-github-api-version': '2022-11-28', 'content-type': 'application/json', 'user-agent': 'willy-wozka-software-factory-tests' },
      });
      return { status: answer.status, answer: (await answer.json()) as Record<string, any> };
    };
    const { installation } = await findApp(options());
    const name = repo.slice('github.com/'.length);
    const { status, answer } = await call(`/app/installations/${installation}/access_tokens`, signedToken(app.id, (await app.keys(app.id))!), { repositories: [name.split('/')[1]], permissions });
    expect(status).toBe(201);
    return await call(`/repos/${name}${path}`, answer.token as string, body);
  };
  const text = (words: string) => Outgoing.comment(words, place().repo);
  const withBranch = async (work: (branch: string) => Promise<void>) => {
    const branch = `wozka/contract-${randomBytes(4).toString('hex')}`;
    try {
      await work(branch);
    } finally {
      await place().clean([branch]);
    }
  };

  test('the app is found on the repo with its account, which is a bot and not the owner of the token', async () => {
    const found = await findApp(options());
    expect(found.id).toBe(place().app.id);
    expect(await gitHub().account(`${found.slug}[bot]`)).toMatchObject({ id: found.account, bot: true });
    expect((await gitHub().tokenOwner()).id).not.toBe(found.account);
  });

  test('a comment of the app comes back from its account, with its fingerprint', async () => {
    const { acts } = place();
    const number = await acts.issue('Contract: a comment of the app');
    try {
      const { poster } = await appClient(options());
      const words = text('Which colour, @ana?');
      const id = await poster.comment(number, words);
      const items = await waitForList(gitHub(), `/issues/${number}/comments?per_page=100`, items => items.some(item => `comment-${item.id}` === id));
      const back = items.find(item => `comment-${item.id}` === id)!;
      expect(back.user).toMatchObject({ id: poster.account, type: 'Bot' });
      expect(commentFingerprint(String(back.body))).toBe(commentFingerprint(words.text));
    } finally {
      await acts.close(number);
    }
  });

  test('a reply of the app in a review comment\'s thread, and the review GitHub makes of it, are both from its account', () => withBranch(async branch => {
    const { main, withFile, push } = await cloned(place());
    await push(await withFile('start', 'contract.txt', 'one\ntwo\n'), branch);
    const made = await gitHub().createPullRequest({ branch, base: main, title: Outgoing.title('Contract: a reply of the app'), text: text('For a test.'), draft: false });
    const asked = await place().acts.review(made.number, { path: 'contract.txt', line: 1, body: 'Why one?' });
    const { poster } = await appClient(options());
    const reply = await poster.reply(made.number, asked.comment, text('Because it comes first.'));
    const comments = await waitForList(gitHub(), `/pulls/${made.number}/comments?per_page=100`, items => items.some(item => `review-comment-${item.id}` === reply.id));
    expect(comments.find(item => `review-comment-${item.id}` === reply.id)).toMatchObject({ in_reply_to_id: asked.comment, user: { id: poster.account } });
    const reviews = await waitForList(gitHub(), `/pulls/${made.number}/reviews?per_page=100`, items => items.some(item => `review-${item.id}` === reply.review));
    expect(reviews.find(item => `review-${item.id}` === reply.review)).toMatchObject({ user: { id: poster.account }, state: 'COMMENTED' });
  }));

  test('a draft opened by the app without any right for the content; the owner of the token can approve it, and the review keeps its commit after a later push', () => withBranch(async branch => {
    const { main, withFile, commit, push } = await cloned(place());
    const one = await withFile('start', 'contract.txt', 'one\n');
    await push(one, branch);
    const client = await appClient(options());
    const made = await client.createSpecPullRequest({ branch, base: main, title: Outgoing.title('Contract: a spec of the app'), text: text('For a test.') });
    expect(await gitHub().openPullRequest(branch, main)).toEqual({ ...made, answeredAt: expect.any(String) });
    expect(await gitHub().pullRequest(made.number)).toMatchObject({ draft: true, state: 'open', user: { id: client.poster.account } });
    const approved = await place().approve(made.number);
    const two = await commit(one, 'two');
    expect((await push(two, branch)).code).toBe(0);
    let head = '';
    for (const until = Date.now() + 60_000; head !== two && Date.now() < until; await Bun.sleep(1000)) head = headOf(await gitHub().pullRequest(made.number));
    expect(head).toBe(two);
    const reviews = await waitForList(gitHub(), `/pulls/${made.number}/reviews?per_page=100`, items => items.some(item => item.id === approved));
    expect(reviews.find(item => item.id === approved)).toMatchObject({ user: { id: (await gitHub().tokenOwner()).id }, state: 'APPROVED', commit_id: one });
    // The developer's token closes what the app opened.
    expect(await gitHub().closePullRequest(made.number)).toBe('closed');
  }));

  test('a repo without the app is answered as "not installed", and a call without the right for it with 403', async () => {
    await expect(findApp(options({ repo: place().without }))).rejects.toThrow('is not installed on');
    expect(await asApp({ issues: 'write' }, '/pulls', { title: 'Contract', head: 'wozka/contract-none', base: 'main' })).toMatchObject({ status: 403 });
  });

  test('a label that the app adds names the app\'s account as its actor', async () => {
    const { acts } = place();
    const number = await acts.issue('Contract: a label of the app');
    try {
      expect((await asApp({ issues: 'write' }, `/issues/${number}/labels`, { labels: ['wozka-contract'] })).status).toBe(200);
      const found = (item: Record<string, any>) => item.issue?.number === number && item.event === 'labeled';
      const events = await waitForList(gitHub(), '/issues/events?per_page=100', items => items.some(found));
      expect(events.find(found)).toMatchObject({ actor: { id: (await findApp(options())).account }, label: { name: 'wozka-contract' } });
    } finally {
      await acts.close(number);
    }
  });
}
