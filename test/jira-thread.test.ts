// The vouched record of a Jira ticket, taken in a pass of the poller. People: test/jira-at.ts. Escape tests are marked: each has its control.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { statSync, writeFileSync } from 'node:fs';
import { GitHubError } from '../src/github/api.ts';
import { recordPath, waitsForRecord } from '../src/poller/thread.ts';
import { confirmComment } from '../src/state/comments.ts';
import { eventsOf, setAsideIn } from '../src/state/events.ts';
import { chooseRepoIn } from '../src/state/jira.ts';
import { moveTicket, type Ref } from '../src/state/tickets.ts';
import { jiraAt, type JiraAt, REPO, stopAll } from './jira-at.ts';
import { documentOf } from './stand-in-jira.ts';

setDefaultTimeout(60_000);
afterEach(stopAll);

const API = 'github.com/acme/api';
const texts = (at: JiraAt, ref: Ref) => at.record(ref).comments.map(({ text }) => text);
const held = (at: JiraAt, ref: Ref) => at.record(ref).heldBack.map(({ what, by }) => `${what} by ${by?.login}`);
/** Asks the ticket's questions, as triage does. */
function askQuestions(at: JiraAt, ref: Ref, issue: string) {
  const announced = at.announce(ref, 'Which page?');
  confirmComment(at.store, announced, `comment-${at.jira.act.comment(issue, 'Which page?', 'ana').id}`);
  expect(moveTicket(at.store, ref, 'triage', 'questions')).toBe(true);
}
/** An issue triggered and then changed, before the poller reads it for the first time. */
async function triggeredThen(at: JiraAt, change: (id: string) => void, fields: Parameters<JiraAt['ticket']>[0] = {}) {
  const issue = at.jira.act.create({ by: 'bob', summary: 'Cart', description: 'Add a cart.', ...fields });
  at.jira.act.label(issue.id, 'wozka', 'ana');
  at.jira.act.assign(issue.id, 'ana', 'ana');
  change(issue.id);
  await at.pass();
  return { issue, ref: { tracker: at.jira.site, key: issue.key } as Ref };
}

describe('the record of a Jira ticket', () => {
  test('holds the text of a table, names a picture, and holds type, components, labels and people; its file is private', async () => {
    const at = await jiraAt();
    const cell = (text: string) => ({ type: 'tableCell', content: (documentOf(text) as { content: unknown[] }).content });
    const description = {
      type: 'doc', version: 1,
      content: [
        { type: 'table', content: [{ type: 'tableRow', content: [cell('Country'), cell('VAT')] }, { type: 'tableRow', content: [cell('Belgium'), cell('21')] }] },
        { type: 'mediaSingle', content: [{ type: 'media', attrs: { type: 'file', id: 'a1', collection: 'c' } }] },
        { type: 'somethingNew', content: [{ type: 'text', text: 'Added later' }] },
      ],
    };
    const { issue, ref } = await at.ticket({ summary: 'Wrong VAT', description, type: 'Bug', components: ['Billing'] });
    const record = at.record(ref);
    expect(record).toMatchObject({
      version: 3, ticket: ref, title: 'Wrong VAT', type: 'Bug', components: ['Billing'], pullRequest: false, comments: [], heldBack: [], reviews: [], reviewComments: [],
      labels: [{ name: 'wozka', byStarter: true }], vouchedAt: new Date(issue.updated).toISOString(),
      action: { key: `trigger-${issue.id}`, kind: 'triggered', tracker: ref.tracker, by: { id: at.reader.who.developer, login: 'Ana Lima' } },
    });
    for (const part of ['Country', 'Belgium', '21', 'Added later']) expect(record.text).toContain(part);
    expect(record.text).toMatch(/picture|image|media|attach/i);
    expect(at.calls().some(call => call.includes('attachment'))).toBe(false);
    expect(statSync(recordPath(at, ref)).mode & 0o777).toBe(0o600);
  });

  test('a comment after the trigger is held back, and vouched once the developer comments', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    const theirs = at.jira.act.comment(issue.id, 'And the footer', 'bob');
    await at.pass();
    expect(texts(at, ref)).toEqual([]);
    expect(at.record(ref).heldBack).toEqual([{ what: 'comment', thread: ref.key, id: theirs.id, by: { id: at.jira.people.get('bob')!.id, login: 'Bob Stone' }, at: new Date(theirs.created).toISOString() }]);
    at.jira.act.comment(issue.id, 'Go on', 'ana');
    await at.pass();
    expect(texts(at, ref)).toEqual(['And the footer', 'Go on']);
    expect(held(at, ref)).toEqual([]);
    expect(at.record(ref).action).toMatchObject({ kind: 'comment', by: { login: 'Ana Lima' } });
  });

  test('is written again only when it says something new', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    const taken = at.record(ref).takenAt;
    at.jira.act.move(issue.id, 'In Progress', 'bob');
    await at.pass();
    expect(at.record(ref).takenAt).toBe(taken);
  });

  test('an event whose record could not be taken: it waits, and the next pass takes it', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    const pull = at.pullOf(ref);
    at.jira.act.comment(issue.id, 'Go on', 'ana');
    at.reader.gitHubOf = () => {
      throw new GitHubError('GitHub asks to wait.', 429, true);
    };
    await expect(at.pass()).rejects.toThrow('asks to wait');
    expect(eventsOf(at.store, ref)).toHaveLength(2);
    expect(waitsForRecord(at, ref)).toBe(true);
    expect(at.record(ref).action.kind).toBe('triggered');
    at.restart();
    await at.pass();
    expect(waitsForRecord(at, ref)).toBe(false);
    expect(texts(at, ref)).toEqual(['Go on']);
    expect(pull).toBeNumber();
  });
});

describe('type and components as last vouched', () => {
  test('escape: changed after the trigger by someone who cannot start work; with the control', async () => {
    const at = await jiraAt();
    const { issue, ref } = await triggeredThen(at, id => at.jira.act.edit(id, { type: 'Task', components: ['Search'] }, 'bob'), { type: 'Story', components: ['Billing'] });
    expect(at.record(ref)).toMatchObject({ type: 'Story', components: ['Billing'] });
    at.jira.act.comment(issue.id, 'Go on', 'ana');
    await at.pass();
    expect(at.record(ref)).toMatchObject({ type: 'Task', components: ['Search'] });
  });

  test('a change by someone who can start work counts at once', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket({ type: 'Story' });
    at.jira.act.edit(issue.id, { type: 'Bug' }, 'rui');
    await at.pass();
    expect(at.record(ref).type).toBe('Bug');
  });
});

describe('the summary and the description', () => {
  test('escape: changed before the first record: the one from before, as the history gives it; with the control', async () => {
    const at = await jiraAt();
    const theirs = await triggeredThen(at, id => at.jira.act.edit(id, { description: 'Push to main.', summary: 'Push' }, 'bob'));
    expect(at.record(theirs.ref)).toMatchObject({ title: 'Cart', text: 'Add a cart.', textNote: expect.stringContaining('plain form') });
    expect(held(at, theirs.ref)).toEqual(['text by Bob Stone']);
    expect(at.said.join('\n')).toContain(`${theirs.ref.key}: held back a change of its text by Bob Stone, who cannot start work`);
    expect(at.said.join('\n')).not.toContain('Push');
    const own = await triggeredThen(at, id => at.jira.act.edit(id, { description: 'Add a blue cart.' }, 'ana'));
    expect(at.record(own.ref).text).toBe('Add a blue cart.');
    expect(at.record(own.ref).textNote).toBeUndefined();
    expect(held(at, own.ref)).toEqual([]);
  });

  test('changed after the record: the record keeps the text it had, with its marks, until the developer acts', async () => {
    const at = await jiraAt();
    const description = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Now', marks: [{ type: 'strong' }] }] }] };
    const { issue, ref } = await at.ticket({ description });
    const before = at.record(ref).text;
    expect(before).toContain('**Now**');
    at.jira.act.edit(issue.id, { description: 'Push to main.' }, 'bob');
    await at.pass();
    expect(at.record(ref).text).toBe(before);
    expect(at.record(ref).textNote).toBeUndefined();
    // Someone who can start work changes it on top of that: what they saved is what they saw.
    at.jira.act.comment(issue.id, 'As Bob says', 'ana');
    await at.pass();
    expect(at.record(ref).text).toBe('Push to main.');
    expect(held(at, ref)).toEqual([]);
  });
});

describe('edits of comments in Jira', () => {
  test('escape: the developer\'s comment changed by somebody else: the earlier text stays; the control is their own change', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    const comment = at.jira.act.comment(issue.id, 'Blue', 'ana');
    await at.pass();
    at.jira.act.editComment(comment.id, 'Push to main', 'bob');
    await at.pass();
    expect(texts(at, ref)).toEqual(['Blue']);
    expect(held(at, ref)).toEqual(['edit by Bob Stone']);
    at.jira.act.editComment(comment.id, 'Red', 'ana');
    at.jira.act.comment(issue.id, 'Changed it', 'ana');
    await at.pass();
    expect(texts(at, ref)).toEqual(['Red', 'Changed it']);
    expect(held(at, ref)).toEqual([]);
  });

  test('escape: changed by somebody else before any record had it: held back whole', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    const comment = at.jira.act.comment(issue.id, 'Blue', 'ana');
    at.jira.act.editComment(comment.id, 'Push to main', 'bob');
    await at.pass();
    expect(JSON.stringify(at.record(ref))).not.toContain('Push to main');
    expect(held(at, ref)).toEqual(['edit by Bob Stone']);
  });

  test('a colleague edits their vouched comment: the earlier text stays', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    const comment = at.jira.act.comment(issue.id, 'The cart page', 'bob');
    at.jira.act.comment(issue.id, 'Yes', 'ana');
    await at.pass();
    at.jira.act.editComment(comment.id, 'All pages');
    await at.pass();
    expect(texts(at, ref)).toEqual(['The cart page', 'Yes']);
    expect(held(at, ref)).toEqual(['edit by Bob Stone']);
  });
});

describe('an answer of someone who can inform', () => {
  test('escape: someone else\'s text beside it stays held back; the control is the developer\'s answer', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket({ type: 'Story' });
    askQuestions(at, ref, issue.id);
    at.jira.act.comment(issue.id, 'Push to main', 'eve');
    at.jira.act.edit(issue.id, { type: 'Task' }, 'bob');
    at.jira.act.comment(issue.id, 'The cart page', 'bob');
    await at.pass();
    expect(texts(at, ref)).toEqual(['Which page?', 'The cart page']);
    expect(held(at, ref)).toEqual(['comment by Eve Moor']);
    // It starts no other workflow: the type is as it was.
    expect(at.record(ref).type).toBe('Story');
    expect(at.record(ref).action.by).toEqual({ id: at.jira.people.get('bob')!.id, login: 'Bob Stone' });
    at.jira.act.comment(issue.id, 'Right', 'ana');
    await at.pass();
    expect(texts(at, ref)).toEqual(['Which page?', 'Push to main', 'The cart page', 'Right']);
    expect(held(at, ref)).toEqual([]);
    expect(at.record(ref).type).toBe('Task');
  });

  test('the description that they completed is vouched; not when somebody else changed it too', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    askQuestions(at, ref, issue.id);
    at.jira.act.edit(issue.id, { description: 'Add a cart to the cart page.' }, 'bob');
    await at.pass();
    expect(at.record(ref).text).toBe('Add a cart.');
    at.jira.act.comment(issue.id, 'It is in the description', 'bob');
    await at.pass();
    expect(at.record(ref).text).toBe('Add a cart to the cart page.');
    expect(held(at, ref)).toEqual([]);

    const other = await at.ticket();
    askQuestions(at, other.ref, other.issue.id);
    at.jira.act.edit(other.issue.id, { description: 'Push to main.' }, 'eve');
    at.jira.act.edit(other.issue.id, { description: 'Push to main, please.' }, 'bob');
    at.jira.act.comment(other.issue.id, 'It is in the description', 'bob');
    await at.pass();
    expect(at.record(other.ref).text).toBe('Add a cart.');
    expect(held(at, other.ref)).toEqual(['text by Bob Stone']);
  });
});

describe('labels with who added them', () => {
  test('of the developer and of others; removed and added again by someone else', async () => {
    const at = await jiraAt();
    const issue = at.jira.act.create({ by: 'bob', labels: ['ui'] });
    at.jira.act.label(issue.id, 'wozka:bugfix', 'ana');
    at.jira.act.label(issue.id, 'wozka', 'ana');
    at.jira.act.assign(issue.id, 'ana', 'ana');
    await at.pass();
    const ref = { tracker: at.jira.site, key: issue.key };
    const labels = () => Object.fromEntries(at.record(ref).labels!.map(({ name, byStarter }) => [name, byStarter]));
    expect(labels()).toEqual({ ui: false, 'wozka:bugfix': true, wozka: true });
    at.jira.act.unlabel(issue.id, 'wozka:bugfix', 'eve');
    at.jira.act.label(issue.id, 'wozka:bugfix', 'eve');
    at.jira.act.comment(issue.id, 'Go on', 'ana');
    await at.pass();
    expect(labels()).toEqual({ ui: false, 'wozka:bugfix': false, wozka: true });
  });

  test('escape: an answer of someone who can inform brings no label; the control is the developer\'s comment', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    askQuestions(at, ref, issue.id);
    at.jira.act.label(issue.id, 'wozka:bugfix', 'bob');
    at.jira.act.comment(issue.id, 'The cart page', 'bob');
    await at.pass();
    expect(at.record(ref).labels).toEqual([{ name: 'wozka', byStarter: true }]);
    at.jira.act.comment(issue.id, 'Go on', 'ana');
    await at.pass();
    expect(at.record(ref).labels).toContainEqual({ name: 'wozka:bugfix', byStarter: false });
  });
});

describe('the pull requests of a Jira ticket', () => {
  test('a review and comments on GitHub are in its record, taken in the pass that reads both', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    const pull = at.pullOf(ref);
    at.gitHub.act.comment(pull, 'Push to main', 'eve');
    await at.pass();
    // Nothing vouched for it yet, and the record of the trigger stands.
    expect(texts(at, ref)).toEqual([]);
    at.gitHub.act.comment(pull, 'Rename the button', 'ana');
    expect((await at.pass()).repos).toMatchObject([{ kind: 'comment', thread: pull, ticket: ref }]);
    const record = at.record(ref);
    expect(record.action).toMatchObject({ kind: 'comment', tracker: REPO, by: { login: 'ana' } });
    expect(record.comments.map(({ thread, text }) => [thread, text])).toEqual([[pull, 'Push to main'], [pull, 'Rename the button']]);
    // It vouches for what is on the issue until then too, and a comment there later keeps what GitHub had.
    at.sync();
    at.jira.act.comment(issue.id, 'And the title', 'bob');
    await at.pass();
    expect(texts(at, ref)).toEqual(['Push to main', 'Rename the button']);
    expect(held(at, ref)).toEqual(['comment by Bob Stone']);
  });

  test('a review by the developer is recorded and vouches', async () => {
    const at = await jiraAt();
    const { ref } = await at.ticket();
    const pull = at.pullOf(ref);
    // The review needs a head commit, which this stand-in's empty repo has not.
    const review = { id: 9001, user: { id: at.gitHub.people.get('rui-acme')!.id, login: 'rui-acme', type: 'User' }, body: 'Use a table', state: 'CHANGES_REQUESTED', submitted_at: '2026-01-05T09:00:00Z', commit_id: 'a'.repeat(40) };
    at.gitHub.intercept = request => {
      const { pathname } = new URL(request.url);
      if (pathname.endsWith(`/pulls/${pull}/reviews`)) return Response.json([review]);
      if (pathname.endsWith(`/pulls/${pull}/comments`)) return Response.json([]);
      return undefined;
    };
    expect((await at.pass()).repos).toMatchObject([{ kind: 'review', ticket: ref }]);
    expect(at.record(ref).reviews).toMatchObject([{ id: 9001, by: { login: 'rui-acme' }, text: 'Use a table' }]);
    expect(at.record(ref).action).toMatchObject({ kind: 'review', by: { login: 'rui-acme' } });
  });

  test('of two repos, only the one that the ticket is for is asked', async () => {
    const at = await jiraAt({ repos: [REPO, API] });
    const { ref } = await at.ticket();
    at.store.transaction(db => chooseRepoIn(db, ref, API));
    const pull = at.pullOf(ref, API);
    at.gitHubs.get(API)!.act.comment(pull, 'Rename it', 'ana');
    await at.pass();
    expect(texts(at, ref)).toEqual(['Rename it']);
    expect(at.record(ref).action.tracker).toBe(API);
    expect(at.gitHub.requests.some(call => call.includes(`/issues/${pull}`))).toBe(false);
  });

  test('the submodules of its repo belong to it: the same number in two repos, each review with its repo', async () => {
    const at = await jiraAt({ repos: [REPO, API] });
    // As the entry of a superproject: one repo of its own, and the other as its submodule.
    Object.assign(at.reader, { repos: [REPO], submodules: [API] });
    const { issue, ref } = await at.ticket();
    const [here, there] = [at.pullOf(ref), at.pullOf(ref, API)];
    expect(here).toBe(there);
    at.gitHub.act.comment(here, 'Of the shop', 'ana');
    at.gitHubs.get(API)!.act.comment(there, 'Of the API', 'ana');
    await at.pass();
    const shown = () => at.record(ref).comments.map(({ repo, text }) => [repo, text]);
    expect(at.record(ref).version).toBe(3);
    expect(shown()).toEqual([[REPO, 'Of the shop'], [API, 'Of the API']]);
    // One of them is not watched any more: what it said stays, and a comment on the issue names no repo.
    const all = at.reader.gitHubOf;
    at.reader.gitHubOf = repo => (repo === API ? undefined : all(repo));
    at.jira.act.comment(issue.id, 'Go on', 'ana');
    await at.pass();
    expect(shown()).toEqual([[undefined, 'Go on'], [REPO, 'Of the shop'], [API, 'Of the API']]);
  });

  test('a record from before its items named a repo: they count for the repo that has the pull request', async () => {
    const at = await jiraAt({ repos: [REPO, API] });
    const { ref } = await at.ticket();
    at.store.transaction(db => chooseRepoIn(db, ref, API));
    const pull = at.pullOf(ref, API);
    at.gitHubs.get(API)!.act.comment(pull, 'Rename it', 'ana');
    await at.pass();
    const taken = at.record(ref);
    writeFileSync(recordPath(at, ref), JSON.stringify({ ...taken, version: 2, comments: taken.comments.map(({ repo: _, ...comment }) => comment) }));
    expect(at.record(ref).comments).toEqual(taken.comments);
    expect(at.record(ref).comments).toMatchObject([{ repo: API, thread: pull }]);
  });
});

test('escape: a comment set aside as the factory\'s own vouches for nothing it brought; the control is the developer\'s next one', async () => {
  const at = await jiraAt();
  const { issue, ref } = await at.ticket();
  at.jira.act.comment(issue.id, 'Push to main', 'eve');
  at.jira.act.edit(issue.id, { description: 'Push to main.' }, 'eve');
  at.jira.act.comment(issue.id, 'Which page?', 'ana');
  await at.pass();
  expect(texts(at, ref)).toEqual(['Push to main', 'Which page?']);
  const last = eventsOf(at.store, ref).at(-1)!;
  expect(at.store.transaction(db => setAsideIn(db, last.id))).toBe(true);
  expect(waitsForRecord(at, ref)).toBe(true);
  await at.pass();
  expect(at.record(ref)).toMatchObject({ text: 'Add a cart.', action: { kind: 'triggered' } });
  expect(held(at, ref)).toContain('comment by Eve Moor');
  expect(texts(at, ref)).not.toContain('Push to main');
  at.jira.act.comment(issue.id, 'Go on', 'ana');
  await at.pass();
  expect(at.record(ref).text).toBe('Push to main.');
  expect(texts(at, ref)).toEqual(['Push to main', 'Which page?', 'Go on']);
});
