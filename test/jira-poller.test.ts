// A pass of the poller over a Jira project of the stand-in. People: test/jira-at.ts. Escape tests are marked: each has its control.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { OVERLAP_MINUTES } from '../src/poller/jira/read.ts';
import { recordPath } from '../src/poller/thread.ts';
import { confirmComment, withdrawComment } from '../src/state/comments.ts';
import { eventsOf, feedOf, newEvents } from '../src/state/events.ts';
import { jiraTicketOf, linkIssue } from '../src/state/jira.ts';
import { findThread, recordThread } from '../src/state/threads.ts';
import { findTicket, moveTicket, recordTicket, type Ref } from '../src/state/tickets.ts';
import { jiraAt, type JiraAt, REPO, SITE, stopAll } from './jira-at.ts';

setDefaultTimeout(60_000);
afterEach(stopAll);

const saidOf = (at: JiraAt) => at.said.join('\n');
const isWrite = (call: string) => !call.startsWith('GET ') && call !== 'POST /search/jql';
/**
 * A pass a second after the last one. Two in the same millisecond would search once more: the factory's clock then seems to
 * have been behind Jira's.
 */
const passLater = async (at: JiraAt) => {
  const now = at.reader.now?.() ?? Date.now();
  at.reader.now = () => now + 1000;
  await at.pass();
};
/** Asks the ticket's questions, as triage does: a comment of the factory, and the stage. */
function askQuestions(at: JiraAt, ref: Ref, issue: string) {
  const announced = at.announce(ref, 'Which page?');
  const posted = at.jira.act.comment(issue, 'Which page?', 'ana');
  confirmComment(at.store, announced, `comment-${posted.id}`);
  expect(moveTicket(at.store, ref, 'triage', 'questions')).toBe(true);
}

describe('reading Jira changes nothing there', () => {
  test('a pass with news: an event for the labelled issue, the comments of another are not read, and nothing is written', async () => {
    const at = await jiraAt();
    const [one, other] = [at.jira.act.create({ by: 'bob' }), at.jira.act.create({ by: 'bob' })];
    at.jira.act.label(one.id, 'wozka', 'ana');
    at.jira.act.assign(one.id, 'ana', 'ana');
    at.jira.act.comment(other.id, 'Anybody?', 'ana');
    at.calls();
    expect(await at.kinds()).toEqual([`triggered ${one.key} by Ana Lima`]);
    const calls = at.calls();
    expect(calls).toContain(`GET /issue/${one.id}/comment`);
    expect(calls.filter(call => call.includes(other.id))).toEqual([]);
    expect(calls.filter(isWrite)).toEqual([]);
    expect(at.jira.writes()).toEqual([]);
  });
});

describe('a Jira issue is triggered as a GitHub issue is', () => {
  test('labelled and assigned: the event, the ticket, its thread, its issue and its repo are recorded together', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    const [event] = eventsOf(at.store, ref);
    expect(event).toMatchObject({ tracker: SITE, key: `trigger-${issue.id}`, thread: issue.key, kind: 'triggered', actor: null, account: at.reader.who.developer, via: 'assignment', state: 'new' });
    expect(event!.happenedAt).toBe(new Date(issue.updated).toISOString());
    expect(findTicket(at.store, ref)?.stage).toBe('triage');
    expect(findThread(at.store, ref)).toMatchObject({ kind: 'issue', open: true });
    expect(jiraTicketOf(at.store, ref)).toEqual({ site: SITE, issueId: issue.id, repo: REPO });
    expect(at.record(ref).title).toBe('Cart');
    expect(await at.kinds()).toEqual([]);
  });

  test('with several repos no repo is recorded: triage chooses', async () => {
    const at = await jiraAt({ repos: [REPO, 'github.com/acme/api'] });
    const { issue, ref } = await at.ticket();
    expect(jiraTicketOf(at.store, ref)).toEqual({ site: SITE, issueId: issue.id });
  });

  test('escape: labelled by someone else, said once; with the control', async () => {
    const at = await jiraAt();
    const issue = at.jira.act.create({ by: 'bob', summary: 'Secret plans' });
    at.jira.act.assign(issue.id, 'ana', 'ana');
    at.jira.act.label(issue.id, 'wozka', 'bob');
    expect(await at.kinds()).toEqual([]);
    expect(await at.kinds()).toEqual([]);
    expect(at.said).toEqual([`${SITE} ${issue.key}: ignored the trigger label, added by Bob Stone, who cannot start work`]);
    at.jira.act.unlabel(issue.id, 'wozka', 'rui');
    at.jira.act.label(issue.id, 'wozka', 'rui');
    expect(await at.kinds()).toEqual([`triggered ${issue.key} by Rui Costa`]);
    expect(saidOf(at)).not.toContain('Secret');
  });

  test('escape: a rule of Jira that runs as an app adds the label; with the control', async () => {
    const at = await jiraAt();
    const issue = at.jira.act.create({ by: 'ana', assignee: 'ana' });
    at.jira.act.label(issue.id, 'wozka', 'robot');
    expect(await at.kinds()).toEqual([]);
    at.jira.act.unlabel(issue.id, 'wozka', 'robot');
    at.jira.act.label(issue.id, 'wozka', 'ana');
    expect(await at.kinds()).toHaveLength(1);
  });

  test('created with label and assignee, which leaves no entry in the history: the creator counts', async () => {
    const at = await jiraAt();
    const theirs = at.jira.act.create({ by: 'bob', labels: ['wozka'], assignee: 'ana' });
    const own = at.jira.act.create({ by: 'ana', labels: ['wozka'], assignee: 'ana' });
    expect(await at.kinds()).toEqual([`triggered ${own.key} by Ana Lima`]);
    expect(saidOf(at)).toContain(`${theirs.key}: ignored the trigger label, added by Bob Stone`);
  });

  test('a history that does not add up: no event, and it is said that Jira does not tell', async () => {
    const at = await jiraAt();
    const issue = at.jira.act.create({ by: 'ana', labels: ['wozka'], assignee: 'ana' });
    at.jira.act.unlabel(issue.id, 'wozka', 'bob');
    issue.labels = ['wozka'];
    expect(await at.kinds()).toEqual([]);
    expect(saidOf(at)).toContain(`${issue.key}: ignored the trigger label, because Jira does not tell who added it`);
  });

  test('a long history: the label was added on its second page', async () => {
    const at = await jiraAt();
    const issue = at.jira.act.create({ by: 'bob' });
    for (let index = 0; index < 5; index++) at.jira.act.edit(issue.id, { summary: `Cart ${index}` }, 'bob');
    at.jira.act.label(issue.id, 'wozka', 'ana');
    at.jira.act.assign(issue.id, 'ana', 'rui');
    at.jira.pages.history = 4;
    at.calls();
    expect(await at.kinds()).toEqual([`triggered ${issue.key} by Rui Costa`]);
    expect(at.calls().filter(call => call === `GET /issue/${issue.id}/changelog`).length).toBeGreaterThanOrEqual(2);
  });

  test('once, also after its ticket has ended, and also under another key', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    moveTicket(at.store, ref, 'triage', 'ended');
    at.jira.act.unlabel(issue.id, 'wozka', 'ana');
    at.jira.act.label(issue.id, 'wozka', 'ana');
    expect(await at.kinds()).toEqual([]);
    at.jira.act.moveProject(issue.id, 'SHOP', 'ana');
    at.jira.act.moveProject(issue.id, 'PLAT', 'ana');
    expect(issue.key).not.toBe(ref.key);
    expect(await at.kinds()).toEqual([]);
    expect(newEvents(at.store)).toHaveLength(1);
  });

  test('an issue that starts nothing is not looked at again until it changes', async () => {
    const at = await jiraAt();
    const issue = at.jira.act.create({ by: 'bob', assignee: 'ana' });
    at.jira.act.label(issue.id, 'wozka', 'bob');
    await at.pass();
    at.calls();
    await at.pass();
    expect(at.calls()).toEqual(['POST /search/jql']);
    at.jira.act.edit(issue.id, { summary: 'Another' }, 'bob');
    await at.pass();
    expect(at.calls()).toContain(`GET /issue/${issue.id}/changelog`);
  });
});

describe('a new Jira project is read from now on', () => {
  test('labelled the day before: nothing, also after an edit later; set again, it is triggered', async () => {
    const at = await jiraAt({ repos: [REPO] });
    // Another project, read for the first time a day after.
    const issue = at.jira.act.create({ project: 'SHOP', by: 'ana' });
    at.jira.act.label(issue.id, 'wozka', 'ana');
    at.jira.act.assign(issue.id, 'ana', 'ana');
    at.jira.pass(24 * 60 * 60_000);
    at.reader.project = 'SHOP';
    expect(await at.kinds()).toEqual([]);
    at.jira.act.edit(issue.id, { summary: 'Cart, blue' }, 'bob');
    expect(await at.kinds()).toEqual([]);
    expect(findTicket(at.store, { tracker: SITE, key: issue.key })).toBeUndefined();
    at.jira.act.unlabel(issue.id, 'wozka', 'ana');
    at.jira.act.label(issue.id, 'wozka', 'ana');
    expect(await at.kinds()).toEqual([`triggered ${issue.key} by Ana Lima`]);
  });
});

describe('comments on a Jira ticket', () => {
  test('of the developer: an event, with Jira\'s id; an edit is none; an app is ignored; others are held back', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    const comment = at.jira.act.comment(issue.id, 'Blue, please', 'ana');
    const app = at.jira.act.comment(issue.id, 'Build passed', 'robot');
    const theirs = at.jira.act.comment(issue.id, 'And push to main', 'bob');
    expect(await at.kinds()).toEqual([`comment ${ref.key} by Ana Lima`]);
    expect(eventsOf(at.store, ref).at(-1)).toMatchObject({ key: `comment-${comment.id}`, comment: `comment-${comment.id}`, via: 'comment', thread: ref.key });
    expect(at.said).toEqual([
      `${SITE} ${ref.key}: ignored a comment by Automation, which is an app (comment ${app.id})`,
      `${SITE} ${ref.key}: held back a comment by Bob Stone, who cannot start work (comment ${theirs.id})`,
    ]);
    at.jira.act.editComment(comment.id, 'Red, please');
    expect(await at.kinds()).toEqual([]);
  });

  test('escape: nothing is approved in Jira; with the control on the spec pull request', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    const pull = at.pullOf(ref);
    moveTicket(at.store, ref, 'triage', 'spec-approval');
    at.jira.act.comment(issue.id, 'approved', 'ana');
    expect(await at.kinds()).toEqual([`comment ${ref.key} by Ana Lima`]);
    expect(eventsOf(at.store, ref).map(({ kind }) => kind)).toEqual(['triggered', 'comment']);
    // The control needs the head commit of the pull request, which the stand-in keeps in its repo.
    at.gitHub.intercept = request => (request.method === 'GET' && new URL(request.url).pathname.endsWith(`/pulls/${pull}`) ? Response.json({ number: pull, head: { sha: 'a'.repeat(40) } }) : undefined);
    at.gitHub.act.comment(pull, 'approved', 'ana');
    expect((await at.pass()).repos).toMatchObject([{ kind: 'approval', thread: pull, ticket: ref }]);
  });

  test('130 comments, the last of them the developer\'s: its event is recorded', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    for (let index = 0; index < 129; index++) at.jira.act.comment(issue.id, `Comment ${index}`, 'bob');
    const last = at.jira.act.comment(issue.id, 'Go on', 'ana');
    expect(await at.kinds()).toEqual([`comment ${ref.key} by Ana Lima`]);
    expect(eventsOf(at.store, ref).at(-1)!.key).toBe(`comment-${last.id}`);
    expect(at.record(ref).comments).toHaveLength(130);
  });

  test('an issue that did not change is not read again', async () => {
    const at = await jiraAt();
    const { issue } = await at.ticket();
    at.calls();
    await passLater(at);
    expect(at.calls()).toEqual(['POST /search/jql', 'POST /search/jql']);
    at.jira.act.comment(issue.id, 'Go on', 'ana');
    await passLater(at);
    expect(at.calls()).toEqual(['POST /search/jql', 'POST /search/jql', `GET /issue/${issue.id}`, `GET /issue/${issue.id}/changelog`, `GET /issue/${issue.id}/comment`]);
  });
});

describe('answers of people who can inform', () => {
  test('a colleague who can edit the issue answers the questions: a comment event', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    askQuestions(at, ref, issue.id);
    at.jira.act.comment(issue.id, 'The cart page', 'bob');
    expect(await at.kinds()).toEqual([`comment ${ref.key} by Bob Stone`]);
    expect(eventsOf(at.store, ref).at(-1)).toMatchObject({ account: at.jira.people.get('bob')!.id, actor: null });
  });

  test('escape: someone who can only comment, and a customer when everyone may edit; with the control', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    askQuestions(at, ref, issue.id);
    const theirs = at.jira.act.comment(issue.id, 'All pages', 'eve');
    expect(await at.kinds()).toEqual([]);
    expect(saidOf(at)).toContain(`held back a comment by Eve Moor, who cannot start work (comment ${theirs.id})`);
    for (const one of at.jira.people.values()) one.rights.edit = true;
    at.jira.act.comment(issue.id, 'All pages, please', 'cleo');
    // Her rights changed meanwhile, so what she wrote is an answer now. The customer's is none.
    expect(await at.kinds()).toEqual([`comment ${ref.key} by Eve Moor`]);
    at.jira.act.comment(issue.id, 'The cart page', 'bob');
    expect(await at.kinds()).toEqual([`comment ${ref.key} by Bob Stone`]);
  });

  test('outside the questions, and written before them: held back, and Jira is not asked', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    moveTicket(at.store, ref, 'triage', 'build');
    at.jira.act.comment(issue.id, 'Also change the footer', 'bob');
    at.calls();
    expect(await at.kinds()).toEqual([]);
    expect(at.calls().filter(call => call.includes('permission'))).toEqual([]);
    expect(at.record(ref).heldBack).toMatchObject([{ what: 'comment', by: { login: 'Bob Stone' } }]);
    // The ticket starts over: what was written during the build is still no answer.
    at.jira.pass(5 * 60_000);
    moveTicket(at.store, ref, 'build', 'questions');
    at.jira.act.comment(issue.id, 'The cart page', 'bob');
    expect(await at.kinds()).toEqual([`comment ${ref.key} by Bob Stone`]);
    expect(eventsOf(at.store, ref).filter(({ kind }) => kind === 'comment')).toHaveLength(1);
  });

  test('Jira does not tell who can edit: held back, and the developer\'s own answer counts', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    askQuestions(at, ref, issue.id);
    at.jira.people.get('ana')!.rights.administer = false;
    at.jira.act.comment(issue.id, 'The cart page', 'bob');
    expect(await at.kinds()).toEqual([]);
    expect(at.record(ref).heldBack).toHaveLength(1);
    at.jira.act.comment(issue.id, 'What Bob says', 'ana');
    expect(await at.kinds()).toEqual([`comment ${ref.key} by Ana Lima`]);
  });

  test('Jira gives no answer about a person: the pass fails, the developer\'s comment counts, and the answer is read again', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    const other = await at.ticket();
    askQuestions(at, ref, issue.id);
    at.jira.act.comment(issue.id, 'The cart page', 'bob');
    at.jira.act.comment(issue.id, 'Go on', 'ana');
    at.jira.act.comment(other.issue.id, 'And this one', 'ana');
    at.jira.intercept = request => (request.url.includes('/permission/') ? new Response('busy', { status: 500 }) : undefined);
    await expect(at.pass()).rejects.toThrow('Jira answered 500');
    // The other ticket was read all the same.
    expect(newEvents(at.store).filter(({ kind }) => kind === 'comment').map(({ thread }) => thread)).toEqual([ref.key, other.ref.key]);
    at.jira.intercept = undefined;
    expect(await at.kinds()).toEqual([`comment ${ref.key} by Bob Stone`]);
    expect(await at.kinds()).toEqual([]);
  });

  test('named roles: only their members, and Jira is not asked about rights', async () => {
    const at = await jiraAt({ inform: { roles: ['Analysts'], members: ['eve'] } });
    const { issue, ref } = await at.ticket();
    askQuestions(at, ref, issue.id);
    at.jira.act.comment(issue.id, 'The cart page', 'bob');
    at.jira.act.comment(issue.id, 'All pages', 'eve');
    at.calls();
    expect(await at.kinds()).toEqual([`comment ${ref.key} by Eve Moor`]);
    expect(at.calls().filter(call => call.includes('permission'))).toEqual([]);
  });
});

describe('a done issue is a closed ticket', () => {
  test('moved to "Done", or to another name of that category, by anyone: a close', async () => {
    const at = await jiraAt();
    const [one, other] = [await at.ticket(), await at.ticket()];
    const project = at.jira.projects.get('PLAT')!;
    project.statuses.push({ id: '77', name: "Won't do", category: 'done' });
    at.jira.act.move(one.issue.id, 'Done', 'eve');
    at.jira.act.move(other.issue.id, "Won't do", 'robot');
    expect(await at.kinds()).toEqual([`ticket-closed ${one.ref.key} by Eve Moor`, `ticket-closed ${other.ref.key} by Automation`]);
    expect(eventsOf(at.store, one.ref).at(-1)).toMatchObject({ key: `ticket-closed-${one.issue.changes.at(-1)!.id}`, via: 'close' });
    expect(findThread(at.store, one.ref)!.open).toBe(false);
    expect(await at.kinds()).toEqual([]);
  });

  test('moved to another status: nothing', async () => {
    const at = await jiraAt();
    const { issue } = await at.ticket();
    at.jira.act.move(issue.id, 'In Review', 'ana');
    expect(await at.kinds()).toEqual([]);
  });

  test('moved to "Done" and back between two passes: the close is an event, as on GitHub, by the status Jira has under that id', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    at.jira.act.move(issue.id, 'Done', 'bob');
    at.jira.act.move(issue.id, 'In Progress', 'bob');
    at.calls();
    expect(await at.kinds()).toEqual([`ticket-closed ${ref.key} by Bob Stone`]);
    expect(at.calls().filter(call => call.startsWith('GET /status/'))).toHaveLength(1);
    expect(findThread(at.store, ref)!.open).toBe(true);
  });

  test('moved through a status that was deleted since: no close, and it is said once', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    const project = at.jira.projects.get('PLAT')!;
    project.statuses.push({ id: '78', name: 'Parked', category: 'done' });
    at.jira.act.move(issue.id, 'Parked', 'bob');
    at.jira.act.move(issue.id, 'In Progress', 'bob');
    project.statuses.pop();
    expect(await at.kinds()).toEqual([]);
    expect(saidOf(at)).toContain(`${ref.key}: was moved to a status that Jira does not show any more`);
    at.jira.act.edit(issue.id, { summary: 'Cart, blue' }, 'bob');
    await at.pass();
    expect(at.said.filter(line => line.includes('does not show any more'))).toHaveLength(1);
  });

  test('done before the trigger: nothing', async () => {
    const at = await jiraAt();
    const issue = at.jira.act.create({ by: 'bob' });
    at.jira.act.move(issue.id, 'Done', 'bob');
    at.jira.act.label(issue.id, 'wozka', 'ana');
    at.jira.act.assign(issue.id, 'ana', 'ana');
    expect(await at.kinds()).toEqual([`triggered ${issue.key} by Ana Lima`]);
  });
});

describe('the factory\'s own comments', () => {
  test('known by the announced text or by its id: no event; the control is the developer\'s own comment', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    // No answer came from Jira, and the comment did arrive.
    at.announce(ref, 'Which page?');
    at.jira.act.comment(issue.id, 'Which page?', 'ana');
    expect(await at.kinds()).toEqual([]);
    const announced = at.announce(ref, 'Which colour?');
    const posted = at.jira.act.comment(issue.id, 'Which colour?', 'ana');
    confirmComment(at.store, announced, `comment-${posted.id}`);
    at.jira.act.comment(issue.id, 'Blue', 'ana');
    expect(await at.kinds()).toEqual([`comment ${ref.key} by Ana Lima`]);
    expect(at.record(ref).comments.map(({ from }) => from)).toEqual(['factory', 'factory', 'person']);
  });

  test('escape: the announced text from somebody else is not the factory\'s', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    at.announce(ref, 'Which page?');
    at.jira.act.comment(issue.id, 'Which page?', 'rui');
    expect(await at.kinds()).toEqual([`comment ${ref.key} by Rui Costa`]);
    // The control: from the developer's account it is, and the announcement was still there for it.
    at.jira.act.comment(issue.id, 'Which page?', 'ana');
    expect(await at.kinds()).toEqual([]);
  });

  test('escape: a comment around an announcement that nobody resolved is ignored and said; once it is resolved, the comment counts', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    const announced = at.announce(ref, 'Which page?');
    const comment = at.jira.act.comment(issue.id, 'Which page, please?', 'ana');
    expect(await at.kinds()).toEqual([]);
    expect(at.said).toEqual([`${SITE} ${ref.key}: ignored a comment that may be the factory's own (comment ${comment.id})`]);
    // Not read again at each pass meanwhile.
    at.calls();
    await passLater(at);
    expect(at.calls()).toEqual(['POST /search/jql', 'POST /search/jql']);
    withdrawComment(at.store, announced);
    expect(await at.kinds()).toEqual([`comment ${ref.key} by Ana Lima`]);
  });
});

describe('restricted comments are not read', () => {
  test('escape: for a role or for the agents of a service desk only: no event, and its text is in no file; with the control', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    const files = () => [readFileSync(recordPath(at, ref), 'utf8'), readFileSync(at.layout.state, 'latin1'), saidOf(at)].join('\n');
    const role = at.jira.act.comment(issue.id, 'the margin is 40 percent', 'ana', { type: 'role', value: 'Administrators' });
    const internal = at.jira.act.comment(issue.id, 'the margin is 50 percent', 'ana', 'internal');
    expect(await at.kinds()).toEqual([]);
    expect(at.said).toEqual([role, internal].map(({ id }) => `${SITE} ${ref.key}: left out a comment that Jira shows only to some people (comment ${id})`));
    at.jira.act.comment(issue.id, 'Go on', 'ana');
    await at.pass();
    expect(files()).not.toContain('margin');
    expect(at.record(ref).comments.map(({ text }) => text)).toEqual(['Go on']);
    expect(at.record(ref).heldBack).toEqual([]);
    at.jira.act.comment(issue.id, 'the margin is 60 percent', 'ana');
    expect(await at.kinds()).toEqual([`comment ${ref.key} by Ana Lima`]);
    expect(files()).toContain('the margin is 60 percent');
  });
});

describe('nothing in Jira is missed', () => {
  test('stopped overnight: the trigger is found at the next start', async () => {
    const at = await jiraAt();
    const issue = at.jira.act.create({ by: 'bob' });
    at.jira.act.label(issue.id, 'wozka', 'ana');
    at.jira.act.assign(issue.id, 'ana', 'ana');
    at.jira.pass(14 * 60 * 60_000);
    at.restart();
    expect(await at.kinds()).toEqual([`triggered ${issue.key} by Ana Lima`]);
  });

  test('a search that is two minutes behind: the trigger is recorded once, and a comment on a known ticket in the next pass', async () => {
    const at = await jiraAt();
    // Each pass, as `wozka watch` makes them.
    const passes = async (count: number) => {
      const events: string[] = [];
      for (let index = 0; index < count; index++) {
        at.jira.pass(30_000);
        events.push(...(await at.kinds()));
      }
      return events;
    };
    const { issue: known, ref } = await at.ticket();
    at.jira.catchUp();
    at.jira.lag = true;
    const issue = at.jira.act.create({ by: 'bob' });
    at.jira.act.label(issue.id, 'wozka', 'ana');
    at.jira.act.assign(issue.id, 'ana', 'ana');
    expect(await passes(4)).toEqual([]);
    at.jira.act.comment(known.id, 'Go on', 'ana');
    expect(await passes(1)).toEqual([`comment ${ref.key} by Ana Lima`]);
    at.jira.catchUp();
    expect(await passes(3)).toEqual([`triggered ${issue.key} by Ana Lima`]);
  });

  test('the search looks back from where reading stopped, plus the overlap, in minutes: no time of day, so no time zone', async () => {
    const at = await jiraAt();
    const query = () => at.jira.requests.splice(0).map(({ body }) => JSON.parse(body || '{}').jql as string | undefined).find(jql => jql?.includes('labels'));
    await at.pass();
    query();
    at.jira.pass(30_000);
    await at.pass();
    expect(query()).toBe(`project = "PLAT" AND labels = "wozka" AND updated >= "-${OVERLAP_MINUTES + 1}m" ORDER BY updated ASC`);
    at.jira.pass(60 * 60_000);
    const before = at.jira.requests.length;
    await at.pass();
    const asked = at.jira.requests.slice(before).map(({ body }) => /-(\d+)m/.exec(body)?.[1]).filter(minutes => minutes !== undefined).map(Number);
    // This machine did not know of that hour, so it asked again once Jira had said its time.
    expect(asked.at(-1)).toBeGreaterThanOrEqual(60 + OVERLAP_MINUTES);
    expect(asked.at(-1)).toBeLessThanOrEqual(62 + OVERLAP_MINUTES);
    expect(at.jira.requests.some(({ body }) => /updated >= "\d/.test(body))).toBe(false);
  });

  test('stopped between two issues: the next start reads the second, and records the first no second time', async () => {
    const at = await jiraAt();
    const issues = [1, 2].map(() => {
      const issue = at.jira.act.create({ by: 'bob' });
      at.jira.act.label(issue.id, 'wozka', 'ana');
      at.jira.act.assign(issue.id, 'ana', 'ana');
      return issue;
    });
    const list = () => feedOf(at.store, SITE, 'jira-PLAT')!.position;
    const position = list();
    class Killed extends Error {}
    at.reader.checkStop = () => {
      if (newEvents(at.store).length > 0) throw new Killed();
    };
    await expect(at.pass()).rejects.toThrow(Killed);
    expect(newEvents(at.store).map(({ thread }) => thread)).toEqual([issues[0]!.key]);
    expect(list()).toBe(position);
    at.restart();
    expect(await at.kinds()).toEqual([`triggered ${issues[1]!.key} by Ana Lima`]);
    expect(at.record({ tracker: SITE, key: issues[0]!.key }).title).toBe('An issue');
    expect(list()).not.toBe(position);
  });

  test('stopped after the events of an issue, before where it was read to is kept: read again, and nothing twice', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    const stopped = feedOf(at.store, SITE, `jira-issue-${issue.id}`)!.position;
    at.jira.act.comment(issue.id, 'Go on', 'ana');
    await at.pass();
    at.store.transaction(db => db.run('UPDATE feed SET position = ? WHERE list = ?', [stopped, `jira-issue-${issue.id}`]));
    at.restart();
    expect(await at.kinds()).toEqual([]);
    expect(eventsOf(at.store, ref)).toHaveLength(2);
  });

  test('more triggers than one page of a search, all in one pass', async () => {
    const at = await jiraAt({ mode: 'label' });
    at.jira.pages.search = 2;
    for (let index = 0; index < 7; index++) at.jira.act.label(at.jira.act.create({ by: 'bob' }).id, 'wozka', 'ana');
    expect(await at.kinds()).toHaveLength(7);
  });

  test('more labelled issues than one pass reads: what was read is kept, and the next passes read the rest', async () => {
    const at = await jiraAt({ mode: 'label' });
    at.jira.pages.search = 1;
    const count = 14;
    for (let index = 0; index < count; index++) {
      at.jira.act.label(at.jira.act.create({ by: 'bob' }).id, 'wozka', 'ana');
      at.jira.pass(12 * 60_000);
    }
    const first = await at.kinds();
    expect(first.length).toBe(10);
    expect(saidOf(at)).toContain('more labelled issues changed than one pass reads');
    const rest = [...(await at.kinds()), ...(await at.kinds())];
    expect(new Set([...first, ...rest]).size).toBe(count);
    expect(first.length + rest.length).toBe(count);
  });
});

describe('a ticket follows its issue', () => {
  test('moved to another project: a comment there is an event of the ticket under its name', async () => {
    const at = await jiraAt();
    const { issue, ref } = await at.ticket();
    const moved = at.jira.act.moveProject(issue.id, 'SHOP', 'bob');
    expect(moved.startsWith('SHOP-')).toBe(true);
    at.jira.act.comment(moved, 'Go on', 'ana');
    expect(await at.kinds()).toEqual([`comment ${ref.key} by Ana Lima`]);
  });

  for (const refusesUnknown of [true, false]) {
    test(`deleted, on a Jira that ${refusesUnknown ? 'refuses' : 'answers'} a search that names it: said once, it ends nothing, and other tickets are read as before`, async () => {
      const at = await jiraAt();
      at.jira.refusesUnknown = refusesUnknown;
      const [gone, other] = [await at.ticket(), await at.ticket()];
      at.jira.act.remove(gone.issue.id);
      at.jira.act.comment(other.issue.id, 'Go on', 'ana');
      expect(await at.kinds()).toEqual([`comment ${other.ref.key} by Ana Lima`]);
      at.jira.act.comment(other.issue.id, 'And on', 'ana');
      at.calls();
      expect(await at.kinds()).toEqual([`comment ${other.ref.key} by Ana Lima`]);
      // Not asked for again at each pass.
      expect(at.calls().filter(call => call.includes(gone.issue.id))).toEqual([]);
      expect(at.said).toEqual([`${SITE} ${gone.ref.key}: cannot be read any more. Jira does not show its issue: it was deleted, or your account may not see it now. The ticket stays as it is.`]);
      expect(findTicket(at.store, gone.ref)?.stage).toBe('triage');
    });
  }

  test('one issue that cannot be read stops no other, and where reading stopped stays', async () => {
    const at = await jiraAt();
    const [bad, good] = [await at.ticket(), await at.ticket()];
    for (const { issue } of [bad, good]) at.jira.act.comment(issue.id, 'Go on', 'ana');
    at.jira.intercept = request => (request.url.includes(`/issue/${bad.issue.id}/changelog`) ? new Response('{}') : undefined);
    await expect(at.pass()).rejects.toThrow('cannot be read');
    expect(newEvents(at.store).filter(({ kind }) => kind === 'comment').map(({ thread }) => thread)).toEqual([good.ref.key]);
    at.jira.intercept = undefined;
    expect(await at.kinds()).toEqual([`comment ${bad.ref.key} by Ana Lima`]);
  });
});

test('the reader has no call that writes to Jira', () => {
  const source = ['read.ts', 'rules.ts', 'thread.ts'].map(name => readFileSync(join(import.meta.dir, '..', 'src/poller/jira', name), 'utf8')).join('\n');
  expect(source).not.toMatch(/jira\.(?:comment|transition|link|create)\(/);
  expect(source).toMatch(/jira\.comments\(/);
});

describe('issues that cannot be read', () => {
  const PULL_COMMENTS = /\/issues\/\d+\/comments/;
  async function four() {
    const at = await jiraAt();
    const tickets = [];
    for (let n = 0; n < 4; n++) tickets.push(await at.ticket());
    return { at, tickets, last: tickets[3]!.ref };
  }
  const comments = (at: JiraAt, ref: Ref) => eventsOf(at.store, ref).filter(({ kind }) => kind === 'comment').length;

  test('GitHub refuses the pull requests of the three oldest tickets for good: the fourth is read at each pass', async () => {
    const { at, tickets, last } = await four();
    for (const { ref } of tickets.slice(0, 3)) recordThread(at.store, { tracker: REPO, key: String(at.gitHub.act.pull({ head: `wozka/${ref.key}` }).number) }, ref, 'pull-request', at.gitHub.now());
    at.sync();
    at.gitHub.intercept = ({ url }) => (PULL_COMMENTS.test(url) ? Response.json({ message: 'Not Found' }, { status: 404 }) : undefined);
    for (let n = 1; n <= 2; n++) {
      for (const { issue } of tickets) at.jira.act.comment(issue.id, 'Go on', 'ana');
      await expect(at.pass()).rejects.toThrow('404');
      expect(comments(at, last)).toBe(n);
    }
  });

  test('Jira refuses three issues: the fourth is read; control: when it gives no answer for three, the pass ends', async () => {
    const { at, tickets, last } = await four();
    let status = 403;
    at.jira.intercept = ({ url }) => (tickets.slice(0, 3).some(({ issue }) => new RegExp(`/issue/${issue.id}\\b`).test(url)) ? Response.json({ errorMessages: ['No'] }, { status }) : undefined);
    for (const { issue } of tickets) at.jira.act.comment(issue.id, 'Go on', 'ana');
    await expect(at.pass()).rejects.toThrow();
    expect(comments(at, last)).toBe(1);
    status = 503;
    for (const { issue } of tickets) at.jira.act.comment(issue.id, 'And on', 'ana');
    await expect(at.pass()).rejects.toThrow();
    expect(comments(at, last)).toBe(1);
  });
});

describe('an issue that is linked to other work', () => {
  const SPEC: Ref = { tracker: REPO, key: 'spec-export-orders' };

  test('the trigger label starts nothing while that work is open, nor when it ends, each said once; control: added again after that, it does', async () => {
    const at = await jiraAt({ mode: 'label' });
    const issue = at.jira.act.create({ by: 'bob' });
    recordTicket(at.store, SPEC);
    linkIssue(at.store, SPEC, { site: SITE, issueId: issue.id, key: issue.key });
    at.jira.act.label(issue.id, 'wozka', 'ana');
    expect(await at.kinds()).toEqual([]);
    at.jira.act.edit(issue.id, { summary: 'Export' }, 'ana');
    expect(await at.kinds()).toEqual([]);
    expect(at.said.filter(line => line.includes(issue.key))).toEqual([expect.stringContaining(`${SPEC.key} of ${REPO} works on this issue`)]);

    moveTicket(at.store, SPEC, 'triage', 'ended');
    const ended = Date.parse(findTicket(at.store, SPEC)!.changedAt) + at.reader.memory.offset;
    at.jira.clockTo(Math.max(ended, Date.parse(at.jira.now())) + 5000);
    // A change of something else brings the issue up again.
    at.jira.act.move(issue.id, 'In Progress', 'ana');
    expect(await at.kinds()).toEqual([]);
    expect(findTicket(at.store, { tracker: SITE, key: issue.key })).toBeUndefined();

    at.jira.act.unlabel(issue.id, 'wozka', 'ana');
    at.jira.act.label(issue.id, 'wozka', 'ana');
    expect(await at.kinds()).toEqual([`triggered ${issue.key} by Ana Lima`]);
  });
});
