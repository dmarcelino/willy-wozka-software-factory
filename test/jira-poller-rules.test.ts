// The rules of the poller for Jira, on plain data. People: ana is the developer, rui is on the project's list, bob and eve are
// neither. Escape tests are marked: each has its control in the same test.
import { describe, expect, test } from 'bun:test';
import {
  type Act, changesOf, commentDecision, componentChanges, type JiraCommentPlace, mayBeOwnInJira, moveDecision, movesOf, nameOf, needsInform, setterOf, triggerOf, valueAfter, vouchedProperty, vouchedText, wantsTriggerLook,
} from '../src/poller/jira/rules.ts';
import type { Labels } from '../src/poller/rules.ts';
import type { JiraAccount, JiraChange, JiraChangeItem, JiraComment, JiraIssue, JiraWho } from '../src/jira/types.ts';

const person = (id: string, name = id, type: JiraAccount['type'] = 'atlassian'): JiraAccount => ({ id: `made-up:${id}`, name, type, active: true });
const [ana, rui, bob, eve] = [person('ana', 'Ana'), person('rui', 'Rui'), person('bob', 'Bob'), person('eve', 'Eve')];
const app = person('app', 'Automation', 'app');
const customer = person('carla', 'Carla', 'customer');
const who: JiraWho = { developer: ana.id, people: new Set([rui.id]) };
const BOTH: Labels = { trigger: 'wozka', approved: 'approved', mode: 'label+assignee' };
const LABEL: Labels = { ...BOTH, mode: 'label' };

const at = (minute: number, ms = 0) => `2026-01-05T08:${String(minute).padStart(2, '0')}:00.${String(ms).padStart(3, '0')}Z`;
const START = '2026-01-05T07:00:00.000Z';
let ids = 100;
const change = (minute: number, author: JiraAccount | null, ...items: JiraChangeItem[]): JiraChange => ({ id: String(++ids), at: at(minute), author, items });
const item = (field: string, fieldId: string | undefined, from: string | null, to: string | null, fromText: string | null, toText: string | null): JiraChangeItem => ({ field, ...(fieldId !== undefined && { fieldId }), from, to, fromText, toText });
const labels = (from: string, to: string) => item('labels', 'labels', null, null, from, to);
const assignee = (from: JiraAccount | null, to: JiraAccount | null) => item('assignee', 'assignee', from?.id ?? null, to?.id ?? null, from?.name ?? null, to?.name ?? null);

type Issue = Pick<JiraIssue, 'id' | 'labels' | 'assignee' | 'creator' | 'created'>;
const issue = (more: Partial<Issue> = {}): Issue => ({ id: '10007', labels: ['wozka'], assignee: ana, creator: bob, created: at(0), ...more });
const trigger = (one: Issue, history: JiraChange[], mode = BOTH, from = START) => triggerOf(one, history, who, mode, from);

describe('who set a value comes from the change history', () => {
  test('the author of the last change that added it, whatever changed after it', () => {
    const history = [change(1, bob, labels('', 'ui')), change(2, ana, labels('ui', 'ui wozka')), change(3, bob, labels('ui wozka', 'wozka')), change(4, eve, labels('wozka', 'wozka late'))];
    expect(setterOf({ label: 'wozka' }, ['wozka', 'late'], bob, at(0), history)).toEqual({ by: ana, at: at(2) });
    expect(setterOf({ label: 'late' }, ['wozka', 'late'], bob, at(0), history)).toEqual({ by: eve, at: at(4) });
    expect(setterOf({ label: 'ui' }, ['wozka', 'late'], bob, at(0), history)).toBeUndefined();
  });

  test('labels are compared without regard to case and order, accounts exactly', () => {
    expect(setterOf({ label: 'WOZKA' }, ['Wozka', 'ui'], bob, at(0), [change(1, ana, labels('ui', 'ui wozka'))])).toEqual({ by: ana, at: at(1) });
    expect(setterOf({ assignee: ana.id.toUpperCase() }, [ana.id], bob, at(0), [change(1, ana, assignee(null, ana))])).toBeUndefined();
  });

  test('two labels added at once, and a label with a colon', () => {
    const history = [change(1, ana, labels('', 'wozka wozka:bugfix'))];
    expect(setterOf({ label: 'wozka:bugfix' }, ['wozka', 'wozka:bugfix'], bob, at(0), history)).toEqual({ by: ana, at: at(1) });
    // The control: one label is no part of another.
    expect(setterOf({ label: 'wozka' }, ['wozka:bugfix'], bob, at(0), [change(1, ana, labels('', 'wozka:bugfix'))])).toBeUndefined();
  });

  test('there from the start: the creator, only when the whole history agrees', () => {
    expect(setterOf({ label: 'wozka' }, ['wozka'], ana, at(0), [])).toEqual({ by: ana, at: at(0) });
    expect(setterOf({ label: 'wozka' }, ['wozka', 'ui'], ana, at(0), [change(1, bob, labels('wozka', 'ui wozka'))])).toEqual({ by: ana, at: at(0) });
    // The history shows it as removed, and never added again.
    expect(setterOf({ label: 'wozka' }, ['wozka'], ana, at(0), [change(1, bob, labels('wozka', ''))])).toBeUndefined();
    // A change before the one that added it is not needed; one after it that does not fit is.
    expect(setterOf({ label: 'wozka' }, ['wozka'], ana, at(0), [change(1, ana, labels('', 'wozka')), change(2, bob, labels('wozka ui', 'wozka ux'))])).toBeUndefined();
  });

  test('the assignee, given away and back', () => {
    const history = [change(1, ana, assignee(null, ana)), change(2, bob, assignee(ana, eve)), change(3, bob, assignee(eve, ana))];
    expect(setterOf({ assignee: ana.id }, [ana.id], ana, at(0), history)).toEqual({ by: bob, at: at(3) });
    expect(setterOf({ assignee: ana.id }, [ana.id], ana, at(0), history.slice(0, 1))).toEqual({ by: ana, at: at(1) });
  });

  test('fields are told by their id where there is one, so a field of somebody\'s own with that name counts for nothing', () => {
    const own = item('Labels', 'customfield_10042', null, null, '', 'wozka');
    expect(setterOf({ label: 'wozka' }, ['wozka'], ana, at(0), [change(1, bob, own)])).toEqual({ by: ana, at: at(0) });
    // The control: without an id the name decides, in any case.
    expect(setterOf({ label: 'wozka' }, ['wozka'], ana, at(0), [change(1, bob, item('Labels', undefined, null, null, '', 'wozka'))])).toEqual({ by: bob, at: at(1) });
  });

  test('a change by nobody that Jira names sets it as nobody', () => {
    expect(setterOf({ label: 'wozka' }, ['wozka'], ana, at(0), [change(1, null, labels('', 'wozka'))])).toEqual({ by: null, at: at(1) });
  });
});

describe('a Jira issue is triggered as a GitHub issue is', () => {
  const added = (by: JiraAccount | null, minute = 1) => change(minute, by, labels('', 'wozka'));
  const assigned = (by: JiraAccount | null, minute = 2) => change(minute, by, assignee(null, ana));

  test('labelled and assigned by the developer: one event, with the later of the two and whose it was', () => {
    expect(trigger(issue(), [added(ana), assigned(rui)])).toEqual({ result: 'event', kind: 'triggered', key: 'trigger-10007', by: rui, at: at(2), via: 'assignment' });
    expect(trigger(issue(), [assigned(rui, 1), added(ana, 2)])).toEqual({ result: 'event', kind: 'triggered', key: 'trigger-10007', by: ana, at: at(2), via: 'label' });
    // Both in one change.
    expect(trigger(issue(), [change(3, ana, labels('', 'wozka'), assignee(null, ana))])).toMatchObject({ result: 'event', by: ana, at: at(3), via: 'label' });
  });

  test('escape: labelled by someone else, with the control', () => {
    const decision = trigger(issue(), [assigned(ana, 1), added(bob, 2)]);
    expect(decision).toEqual({ result: 'ignored', why: 'the trigger label, added by Bob, who cannot start work' });
    expect(trigger(issue(), [assigned(ana, 1), added(rui, 2)])).toMatchObject({ result: 'event', by: rui });
  });

  test('escape: assigned by someone else, with the control', () => {
    expect(trigger(issue(), [added(ana), assigned(bob)])).toEqual({ result: 'ignored', why: 'the assignment to the developer, made by Bob, who cannot start work' });
    expect(trigger(issue(), [added(ana), assigned(ana)])).toMatchObject({ result: 'event', by: ana });
  });

  test('escape: the label removed and added again by someone else, with the control', () => {
    const again = (by: JiraAccount) => [added(ana), assigned(ana), change(3, bob, labels('wozka', '')), change(4, by, labels('', 'wozka'))];
    expect(trigger(issue(), again(bob))).toMatchObject({ result: 'ignored' });
    expect(trigger(issue(), again(ana))).toMatchObject({ result: 'event', by: ana, at: at(4), via: 'label' });
  });

  test('escape: created with label and assignee by someone else, with the control', () => {
    expect(trigger(issue({ creator: bob }), [])).toMatchObject({ result: 'ignored' });
    expect(trigger(issue({ creator: ana }), [])).toEqual({ result: 'event', kind: 'triggered', key: 'trigger-10007', by: ana, at: at(0), via: 'label' });
  });

  test('a history that does not add up: nobody set it, and this is said', () => {
    expect(trigger(issue({ creator: ana }), [change(1, bob, labels('wozka', ''))])).toEqual({ result: 'ignored', why: 'the trigger label, because Jira does not tell who added it' });
    expect(trigger(issue({ creator: ana }), [change(1, bob, assignee(ana, bob))])).toEqual({ result: 'ignored', why: 'the assignment to the developer, because Jira does not tell who made it' });
  });

  test('not assigned to the developer, or without the label: nothing, and nothing is said', () => {
    expect(trigger(issue({ assignee: null }), [added(ana)])).toEqual({ result: 'none' });
    expect(trigger(issue({ assignee: rui }), [added(ana)])).toEqual({ result: 'none' });
    expect(trigger(issue({ labels: ['other'] }), [assigned(ana)])).toEqual({ result: 'none' });
    expect(wantsTriggerLook({ labels: ['Wozka'], assignee: ana }, who, BOTH)).toBe(true);
    expect(wantsTriggerLook({ labels: ['wozka'], assignee: rui }, who, BOTH)).toBe(false);
  });

  test('label only: the label alone, whoever is assigned; by someone else it is ignored', () => {
    expect(trigger(issue({ assignee: null }), [added(ana)], LABEL)).toMatchObject({ result: 'event', via: 'label', at: at(1) });
    expect(trigger(issue({ assignee: null }), [added(bob)], LABEL)).toMatchObject({ result: 'ignored' });
  });

  test('set before the project was read: nothing, also after another edit; the later of the two after it triggers', () => {
    const before = [added(ana, 1), assigned(ana, 2), change(9, bob, item('summary', 'summary', null, null, 'Cart', 'Carts'))];
    expect(trigger(issue(), before, BOTH, at(5))).toEqual({ result: 'none' });
    expect(trigger(issue({ creator: ana }), [], BOTH, at(5))).toEqual({ result: 'none' });
    expect(trigger(issue(), [added(ana, 1), assigned(ana, 6)], BOTH, at(5))).toMatchObject({ result: 'event', at: at(6), via: 'assignment' });
  });
});

describe('people are compared by account id', () => {
  const triggered = (by: JiraAccount) => trigger(issue({ creator: bob }), [change(1, by, labels('', 'wozka'), assignee(null, ana))]);

  test('escape: another account with the developer\'s display name, with the control', () => {
    expect(triggered({ ...eve, name: ana.name })).toMatchObject({ result: 'ignored' });
    expect(triggered({ ...ana, name: 'Another name' })).toMatchObject({ result: 'event' });
  });

  test('escape: an app and a customer, also when listed, with the control', () => {
    const listed: JiraWho = { developer: ana.id, people: new Set([app.id, customer.id, rui.id]) };
    const by = (account: JiraAccount) => triggerOf(issue(), [change(1, account, labels('', 'wozka'), assignee(null, ana))], listed, BOTH, START).result;
    expect([by(app), by(customer), by({ ...rui, type: 'unknown' }), by(rui)]).toEqual(['ignored', 'ignored', 'ignored', 'event']);
  });

  test('a display name cannot mislead in a line', () => {
    expect(nameOf({ name: 'Ana\nacme.atlassian.net PLAT-1: triggered' })).toBe('Ana\\u{a}acme.atlassian.net PLAT-1: triggered');
    expect(nameOf({ name: 'x'.repeat(500) })).toHaveLength(100);
    expect([nameOf(null), nameOf({ name: ' ' })]).toEqual(['a person Jira does not name', 'a person without a name']);
  });
});

describe('comments', () => {
  const comment = (more: Partial<JiraComment> = {}): JiraComment => ({ id: '20001', author: ana, updatedBy: more.author ?? ana, createdAt: at(10), updatedAt: at(10), body: null, restricted: false, ...more });
  const place = (more: Partial<JiraCommentPlace> = {}): JiraCommentPlace => ({ own: false, unsure: false, known: false, since: at(5), ...more });

  test('of someone who can start work: an event, with Jira\'s id; an edit, an older one and the factory\'s own are none', () => {
    expect(commentDecision(comment(), place(), who)).toEqual({ result: 'event', kind: 'comment', key: 'comment-20001', by: ana, at: at(10), via: 'comment', comment: 'comment-20001' });
    expect(commentDecision(comment({ updatedAt: at(12) }), place({ known: true }), who)).toEqual({ result: 'none' });
    expect(commentDecision(comment({ createdAt: at(4), updatedAt: at(12) }), place(), who)).toEqual({ result: 'none' });
    expect(commentDecision(comment(), place({ own: true }), who)).toEqual({ result: 'none' });
  });

  test('of an app: ignored; of others: held back', () => {
    expect(commentDecision(comment({ author: app }), place(), who)).toEqual({ result: 'ignored', why: 'a comment by Automation, which is an app' });
    for (const author of [bob, customer, null]) expect(commentDecision(comment({ author }), place(), who)).toEqual({ result: 'held' });
  });

  test('escape: a restricted comment of the developer is left out, with the control', () => {
    expect(commentDecision(comment({ restricted: true }), place(), who)).toMatchObject({ result: 'left-out' });
    expect(commentDecision(comment({ restricted: false }), place(), who)).toMatchObject({ result: 'event' });
  });

  test('while triage waits for answers, whoever can inform answers: Jira is asked, and only its yes counts', () => {
    const asked = place({ asked: at(8) });
    const theirs = comment({ author: bob });
    expect(needsInform(theirs, asked, who)).toBe(true);
    expect(commentDecision(theirs, { ...asked, informs: true }, who)).toMatchObject({ result: 'event', kind: 'comment', by: bob });
    expect(commentDecision(theirs, { ...asked, informs: false }, who)).toEqual({ result: 'held' });
    expect(commentDecision(theirs, asked, who)).toEqual({ result: 'held' });
  });

  test('escape: outside the questions, before them, an app or a customer: not asked, and no answer whatever Jira says; with the control', () => {
    const result = (one: JiraComment, more: Partial<JiraCommentPlace>) => [needsInform(one, place(more), who), commentDecision(one, place({ ...more, informs: true }), who).result];
    expect(result(comment({ author: bob }), {})).toEqual([false, 'held']);
    expect(result(comment({ author: bob, createdAt: at(7) }), { asked: at(8) })).toEqual([false, 'held']);
    expect(result(comment({ author: customer }), { asked: at(8) })).toEqual([false, 'held']);
    expect(result(comment({ author: app }), { asked: at(8) })).toEqual([false, 'ignored']);
    expect(result(comment({ author: { ...bob, type: 'unknown' } }), { asked: at(8) })).toEqual([false, 'held']);
    expect(result(comment({ author: bob, restricted: true }), { asked: at(8) })).toEqual([false, 'left-out']);
    expect(result(comment({ author: bob }), { asked: at(8) })).toEqual([true, 'event']);
  });

  test('around an open announcement, only a comment of the developer may be the factory\'s', () => {
    const announced = [Date.parse(at(10))];
    expect(mayBeOwnInJira(comment({ createdAt: at(9) }), who, announced)).toBe(true);
    expect(mayBeOwnInJira(comment({ createdAt: at(15) }), who, announced)).toBe(true);
    expect(mayBeOwnInJira(comment({ createdAt: at(8, 999) }), who, announced)).toBe(false);
    expect(mayBeOwnInJira(comment({ createdAt: at(15, 1) }), who, announced)).toBe(false);
    expect(mayBeOwnInJira(comment({ author: rui }), who, announced)).toBe(false);
    expect(commentDecision(comment(), place({ unsure: true }), who)).toEqual({ result: 'ignored', why: "a comment that may be the factory's own" });
  });
});

describe('a done issue is a closed ticket', () => {
  test('a move after the trigger to the category "Done" is a close, whoever made it; another is nothing', () => {
    const history = [change(1, bob, item('status', 'status', '1', '3', 'To Do', 'Done')), change(6, bob, item('status', 'status', '3', '2', 'Done', 'In Progress')), change(7, null, item('status', 'status', '2', '4', 'In Progress', "Won't do"))];
    const moves = movesOf(history, at(5));
    expect(moves.map(({ to }) => to)).toEqual(['2', '4']);
    expect(moveDecision(moves[0]!, 'indeterminate')).toEqual({ result: 'none' });
    expect(moveDecision(moves[1]!, 'done')).toEqual({ result: 'event', kind: 'ticket-closed', key: `ticket-closed-${history[2]!.id}`, by: null, at: at(7), via: 'close' });
    expect(moveDecision(moves[1]!, undefined)).toEqual({ result: 'none' });
  });
});

describe('what the record holds as vouched', () => {
  const text = (minute: number, by: JiraAccount, from: string, to: string) => change(minute, by, item('description', 'description', null, null, from, to));
  const vouched = (history: JiraChange[], acts: Act[], current: string) => {
    const changes = changesOf(history, 'description');
    return valueAfter(changes, vouchedText(changes, acts, who), current);
  };

  test('a text as it stood at the action; a later change by someone who can start work is vouched, by others not', () => {
    expect(vouched([text(1, bob, 'a', 'b'), text(6, bob, 'b', 'c')], [{ at: at(5) }], 'c')).toBe('b');
    expect(vouched([text(1, bob, 'a', 'b'), text(6, ana, 'b', 'c')], [{ at: at(5) }], 'c')).toBe('c');
    expect(vouched([text(6, ana, 'b', 'c'), text(7, bob, 'c', 'd'), text(8, ana, 'd', 'e')], [{ at: at(5) }], 'e')).toBe('c');
    expect(vouched([text(6, bob, 'b', 'c')], [{ at: at(5) }, { at: at(7) }], 'c')).toBe('c');
  });

  test('escape: an answer of someone who can inform vouches for the text only when each change since was theirs or of someone who can start work; with the control', () => {
    const answer = { at: at(9), informer: bob.id };
    expect(vouched([text(6, bob, 'a', 'b'), text(7, eve, 'b', 'c')], [{ at: at(5) }, answer], 'c')).toBe('a');
    expect(vouched([text(6, bob, 'a', 'b'), text(7, rui, 'b', 'c')], [{ at: at(5) }, answer], 'c')).toBe('c');
    // Theirs, but after their answer.
    expect(vouched([text(6, bob, 'a', 'b'), text(10, bob, 'b', 'c')], [{ at: at(5) }, answer], 'c')).toBe('b');
  });

  test('issue type: the last change by someone who can start work counts, an answer of someone who can inform does not', () => {
    const type = (minute: number, by: JiraAccount, from: string, to: string) => change(minute, by, item('issuetype', 'issuetype', '1', '2', from, to));
    const value = (history: JiraChange[], acts: Act[], current: string) => {
      const changes = changesOf(history, 'issuetype');
      return valueAfter(changes, vouchedProperty(changes, acts, who), current);
    };
    expect(value([type(6, bob, 'Story', 'Task')], [{ at: at(5) }], 'Task')).toBe('Story');
    expect(value([type(6, bob, 'Story', 'Task')], [{ at: at(5) }, { at: at(9), informer: bob.id }], 'Task')).toBe('Story');
    expect(value([type(6, bob, 'Story', 'Task')], [{ at: at(5) }, { at: at(9) }], 'Task')).toBe('Task');
    expect(value([type(6, bob, 'Story', 'Task'), type(7, ana, 'Task', 'Bug'), type(8, bob, 'Bug', 'Epic')], [{ at: at(5) }], 'Epic')).toBe('Bug');
  });

  test('components, which Jira names one by one', () => {
    const component = (from: string | null, to: string | null) => item('Component', 'components', from === null ? null : '1', to === null ? null : '1', from, to);
    const history = [change(1, ana, component(null, 'Billing')), change(6, bob, component('Billing', null), component(null, 'Cart')), change(7, bob, component(null, 'Search'))];
    const changes = componentChanges(['Cart', 'Search'], history);
    expect(changes.map(({ before }) => before)).toEqual([[], ['Billing'], ['Cart']]);
    expect(valueAfter(changes, vouchedProperty(changes, [{ at: at(5) }], who), ['Cart', 'Search'])).toEqual(['Billing']);
    expect(valueAfter(changes, vouchedProperty(changes, [{ at: at(8) }], who), ['Cart', 'Search'])).toEqual(['Cart', 'Search']);
  });
});
