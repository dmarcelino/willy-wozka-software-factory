import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_STATUS } from '../src/config/machine.ts';
import { exec } from '../src/exec.ts';
import { assertFineGrained } from '../src/github/token.ts';
import { commitWork, type HostStepOptions, moveStatus, openPullRequest, postComment, pushWork } from '../src/host-steps/host-steps.ts';
import { recordThread } from '../src/state/threads.ts';
import { AUTHOR } from './git-repos.ts';
import { decide } from '../src/host-steps/status.ts';
import { openTicket } from '../src/sandbox/ticket-sandbox.ts';
import { findTicket, moveTicket, recordTicket } from '../src/state/tickets.ts';
import { recordPullIn } from '../src/pull/records.ts';
import { recordDeveloperSpecIn } from '../src/spec/records.ts';
import { tempDir } from './helpers.ts';
import type { Board } from './stand-in-github.ts';
import { ticketAtGitHub, type TicketAtGitHub } from './ticket-at-github.ts';
import { REPO, TICKET } from './ticket-factory.ts';

setDefaultTimeout(90_000);

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});
async function ticket() {
  const made = await ticketAtGitHub();
  stops.push(made.gitHub.stop);
  return made;
}
const messageOf = (call: Promise<unknown>) => call.then(() => '', (error: Error) => error.message);
const BOARD = ['Todo', 'Blocked', 'In Progress', 'In Review', 'Done'];
const optionOf = (board: Board, issue = 12) => board.field?.options.find(option => option.id === board.items.find(item => item.issue === issue)?.option)?.name;
/** The GraphQL operations sent, by name, and every call to GitHub's API. */
function watch(made: TicketAtGitHub) {
  const operations: string[] = [];
  made.gitHub.intercept = (request, body) => {
    if (new URL(request.url).pathname === '/api/graphql') operations.push(String(JSON.parse(body).operationName));
    return undefined;
  };
  made.gitHub.requests.length = 0;
  return { operations, api: () => made.gitHub.requests.filter(request => request.includes('/api/')) };
}
const configure = (made: TicketAtGitHub, text: string) => {
  writeFileSync(made.at.layout.config, text);
  chmodSync(made.at.layout.config, 0o600);
};

describe('the rule, on plain data', () => {
  const field = { id: 'F', options: BOARD.map((name, index) => ({ id: `o${index}`, name })) };
  const id = (name: string) => field.options.find(option => option.name === name)!.id;
  const started = DEFAULT_STATUS.started;
  const review = DEFAULT_STATUS.review;

  test('one Project: from Todo to In Progress', () => {
    expect(decide(field, id('Todo'), started)).toEqual({ result: 'move', to: { id: id('In Progress'), name: 'In Progress' }, from: 'Todo' });
  });

  test('an empty Status moves, and so does an option the field no longer has', () => {
    expect(decide(field, undefined, started)).toMatchObject({ result: 'move', to: { name: 'In Progress' } });
    expect(decide(field, 'gone', started)).toMatchObject({ result: 'move', to: { name: 'In Progress' } });
  });

  test('the second name fits', () => {
    const other = { id: 'F', options: [{ id: 'a', name: 'Todo' }, { id: 'b', name: 'Review' }, { id: 'c', name: 'Code Review' }] };
    expect(decide(other, 'a', review)).toMatchObject({ result: 'move', to: { name: 'Review' } });
  });

  test('names are compared without case or white space at their ends', () => {
    const other = { id: 'F', options: [{ id: 'a', name: 'todo' }, { id: 'b', name: ' IN PROGRESS ' }] };
    expect(decide(other, 'a', ['in progress'])).toMatchObject({ result: 'move', to: { id: 'b' } });
  });

  test('never backwards: a person moved it further', () => {
    expect(decide(field, id('Done'), started)).toEqual({ result: 'further', from: 'Done' });
  });

  test('never backwards: review before started', () => {
    expect(decide(field, id('In Review'), started)).toEqual({ result: 'further', from: 'In Review' });
  });

  test('asked twice: it is there already', () => {
    expect(decide(field, id('In Progress'), started)).toEqual({ result: 'already', from: 'In Progress' });
  });

  test('a status the configuration does not name counts by its place on the board', () => {
    expect(decide(field, id('Blocked'), started)).toMatchObject({ result: 'move', from: 'Blocked', to: { name: 'In Progress' } });
  });

  test('no field, or none of the names', () => {
    expect(decide(undefined, undefined, started)).toEqual({ result: 'no-field' });
    expect(decide({ id: 'F', options: [{ id: 'a', name: 'Todo' }, { id: 'b', name: 'Done' }] }, 'a', review)).toEqual({ result: 'none-fits' });
  });
});

describe('the step, against the stand-in for GitHub', () => {
  test('one Project: the Status moves, and the result names it', async () => {
    const made = await ticket();
    const board = made.gitHub.board('Team board', BOARD);
    made.gitHub.addToBoard(board, 12, 'Todo');
    expect(await moveStatus(made.options, TICKET, 'started')).toEqual({
      moment: 'started', ticket: `${REPO}#12`, looked: ['In Progress'],
      projects: [{ title: 'Team board', url: board.url, result: 'moved', from: 'Todo', to: 'In Progress' }], unseen: 0, more: false,
    });
    expect(optionOf(board)).toBe('In Progress');
    expect(await moveStatus(made.options, TICKET, 'review')).toMatchObject({ projects: [{ result: 'moved', from: 'In Progress', to: 'In Review' }] });
    expect(optionOf(board)).toBe('In Review');
  });

  test('two Projects, each by the rules on its own', async () => {
    const made = await ticket();
    const team = made.gitHub.board('Team board', BOARD);
    const release = made.gitHub.board('Release', ['Todo', 'In Progress', 'Done']);
    made.gitHub.addToBoard(team, 12, 'Todo');
    made.gitHub.addToBoard(release, 12, 'Done');
    expect((await moveStatus(made.options, TICKET, 'started')).projects.map(({ title, result }) => [title, result])).toEqual([['Team board', 'moved'], ['Release', 'further']]);
    expect([optionOf(team), optionOf(release)]).toEqual(['In Progress', 'Done']);
  });

  test('asked twice: the second time no change is sent', async () => {
    const made = await ticket();
    made.gitHub.addToBoard(made.gitHub.board('Team board', BOARD), 12, 'Todo');
    await moveStatus(made.options, TICKET, 'started');
    const { operations } = watch(made);
    expect((await moveStatus(made.options, TICKET, 'started')).projects[0]!.result).toBe('already');
    expect(operations).toEqual(['IssueProjects']);
  });

  test('a person moved it further: it stays, and nothing is sent', async () => {
    const made = await ticket();
    const board = made.gitHub.board('Team board', BOARD);
    made.gitHub.addToBoard(board, 12, 'Done');
    const { operations } = watch(made);
    expect((await moveStatus(made.options, TICKET, 'started')).projects[0]).toMatchObject({ result: 'further', from: 'Done' });
    expect(optionOf(board)).toBe('Done');
    expect(operations).toEqual(['IssueProjects']);
  });

  test('an archived item is left alone', async () => {
    const made = await ticket();
    const board = made.gitHub.board('Team board', BOARD);
    made.gitHub.addToBoard(board, 12, 'Todo').archived = true;
    expect(await moveStatus(made.options, TICKET, 'started')).toMatchObject({ nothing: 'no-project', projects: [] });
    expect(optionOf(board)).toBe('Todo');
  });

  test('nothing fits is not a failure, and posts no comment: no Project, no field, none of the names', async () => {
    const made = await ticket();
    expect(await moveStatus(made.options, TICKET, 'review')).toMatchObject({ nothing: 'no-project', projects: [], looked: ['In Review', 'Review', 'Code Review'] });
    made.gitHub.addToBoard(made.gitHub.board('Plain list'), 12);
    made.gitHub.addToBoard(made.gitHub.board('Short board', ['Todo', 'Done']), 12, 'Todo');
    const result = await moveStatus(made.options, TICKET, 'review');
    expect(result.nothing).toBeUndefined();
    expect(result.projects.map(({ title, result: what }) => [title, what])).toEqual([['Plain list', 'no-field'], ['Short board', 'none-fits']]);
    expect(result.looked).toEqual(['In Review', 'Review', 'Code Review']);
    expect(made.gitHub.comments).toEqual([]);
  });

  test('statuses of the project come from the machine configuration, read again at each move', async () => {
    const made = await ticket();
    const board = made.gitHub.board('Team board', ['Todo', 'Doing', 'Code Review', 'In Review', 'Done']);
    made.gitHub.addToBoard(board, 12, 'Todo');
    configure(made, `projects:\n  - repo: ${REPO}\n    status: { started: [Doing], review: In Review }\n`);
    expect((await moveStatus(made.options, TICKET, 'started')).projects[0]).toMatchObject({ to: 'Doing' });
    configure(made, `projects:\n  - repo: ${REPO}\n    status: { review: Code Review }\n`);
    expect((await moveStatus(made.options, TICKET, 'review')).projects[0]).toMatchObject({ to: 'Code Review' });
  });

  test('a moment switched off reads nothing from GitHub', async () => {
    const made = await ticket();
    configure(made, `projects:\n  - repo: ${REPO}\n    status: { started: [] }\n`);
    const { api } = watch(made);
    expect(await moveStatus(made.options, TICKET, 'started')).toMatchObject({ nothing: 'off', projects: [] });
    expect(api()).toEqual([]);
  });

  test('a mistake in the configuration fails with its message, and nothing is sent', async () => {
    const made = await ticket();
    configure(made, `projects:\n  - repo: ${REPO}\n    status: { started: 7 }\n`);
    const { api } = watch(made);
    expect(await messageOf(moveStatus(made.options, TICKET, 'started'))).toContain('`status.started`');
    expect(api()).toEqual([]);
  });

  test('a Jira ticket whose issue the factory did not record: nothing is sent to GitHub, and the step says it has no issue', async () => {
    const made = await ticket();
    const jira = { tracker: 'acme.atlassian.example', key: 'PLAT-7' };
    recordTicket(made.at.store, jira);
    await openTicket(made.options, jira, { repo: REPO, title: 'Cart' });
    const { api } = watch(made);
    expect(await moveStatus(made.options, jira, 'started')).toMatchObject({ nothing: 'no-issue', ticket: 'acme.atlassian.example/PLAT-7' });
    expect(api()).toEqual([]);
  });

  /** Dependabot's pull request 51 handed to the factory: its ticket, recorded as the factory does at its decision, in `spec`. */
  async function pullTicket(made: TicketAtGitHub) {
    made.gitHub.act.pull({ head: 'deps/update-lodash', by: 'dependabot[bot]', number: 51 });
    const pull = { tracker: REPO, key: '51' };
    recordTicket(made.at.store, pull);
    recordThread(made.at.store, pull, pull, 'pull-request', made.gitHub.now());
    made.at.store.transaction(db => recordPullIn(db, pull, { number: 51, headRepo: REPO, headBranch: 'deps/update-lodash', fork: false, base: 'main' }));
    moveTicket(made.at.store, pull, 'triage', 'spec');
    await openTicket(made.options, pull, { repo: REPO, title: 'Cart' });
    return pull;
  }

  test('a pull request on a Project: its own item moves, and the ticket reaches review with its status step', async () => {
    const made = await ticket();
    const pull = await pullTicket(made);
    const team = made.gitHub.board('Team board', BOARD);
    made.gitHub.addToBoard(team, 51, 'Todo');
    const { operations } = watch(made);
    expect(await moveStatus(made.options, pull, 'started')).toMatchObject({ ticket: `${REPO}#51`, projects: [{ result: 'moved', from: 'Todo', to: 'In Progress' }] });
    expect(operations).toEqual(['PullRequestProjects', 'MoveItem']);
    expect(optionOf(team, 51)).toBe('In Progress');
    expect(findTicket(made.at.store, pull)?.stage).toBe('build');
    await moveStatus(made.options, pull, 'review');
    expect(optionOf(team, 51)).toBe('In Review');
    expect(findTicket(made.at.store, pull)?.stage).toBe('review');
  });

  test('escape: the issue a pull request closes is not changed; control: the item of the pull request is', async () => {
    const made = await ticket();
    const pull = await pullTicket(made);
    made.gitHub.act.issue({ number: 13 });
    const team = made.gitHub.board('Team board', BOARD);
    made.gitHub.addToBoard(team, 51, 'Todo');
    made.gitHub.addToBoard(team, 13, 'Todo');
    // GitHub's answer for pull request 51 holding an item of issue 13, as the factory must not trust.
    const shown = made.gitHub.addToBoard(team, 51, 'Todo');
    shown.shownAs = 13;
    const result = await moveStatus(made.options, pull, 'started');
    expect(result.projects.map(({ result }) => result)).toEqual(['moved', 'other-issue']);
    expect(optionOf(team, 13)).toBe('Todo');
    expect(team.field!.options.find(option => option.id === shown.option)?.name).toBe('Todo');
    expect(optionOf(team, 51)).toBe('In Progress');
  });

  test('a pull request ticket with no Project, or with statuses off, still reaches review', async () => {
    const made = await ticket();
    const pull = await pullTicket(made);
    await moveStatus(made.options, pull, 'started');
    expect(await moveStatus(made.options, pull, 'review')).toMatchObject({ nothing: 'no-project' });
    expect(findTicket(made.at.store, pull)?.stage).toBe('review');
    // An issue's ticket reaches review when its pull request is opened, not with this step.
    moveTicket(made.at.store, TICKET, 'triage', 'build');
    await moveStatus(made.options, TICKET, 'review');
    expect(findTicket(made.at.store, TICKET)?.stage).toBe('build');
  });

  test('a ticket whose number GitHub knows only as a pull request is not an issue either', async () => {
    const made = await ticket();
    made.write({ 'src/cart.ts': 'two\n' });
    await commitWork(made.options, TICKET, { author: AUTHOR, text: made.text('commit.md', 'Add a cart') });
    await pushWork(made.options, TICKET);
    const { number } = await openPullRequest(made.options, TICKET, { text: made.text('p.md', 'Add a cart') });
    const pull = { tracker: REPO, key: String(number) };
    recordTicket(made.at.store, pull);
    await openTicket(made.options, pull, { repo: REPO, title: 'Cart' });
    expect(await moveStatus(made.options, pull, 'started')).toMatchObject({ nothing: 'not-an-issue' });
  });

  test('a failed call fails the step with the Project, and the repeated step finishes the rest', async () => {
    const made = await ticket();
    const team = made.gitHub.board('Team board', BOARD);
    const release = made.gitHub.board('Release', BOARD);
    made.gitHub.addToBoard(team, 12, 'Todo');
    made.gitHub.addToBoard(release, 12, 'Todo');
    let refuse = true;
    made.gitHub.intercept = (request, body) => {
      const sent = new URL(request.url).pathname === '/api/graphql' ? JSON.parse(body) : undefined;
      if (refuse && sent?.operationName === 'MoveItem' && sent.variables.project === release.id) {
        return Response.json({ data: { updateProjectV2ItemFieldValue: null }, errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by personal access token' }] });
      }
      return undefined;
    };
    const message = await messageOf(moveStatus(made.options, TICKET, 'started'));
    expect(message).toContain(`On the Project Release (${release.url})`);
    expect(message).toContain('Resource not accessible by personal access token');
    expect([optionOf(team), optionOf(release)]).toEqual(['In Progress', 'Todo']);
    refuse = false;
    expect((await moveStatus(made.options, TICKET, 'started')).projects.map(({ result }) => result)).toEqual(['already', 'moved']);
    expect(optionOf(release)).toBe('In Progress');
  });

  test('a title of a Project is shown safely', async () => {
    const made = await ticket();
    made.gitHub.addToBoard(made.gitHub.board('Board\u001b[31m red\u202e', BOARD), 12, 'Todo');
    const { title } = (await moveStatus(made.options, TICKET, 'started')).projects[0]!;
    expect(title).not.toContain('\u001b');
    expect(title).not.toContain('\u202e');
  });

  test('it waits until an agent step has ended, as the other steps do', async () => {
    const made = await ticket();
    made.gitHub.addToBoard(made.gitHub.board('Team board', BOARD), 12, 'Todo');
    const mark = join(tempDir(), 'mark');
    const agent = made.at.drive('use', '-', { folder: made.folder, mark, holdMs: 60_000 });
    for (let i = 0; i < 400 && !existsSync(mark); i++) await Bun.sleep(50);
    expect(await messageOf(moveStatus({ ...made.options, patienceMs: 300 }, TICKET, 'started'))).toContain('another step of ticket 12');
    rmSync(mark);
    await agent;
    expect((await moveStatus(made.options, TICKET, 'started')).projects[0]!.result).toBe('moved');
  });
});

describe("a developer's spec", () => {
  const COMMIT = 'a'.repeat(40);
  /**
   * Spec pull request 57 from ana's branch, whose description says `Closes #13`, as a ticket in `spec` once its check
   * passed: its own thread, its record, and its worktree on the factory's branch.
   */
  async function specPull(made: TicketAtGitHub) {
    made.gitHub.act.pull({ head: 'ana/export-orders', number: 57, title: 'Export orders' }).body = 'The spec of the export.\n\nCloses #13';
    const spec = { tracker: REPO, key: '57' };
    recordTicket(made.at.store, spec);
    recordThread(made.at.store, spec, spec, 'pull-request', made.gitHub.now());
    made.at.store.transaction(db => recordDeveloperSpecIn(db, spec, { repo: REPO, branch: 'ana/export-orders', commit: COMMIT, change: 'export-orders', thread: '57', sourceRef: 'refs/heads/ana/export-orders', then: 'story-build' }));
    moveTicket(made.at.store, spec, 'triage', 'spec');
    await openTicket(made.options, spec, { repo: REPO, title: 'Export orders' });
    return spec;
  }

  test('started: the item of the spec pull request moves, and the ticket reaches build; at review it reaches review', async () => {
    const made = await ticket();
    const spec = await specPull(made);
    const team = made.gitHub.board('Team board', BOARD);
    made.gitHub.addToBoard(team, 57, 'Todo');
    const { operations } = watch(made);
    expect(await moveStatus(made.options, spec, 'started')).toMatchObject({ ticket: `${REPO}#57`, projects: [{ result: 'moved', from: 'Todo', to: 'In Progress' }] });
    expect(operations).toEqual(['PullRequestProjects', 'MoveItem']);
    expect(optionOf(team, 57)).toBe('In Progress');
    expect(findTicket(made.at.store, spec)?.stage).toBe('build');
    await moveStatus(made.options, spec, 'review');
    expect(optionOf(team, 57)).toBe('In Review');
    expect(findTicket(made.at.store, spec)?.stage).toBe('review');
  });

  test('escape: an issue named in the spec is not changed; control: the item of the spec pull request is', async () => {
    const made = await ticket();
    const spec = await specPull(made);
    made.gitHub.act.issue({ number: 13 });
    const team = made.gitHub.board('Team board', BOARD);
    made.gitHub.addToBoard(team, 57, 'Todo');
    made.gitHub.addToBoard(team, 13, 'Todo');
    // GitHub's answer for pull request 57 holding an item of issue 13, which its description closes.
    const shown = made.gitHub.addToBoard(team, 57, 'Todo');
    shown.shownAs = 13;
    const result = await moveStatus(made.options, spec, 'started');
    expect(result.projects.map(({ result }) => result)).toEqual(['moved', 'other-issue']);
    expect(optionOf(team, 13)).toBe('Todo');
    expect(team.field!.options.find(option => option.id === shown.option)?.name).toBe('Todo');
    expect(optionOf(team, 57)).toBe('In Progress');
  });

  test('from the terminal: nothing is sent, the step succeeds and says the ticket has no issue, and the stage still moves', async () => {
    const made = await ticket();
    const terminal = { tracker: REPO, key: 'spec-export-orders' };
    recordTicket(made.at.store, terminal);
    moveTicket(made.at.store, terminal, 'triage', 'spec');
    const { branch } = await openTicket(made.options, terminal, { repo: REPO, title: '' });
    made.at.store.transaction(db => recordDeveloperSpecIn(db, terminal, { repo: REPO, branch, commit: COMMIT, change: 'export-orders', then: 'story-build' }));
    made.gitHub.addToBoard(made.gitHub.board('Team board', BOARD), 12, 'Todo');
    const { api } = watch(made);
    expect(await moveStatus(made.options, terminal, 'started')).toMatchObject({ nothing: 'no-issue', ticket: `${REPO}#spec-export-orders`, projects: [] });
    expect(findTicket(made.at.store, terminal)?.stage).toBe('build');
    expect(await moveStatus(made.options, terminal, 'review')).toMatchObject({ nothing: 'no-issue' });
    expect(findTicket(made.at.store, terminal)?.stage).toBe('review');
    expect(api()).toEqual([]);
    expect(made.gitHub.comments).toEqual([]);
  });
});

describe('only the ticket\'s own issue is changed', () => {
  test('escape: an item of another issue in GitHub\'s answer is not changed', async () => {
    const made = await ticket();
    const board = made.gitHub.board('Team board', BOARD);
    made.gitHub.addToBoard(board, 12, 'Todo');
    // GitHub's answer for issue 12 also holds an item that holds issue 13.
    const other = made.gitHub.addToBoard(board, 12, 'Todo');
    other.shownAs = 13;
    const result = await moveStatus(made.options, TICKET, 'started');
    expect(result.projects.map(({ result: what }) => what)).toEqual(['moved', 'other-issue']);
    expect([board.items[0]!.option, other.option]).toEqual([board.field!.options[2]!.id, board.field!.options[0]!.id]);
    // Control: the rule alone would move that item, so only the check of the issue keeps it where it is.
    expect(decide(board.field, other.option, DEFAULT_STATUS.started).result).toBe('move');
  });

  test('escape: a mapping in the repo is ignored', async () => {
    const made = await ticket();
    const board = made.gitHub.board('Team board', BOARD);
    made.gitHub.addToBoard(board, 12, 'Todo');
    mkdirSync(join(made.folder, '.wozka'), { recursive: true });
    writeFileSync(join(made.folder, '.wozka/status.yaml'), 'started: Done\n');
    expect((await moveStatus(made.options, TICKET, 'started')).projects[0]).toMatchObject({ to: 'In Progress' });
    // Control: the same mapping in the machine configuration does move it to Done.
    board.items[0]!.option = board.field!.options[0]!.id;
    configure(made, `projects:\n  - repo: ${REPO}\n    status: { started: Done }\n`);
    expect((await moveStatus(made.options, TICKET, 'started')).projects[0]).toMatchObject({ to: 'Done' });
  });
});

describe('the token', () => {
  test('without the Projects right nothing moves, the step succeeds, and the other steps work', async () => {
    const made = await ticket();
    const board = made.gitHub.board('Team board', BOARD);
    board.hidden = true;
    made.gitHub.addToBoard(board, 12, 'Todo');
    expect(await moveStatus(made.options, TICKET, 'started')).toMatchObject({ nothing: 'no-project', projects: [], unseen: 1 });
    expect(optionOf(board)).toBe('Todo');
    expect(await postComment(made.options, TICKET, { text: made.text('c.md', 'Hello'), on: 'issue' })).toEqual({ id: 'comment-5001' });
  });

  test('without the Projects right, also when GitHub refuses the whole list: nothing moves, and the step succeeds with what GitHub said', async () => {
    const made = await ticket();
    const board = made.gitHub.board('Team board', BOARD);
    made.gitHub.addToBoard(board, 12, 'Todo');
    made.gitHub.refuseProjects = true;
    expect(await moveStatus(made.options, TICKET, 'started')).toMatchObject({ nothing: 'no-project', projects: [], refused: 'Resource not accessible by personal access token' });
    expect(optionOf(board)).toBe('Todo');
  });

  test('a classic token is refused before it is sent anywhere', async () => {
    const made = await ticket();
    made.gitHub.addToBoard(made.gitHub.board('Team board', BOARD), 12, 'Todo');
    // As the keychain's tokens are checked.
    const options: HostStepOptions = { ...made.options, tokens: async repo => (assertFineGrained(repo, 'ghp_classic0123456789'), 'ghp_classic0123456789') };
    const { api } = watch(made);
    expect(await messageOf(moveStatus(options, TICKET, 'started'))).toContain('is not a fine-grained one');
    expect(api()).toEqual([]);
  });
});

describe('the command', () => {
  const run = (made: TicketAtGitHub, args: string[], cwd = made.folder) =>
    exec(process.execPath, ['--no-env-file', join(import.meta.dir, 'host-step-main.ts'), 'host-step', ...args], {
      cwd, timeoutMs: 60_000,
      env: { HOME: process.env.HOME!, PATH: '/usr/bin:/bin', WOZKA_HOME: made.at.layout.home, WOZKA_SBX: made.at.sbx.program, WOZKA_TEST_GITHUB_AT: made.place },
    });

  test('from a workflow: the result as JSON', async () => {
    const made = await ticket();
    const board = made.gitHub.board('Team board', BOARD);
    made.gitHub.addToBoard(board, 12, 'Todo');
    const { code, stdout, stderr } = await run(made, ['status', '--to', 'started']);
    expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
    expect(JSON.parse(stdout)).toMatchObject({ moment: 'started', projects: [{ title: 'Team board', result: 'moved', to: 'In Progress' }] });
  });

  test('escape: no other moment, no status name and no text; nothing is sent', async () => {
    const made = await ticket();
    made.gitHub.addToBoard(made.gitHub.board('Team board', BOARD), 12, 'Todo');
    const { api } = watch(made);
    for (const args of [['status'], ['status', '--to', 'done'], ['status', '--to', ''], ['status', '--to', 'In Progress'], ['status', '--to', 'started', '--text', 'x'], ['status', '--to', 'started', 'Done']]) {
      expect(await run(made, args)).toMatchObject({ code: 2, stdout: '' });
    }
    expect(api()).toEqual([]);
    // Control: with a moment it is sent.
    expect(await run(made, ['status', '--to', 'started'])).toMatchObject({ code: 0 });
    expect(api().length).toBeGreaterThan(0);
  });

  test('outside a ticket\'s worktree it fails, and nothing is sent', async () => {
    const made = await ticket();
    const { api } = watch(made);
    expect(await run(made, ['status', '--to', 'started'], made.at.layout.home)).toMatchObject({ code: 1, stderr: expect.stringContaining('is not the worktree of an open ticket') });
    expect(api()).toEqual([]);
  });
});
