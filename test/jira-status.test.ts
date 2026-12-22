// The status of a ticket's issue in Jira at the factory's two moments: docs/jira.md. The rule on plain data, then the step
// against the stand-in for Jira. Escape tests are marked, each with its control.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { DEFAULT_STATUS, type StatusNames } from '../src/config/machine.ts';
import { moveStatus } from '../src/host-steps/host-steps.ts';
import { decideMove } from '../src/jira/move.ts';
import type { JiraStatus, JiraTransition, StatusCategory } from '../src/jira/types.ts';
import { recordDeveloperSpecIn } from '../src/spec/records.ts';
import { linkIssue } from '../src/state/jira.ts';
import { findTicket, moveTicket, recordTicket } from '../src/state/tickets.ts';
import { REPO } from './ticket-factory.ts';
import { JIRA_TICKET, SITE, ticketAtJira, type TicketAtJira } from './ticket-at-jira.ts';

setDefaultTimeout(90_000);

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});
async function ticket(more: Parameters<typeof ticketAtJira>[0] = {}) {
  const at = await ticketAtJira(more);
  stops.push(at.stop);
  return at;
}
const messageOf = (call: Promise<unknown>) => call.then(() => '', (error: Error) => error.message);
const statusOf = (at: TicketAtJira) => at.jira.issue(at.issue.id).status;
const NAMES: StatusNames = { started: [...DEFAULT_STATUS.started], review: [...DEFAULT_STATUS.review] };

describe('the rule, on plain data', () => {
  const status = (name: string, category: StatusCategory): JiraStatus => ({ id: name, name, category });
  const to = (name: string, category: StatusCategory, asks: string[] = []): JiraTransition => ({ id: `to-${name}`, name: `Go to ${name}`, to: status(name, category), asks });
  const [TODO, PROGRESS, REVIEW, DONE] = [status('To Do', 'new'), status('In Progress', 'indeterminate'), status('In Review', 'indeterminate'), status('Done', 'done')];
  const ALL = [to('To Do', 'new'), to('In Progress', 'indeterminate'), to('In Review', 'indeterminate'), to('Done', 'done')];

  test('from an earlier category to a later one, and within one only at review from where started put it', () => {
    expect(decideMove(TODO, ALL, 'started', NAMES)).toMatchObject({ result: 'move', transition: { to: { name: 'In Progress' } } });
    expect(decideMove(TODO, ALL, 'review', NAMES)).toMatchObject({ result: 'move', transition: { to: { name: 'In Review' } } });
    expect(decideMove(PROGRESS, ALL, 'review', NAMES)).toMatchObject({ result: 'move', transition: { to: { name: 'In Review' } } });
    expect(decideMove(PROGRESS, ALL, 'started', NAMES)).toEqual({ result: 'already' });
    expect(decideMove(REVIEW, ALL, 'started', NAMES)).toEqual({ result: 'further' });
    expect(decideMove(status('Testing', 'indeterminate'), ALL, 'review', NAMES)).toEqual({ result: 'further' });
    expect(decideMove(DONE, ALL, 'started', NAMES)).toEqual({ result: 'further' });
  });

  test('the names in their order, without case or white space, and by the status and not by the transition', () => {
    const transitions = [to('Code Review', 'indeterminate'), to(' review ', 'indeterminate'), { ...to('Blocked', 'indeterminate'), name: 'In Review' }];
    expect(decideMove(PROGRESS, transitions, 'review', NAMES)).toMatchObject({ result: 'move', transition: { to: { name: ' review ' } } });
  });

  test('never backwards, also when a name of the list is of an earlier category', () => {
    expect(decideMove(PROGRESS, [to('Selected', 'new')], 'review', { ...NAMES, review: ['Selected'] })).toEqual({ result: 'no-transition', done: [], asks: [] });
    // Within "To do" too, only at review from a status that `started` names.
    const early = { started: ['Selected'], review: ['Planned'] };
    expect(decideMove(TODO, [to('Selected', 'new')], 'started', early)).toMatchObject({ result: 'no-transition' });
    expect(decideMove(status('Selected', 'new'), [to('Planned', 'new')], 'review', early)).toMatchObject({ result: 'move' });
  });

  test('a transition to done or one that asks for a field is not taken, and another to the same name is', () => {
    expect(decideMove(TODO, [to('In Review', 'done')], 'review', NAMES)).toEqual({ result: 'no-transition', done: ['In Review'], asks: [] });
    expect(decideMove(TODO, [to('In Review', 'indeterminate', ['Reviewer'])], 'review', NAMES)).toEqual({ result: 'no-transition', done: [], asks: [{ name: 'In Review', fields: ['Reviewer'] }] });
    expect(decideMove(TODO, [to('In Review', 'indeterminate', ['Reviewer']), { ...to('In Review', 'indeterminate'), id: 'plain' }], 'review', NAMES)).toMatchObject({ result: 'move', transition: { id: 'plain' } });
  });
});

describe('the step, against the stand-in for Jira', () => {
  test('started, then review: one transition each by the name of the status, nothing goes to GitHub, and the stage follows', async () => {
    const at = await ticket({ stage: 'spec' });
    at.gitHub.requests.length = 0;
    expect(await moveStatus(at.options, JIRA_TICKET, 'started')).toMatchObject({ ticket: `${SITE}/PLAT-7`, looked: ['In Progress'], projects: [], issue: { key: 'PLAT-7', result: 'moved', from: 'To Do', to: 'In Progress' } });
    expect(statusOf(at)).toBe('In Progress');
    expect(findTicket(at.store, JIRA_TICKET)?.stage).toBe('build');
    // Asked twice: nothing is sent.
    at.jira.requests.length = 0;
    expect((await moveStatus(at.options, JIRA_TICKET, 'started')).issue).toMatchObject({ result: 'already' });
    expect(at.writes()).toEqual([]);
    expect((await moveStatus(at.options, JIRA_TICKET, 'review')).issue).toMatchObject({ result: 'moved', from: 'In Progress', to: 'In Review' });
    expect(statusOf(at)).toBe('In Review');
    expect(at.said()).toEqual([]);
    expect(at.gitHub.requests).toEqual([]);
  });

  test('a person moved it further: it stays, nothing is posted, and the result says so', async () => {
    const at = await ticket();
    at.jira.projects.get('PLAT')!.statuses.push({ id: '900', name: 'Testing', category: 'indeterminate' });
    at.jira.act.move(at.issue.id, 'Testing', 'bob');
    at.jira.requests.length = 0;
    expect((await moveStatus(at.options, JIRA_TICKET, 'review')).issue).toMatchObject({ result: 'further', from: 'Testing' });
    expect(statusOf(at)).toBe('Testing');
    expect(at.writes()).toEqual([]);
  });

  test('escape: a name that means done is not taken, and the comment says why; control: in "In Progress" it is', async () => {
    const at = await ticket({ config: '    status: { review: Released }\n', status: 'In Progress' });
    const plat = at.jira.projects.get('PLAT')!;
    plat.statuses.push({ id: '901', name: 'Released', category: 'done' });
    plat.transitions.push({ id: '51', name: 'Release', to: 'Released' });
    expect((await moveStatus(at.options, JIRA_TICKET, 'review')).issue).toMatchObject({ result: 'no-transition', from: 'In Progress' });
    expect(statusOf(at)).toBe('In Progress');
    expect(at.said()).toHaveLength(1);
    expect(at.said()[0]).toContain('"Released" counts as done here, and the factory does not move a ticket to done.');
    plat.statuses.find(({ name }) => name === 'Released')!.category = 'indeterminate';
    expect((await moveStatus(at.options, JIRA_TICKET, 'review')).issue).toMatchObject({ result: 'moved', to: 'Released' });
  });

  test('no such status: one comment names those it looked for, also when repeated, and the stage moves as if it had', async () => {
    const at = await ticket({ stage: 'spec' });
    const plat = at.jira.projects.get('PLAT')!;
    plat.transitions = plat.transitions.filter(({ to }) => to === 'Done');
    expect((await moveStatus(at.options, JIRA_TICKET, 'started')).issue).toMatchObject({ result: 'no-transition', from: 'To Do' });
    expect(findTicket(at.store, JIRA_TICKET)?.stage).toBe('build');
    expect(await moveStatus(at.options, JIRA_TICKET, 'review')).toMatchObject({ issue: { result: 'no-transition' } });
    await moveStatus(at.options, JIRA_TICKET, 'review');
    await moveStatus(at.options, JIRA_TICKET, 'started');
    expect(at.said()).toHaveLength(2);
    expect(at.said()[1]).toContain('"In Review", "Review" or "Code Review"');
    expect(statusOf(at)).toBe('To Do');
  });

  test('a transition that asks for a field is not taken, and the comment names the field', async () => {
    const at = await ticket();
    const review = at.jira.projects.get('PLAT')!.transitions.find(({ to }) => to === 'In Review')!;
    review.asks = [{ id: 'customfield_10011', name: 'Reviewer' }];
    expect((await moveStatus(at.options, JIRA_TICKET, 'review')).issue).toMatchObject({ result: 'no-transition' });
    expect(at.said()[0]).toContain('asks for the field "Reviewer"');
    // The control: with a default it is taken.
    review.asks = [{ id: 'customfield_10011', name: 'Reviewer', hasDefault: true }];
    expect((await moveStatus(at.options, JIRA_TICKET, 'review')).issue).toMatchObject({ result: 'moved' });
  });

  test('Jira refuses the call for the transitions, or gives no answer: the step fails with the reason, the stage stays, and repeating it does the rest', async () => {
    const at = await ticket({ stage: 'spec' });
    for (const answer of [() => Response.json({ errorMessages: ['No access here.'] }, { status: 403 }), () => new Response('', { status: 500 })]) {
      at.jira.intercept = request => (request.url.includes('/transitions') ? answer() : undefined);
      expect(await messageOf(moveStatus(at.options, JIRA_TICKET, 'started'))).toMatch(/No access here|500/);
      expect(findTicket(at.store, JIRA_TICKET)?.stage).toBe('spec');
    }
    at.jira.intercept = undefined;
    expect((await moveStatus(at.options, JIRA_TICKET, 'started')).issue).toMatchObject({ result: 'moved' });
    expect(findTicket(at.store, JIRA_TICKET)?.stage).toBe('build');
  });

  test('a moment switched off asks Jira nothing', async () => {
    const at = await ticket({ config: '    status: { started: [] }\n' });
    expect(await moveStatus(at.options, JIRA_TICKET, 'started')).toMatchObject({ nothing: 'off', looked: [] });
    expect(at.jira.requests).toEqual([]);
  });

  test('a linked issue of a terminal spec moves, with its comment there; without one nothing is sent', async () => {
    const at = await ticket();
    const terminal = { tracker: REPO, key: 'spec-export-orders' };
    recordTicket(at.store, terminal);
    moveTicket(at.store, terminal, 'triage', 'spec');
    const { branch } = await at.open(terminal);
    at.store.transaction(db => recordDeveloperSpecIn(db, terminal, { repo: REPO, branch, commit: 'c'.repeat(40), change: 'export-orders', then: 'story-build' }));
    at.jira.requests.length = 0;
    expect(await moveStatus(at.options, terminal, 'started')).toMatchObject({ nothing: 'no-issue' });
    expect(at.jira.requests).toEqual([]);
    expect(findTicket(at.store, terminal)?.stage).toBe('build');
    linkIssue(at.store, terminal, { site: SITE, issueId: at.issue.id, key: 'PLAT-7' });
    const moved = await moveStatus(at.options, terminal, 'started');
    expect(moved.issue).toMatchObject({ key: 'PLAT-7', result: 'moved', to: 'In Progress' });
    expect(moved.nothing).toBeUndefined();
    at.jira.projects.get('PLAT')!.transitions = [];
    expect((await moveStatus(at.options, terminal, 'review')).issue).toMatchObject({ result: 'no-transition' });
    expect(at.said()).toHaveLength(1);
    expect(findTicket(at.store, terminal)?.stage).toBe('review');
  });
});
