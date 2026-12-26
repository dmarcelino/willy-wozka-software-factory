// The factory never opens the gate of a repo's CI by itself: the spec ci-secrets, "The factory never opens the gate". A ticket
// from its trigger over the pull request to a round of review, with every call that GitHub got.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { join } from 'node:path';
import { CiGates } from '../src/ci/gates.ts';
import { readMachineConfig } from '../src/config/machine.ts';
import { GitHub } from '../src/github/api.ts';
import { commitWork, moveStatus, openPullRequest, postReplies, pushWork, updateWork } from '../src/host-steps/host-steps.ts';
import { findTicket, moveTicket } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { GATE, put, workflow } from './ci-at.ts';
import { dispatchAt } from './dispatch-at.ts';
import { AUTHOR } from './git-repos.ts';
import { TOKEN } from './stand-in-github.ts';
import { REPO, writeFiles } from './ticket-factory.ts';

setDefaultTimeout(120_000);

/** What the factory may send that is no `GET`, besides git. Of GraphQL only `MoveItem` changes something. Any other call that writes can open a gate. */
const WRITES = [/^POST \/pulls$/, /^POST \/issues\/\d+\/comments$/, /^POST \/pulls\/\d+\/comments\/\d+\/replies$/, /^GraphQL (?:IssueProjects|PullRequestProjects|MoveItem|TextEdits)$/];
const notAllowed = (calls: readonly string[]) => calls.filter(call => !call.startsWith('GET ') && !WRITES.some(allowed => allowed.test(call)));

/** A call with the developer's token that the factory never makes. What the stand-in answers does not matter. */
async function sent(address: string, method: string, path: string): Promise<void> {
  await (await fetch(`${address}/repos/${REPO.slice('github.com/'.length)}${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: '{"labels":["ci-ok"]}' })).text();
}

describe('from the trigger to a round of review', () => {
  async function ticketInReview() {
    const at = await dispatchAt();
    const calls: string[] = [];
    at.gitHub.intercept = (request, body) => {
      const { pathname } = new URL(request.url);
      if (pathname.startsWith('/api/')) calls.push(pathname === '/api/graphql' ? `GraphQL ${JSON.parse(body).operationName}` : `${request.method} ${pathname.slice(`/api/repos/${REPO.slice('github.com/'.length)}`.length)}`);
      return undefined;
    };
    await put(at.gitHub, { '.github/workflows/test.yml': workflow({ more: GATE }) });
    const gitHub = new GitHub({ repo: REPO, tokens: async () => TOKEN, address: at.gitHub.address });
    const config = readMachineConfig(at.layout.config);
    await new CiGates({ repos: [{ repo: REPO, gitHub }], onlyRead: [], store: at.store, config, out: () => {}, err: () => {}, signal: new AbortController().signal }).look(config);

    at.answerWith('bugfix');
    const { ref, number } = at.issue();
    at.gitHub.addToBoard(at.gitHub.board('Team board', ['Todo', 'In Progress', 'In Review']), number, 'Todo');
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    await at.pass();
    // The steps of `bugfix`, as test/default-workflows.test.ts has them.
    const folder = join(at.layout.worktrees, findWorktree(at.store, ref)!.folder);
    await moveStatus(at.options, ref, 'started');
    writeFiles(folder, { 'src/cart.ts': 'fixed\n', '.wozka/out/commit.md': 'Fix the total' });
    await commitWork(at.options, ref, { author: AUTHOR, text: '.wozka/out/commit.md' });
    await updateWork(at.options, ref, { author: AUTHOR });
    await pushWork(at.options, ref);
    writeFiles(folder, { '.wozka/out/pull-request.md': 'Fix the total' });
    const pull = (await openPullRequest(at.options, ref, { text: '.wozka/out/pull-request.md', draft: false })).number;
    await moveStatus(at.options, ref, 'review');
    if (findTicket(at.store, ref)?.stage === 'spec') moveTicket(at.store, ref, 'spec', 'build');
    // A round of review, with the label of the gate added by a person.
    at.gitHub.act.label(pull, 'ci-ok', 'ana');
    const review = await at.gitHub.act.review(pull, 'bob', 'CHANGES_REQUESTED', { body: 'Round it', comments: [{ path: 'src/cart.ts', line: 1, body: 'Here' }] });
    const comment = at.gitHub.reviewComments.find(one => one.review === review.id)!.id;
    at.step('review-fix', 'true');
    await at.pass();
    writeFiles(folder, { 'src/cart.ts': 'rounded\n', '.wozka/out/commit.md': 'Round the total', '.wozka/out/replies.json': JSON.stringify({ replies: [{ to: comment, text: 'Rounded.' }], answer: 'Done.' }) });
    await commitWork(at.options, ref, { author: AUTHOR, text: '.wozka/out/commit.md' });
    await pushWork(at.options, ref);
    await postReplies(at.options, ref, { text: '.wozka/out/replies.json' });
    return { ...at, calls, ref, pull };
  }

  test('escape: no call adds a label, starts a workflow or approves a deployment; control: such a call is found', async () => {
    const at = await ticketInReview();
    // It came to all of it.
    const kinds = new Set(at.calls.filter(call => !call.startsWith('GET ')).map(call => call.replace(/\d+/g, '<n>')));
    expect([...kinds].sort()).toEqual(['GraphQL IssueProjects', 'GraphQL MoveItem', 'GraphQL TextEdits', 'POST /issues/<n>/comments', 'POST /pulls', 'POST /pulls/<n>/comments/<n>/replies']);
    expect(at.workflows(at.ref).map(({ workflow: name }) => name)).toEqual(['triage', 'bugfix', 'review-fix']);
    expect(notAllowed(at.calls)).toEqual([]);

    const opening = [
      ['POST', `/issues/${at.pull}/labels`], ['PUT', `/issues/${at.pull}/labels`], ['PATCH', `/issues/${at.pull}`], ['POST', '/actions/workflows/test.yml/dispatches'], ['POST', '/dispatches'],
      ['POST', '/actions/runs/7/pending_deployments'], ['POST', '/actions/runs/7/approve'], ['POST', '/actions/runs/7/rerun'],
    ] as const;
    at.calls.length = 0;
    for (const [method, path] of opening) await sent(at.gitHub.address, method, path);
    expect(notAllowed(at.calls)).toEqual(opening.map(([method, path]) => `${method} ${path}`));
  });
});
