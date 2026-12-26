// Who counts, on plain data. Ids, logins and times are made up.
import { describe, expect, test } from 'bun:test';
import type { Account } from '../src/github/api.ts';
import type { CommentItem, IssueEventItem, IssueItem, ReviewItem } from '../src/poller/items.ts';
import { commentDecision, type CommentPlace, isApprovalText, type Labels, mayBeOwn, reviewDecision, reviewNeedsRights, type TextHistory, textChanges, threadEventOf, triggerOf, wantsTriggerLook, type Who } from '../src/poller/rules.ts';

const ana: Account = { id: 501, login: 'ana', bot: false };
const rui: Account = { id: 502, login: 'rui-acme', bot: false };
const bob: Account = { id: 503, login: 'bob', bot: false };
const bot: Account = { id: 504, login: 'ci-bot[bot]', bot: true };
const who: Who = { developer: ana.id, people: new Set([rui.id]) };
const both: Labels = { trigger: 'wozka', approved: 'approved', mode: 'label+assignee' };
const labelOnly: Labels = { ...both, mode: 'label' };

let next = 9000;
const at = (second: number) => `2026-01-05T08:00:${String(second).padStart(2, '0')}Z`;
const event = (kind: string, more: Partial<IssueEventItem> = {}): IssueEventItem => ({
  id: ++next, event: kind, actor: ana, at: at(next % 60), number: 12, issueId: 70012, isPull: false, merged: false, ...more,
});
const issue = (more: Partial<IssueItem> = {}): IssueItem => ({
  id: 70012, number: 12, isPull: false, title: 'Cart', body: 'Add a cart', author: bob, labels: ['wozka'], assignees: [ana.id], state: 'open', updatedAt: at(30), ...more,
});
const labelled = (by: Account | null = ana, label = 'wozka') => event('labeled', { actor: by, label });
const assigned = (by: Account | null = ana, to: Account = ana, assigner: Account | undefined = by ?? undefined) => event('assigned', { actor: by, assignee: to, assigner });

describe('who changed the title and text since the action', () => {
  // The action is at second 10.
  const since = at(10);
  const edit = (second: number, by: Account | null) => ({ at: at(second), by });
  const renamed = (second: number, actor: Account | null) => event('renamed', { actor, at: at(second) });
  const changes = (more: Partial<TextHistory> = {}, of: Who = who) => textChanges({ edits: { edits: [], more: false }, events: [], moreEvents: false, updatedAt: since, ...more }, since, of);
  const edits = (...all: ReturnType<typeof edit>[]) => ({ edits: { edits: all, more: false }, updatedAt: at(50) });

  test('no edit and no change of the title since: taken, whoever changed it before, and whatever else happened since', () => {
    expect(changes()).toBeUndefined();
    expect(changes({ ...edits(edit(9, bob)), events: [renamed(8, bob), event('labeled', { actor: bob, label: 'ui', at: at(20) })] })).toBeUndefined();
  });

  test('all since by people who can start work: taken', () => {
    expect(changes({ ...edits(edit(30, ana), edit(20, rui)), events: [renamed(25, rui)] })).toBeUndefined();
  });

  test('one since by somebody else, a bot, the app of the factory, or nobody named: the first such change', () => {
    for (const by of [bob, bot, null]) {
      expect(changes(edits(edit(20, by)))).toEqual({ at: at(20), by });
      expect(changes({ events: [renamed(20, by)] })).toEqual({ at: at(20), by });
    }
    // Hidden behind later ones by the developer.
    expect(changes(edits(edit(40, ana), edit(30, bob), edit(20, bot), edit(15, ana)))).toEqual({ at: at(20), by: bot });
    // On the list by a mistake: a bot and an app still vouch for nothing.
    expect(changes(edits(edit(20, bot)), { ...who, people: new Set([bot.id]) })).toEqual({ at: at(20), by: bot });
    expect(changes(edits(edit(20, bob)), { ...who, people: new Set([bob.id]), apps: new Set([bob.id]) })).toEqual({ at: at(20), by: bob });
    expect(changes(edits(edit(20, bob)), { ...who, people: new Set([bob.id]) })).toBeUndefined();
  });

  test('in the second of the action: counts as after it', () => {
    expect(changes(edits(edit(10, bob)))).toEqual({ at: since, by: bob });
    expect(changes({ events: [renamed(10, bob)] })).toEqual({ at: since, by: bob });
    expect(changes(edits(edit(10, ana)))).toBeUndefined();
  });

  test('more edits than were read: waits when the oldest one read is not before the action, and is taken when it is', () => {
    const many = (...all: ReturnType<typeof edit>[]) => ({ edits: { edits: all, more: true }, updatedAt: at(50) });
    expect(changes(many(edit(30, ana), edit(20, ana)))).toEqual({ at: at(50) });
    expect(changes(many(edit(30, ana), edit(10, ana)))).toEqual({ at: at(50) });
    expect(changes(many())).toEqual({ at: at(50) });
    expect(changes(many(edit(30, ana), edit(9, bob)))).toBeUndefined();
    // Not newest first: what was not read can be newer.
    expect(changes(many(edit(9, bob), edit(30, ana)))).toEqual({ at: at(50) });
    expect(changes(many(edit(30, bob), edit(20, ana)))).toEqual({ at: at(30), by: bob });
  });

  test('more events than were read: waits when anything changed after the action, as a change of the title can be missing', () => {
    expect(changes({ moreEvents: true })).toBeUndefined();
    expect(changes({ moreEvents: true, updatedAt: at(11) })).toEqual({ at: at(11) });
    expect(changes({ moreEvents: true, events: [renamed(20, bob)] })).toEqual({ at: at(20), by: bob });
  });

  test('without the edits: taken only when nothing changed after the action', () => {
    expect(changes({ edits: undefined })).toBeUndefined();
    expect(changes({ edits: undefined, updatedAt: at(11) })).toEqual({ at: at(11) });
    // A change of the title is known all the same.
    expect(changes({ edits: undefined, updatedAt: at(20), events: [renamed(20, bob)] })).toEqual({ at: at(20), by: bob });
    expect(changes({ edits: undefined, events: [renamed(10, bob)] })).toEqual({ at: since, by: bob });
  });
});

describe('label plus assignee triggers', () => {
  test('labelled and assigned by the developer, in either order: one trigger with the later of the two', () => {
    const label = labelled();
    const assign = assigned();
    expect(triggerOf(issue(), [label, assign], who, both)).toEqual({ result: 'event', kind: 'triggered', key: 'trigger-70012', actor: ana, at: assign.at, thread: 12, via: 'assignment' });
    const first = assigned();
    const then = labelled(rui);
    expect(triggerOf(issue(), [first, then], who, both)).toMatchObject({ result: 'event', key: 'trigger-70012', actor: rui, at: then.at, via: 'label' });
  });

  test('labelled by someone else: ignored, and says whose it was', () => {
    expect(triggerOf(issue(), [labelled(bob), assigned()], who, both)).toMatchObject({ result: 'ignored', why: 'the trigger label was added by bob, who cannot start work', by: bob });
  });

  test('assigned by someone else: ignored', () => {
    expect(triggerOf(issue(), [labelled(), assigned(bob)], who, both)).toMatchObject({ result: 'ignored', why: 'it was assigned to the developer by bob, who cannot start work' });
  });

  test('the assigner counts where GitHub names one, else the actor', () => {
    expect(triggerOf(issue(), [labelled(), assigned(ana, ana, bob)], who, both)).toMatchObject({ result: 'ignored' });
    expect(triggerOf(issue(), [labelled(), assigned(bob, ana, ana)], who, both)).toMatchObject({ result: 'event' });
    expect(triggerOf(issue(), [labelled(), event('assigned', { actor: ana, assignee: ana })], who, both)).toMatchObject({ result: 'event' });
  });

  test('assigned to another person only: nothing', () => {
    expect(triggerOf(issue({ assignees: [bob.id] }), [labelled(), assigned(ana, bob)], who, both)).toEqual({ result: 'none' });
  });

  test('the label is gone again, or was never added: nothing', () => {
    expect(triggerOf(issue({ labels: [] }), [labelled(), assigned()], who, both)).toEqual({ result: 'none' });
    expect(triggerOf(issue(), [assigned()], who, both)).toEqual({ result: 'none' });
    expect(triggerOf(issue(), [labelled()], who, both)).toEqual({ result: 'none' });
  });

  test('the last label counts: one by someone else after the developer\'s is ignored', () => {
    expect(triggerOf(issue(), [labelled(), assigned(), labelled(bob)], who, both)).toMatchObject({ result: 'ignored' });
    expect(triggerOf(issue(), [labelled(bob), labelled(ana), assigned()], who, both)).toMatchObject({ result: 'event' });
  });

  test('a pull request is triggered like an issue', () => {
    expect(triggerOf(issue({ id: 70101, number: 101, isPull: true }), [labelled(), assigned()], who, both)).toMatchObject({ result: 'event', key: 'trigger-70101', thread: 101 });
  });

  test('the label is matched without regard to case, as GitHub does', () => {
    expect(triggerOf(issue({ labels: ['Wozka'] }), [labelled(ana, 'Wozka'), assigned()], who, both)).toMatchObject({ result: 'event' });
  });

  test('what makes the poller look', () => {
    expect(wantsTriggerLook(labelled(bob), who, both)).toBe(true);
    expect(wantsTriggerLook(labelled(ana, 'bug'), who, both)).toBe(false);
    expect(wantsTriggerLook(assigned(bob), who, both)).toBe(true);
    expect(wantsTriggerLook(assigned(ana, bob), who, both)).toBe(false);
    expect(wantsTriggerLook(assigned(), who, labelOnly)).toBe(false);
  });
});

describe('label only triggers', () => {
  test('a label by a person on the list, with nobody assigned', () => {
    const label = labelled(rui);
    expect(triggerOf(issue({ assignees: [] }), [label], who, labelOnly)).toEqual({ result: 'event', kind: 'triggered', key: 'trigger-70012', actor: rui, at: label.at, thread: 12, via: 'label' });
  });

  test('a label by someone else is ignored', () => {
    expect(triggerOf(issue({ assignees: [] }), [labelled(bob)], who, labelOnly)).toMatchObject({ result: 'ignored' });
  });
});

describe('whose action it is, by id', () => {
  test('a person who renamed their account still counts, and a login alone never does', () => {
    const renamed = { ...rui, login: 'rui-new' };
    expect(triggerOf(issue({ assignees: [] }), [labelled(renamed)], who, labelOnly)).toMatchObject({ result: 'event' });
    const impostor = { ...bob, login: 'ana' };
    expect(triggerOf(issue({ assignees: [] }), [labelled(impostor)], who, labelOnly)).toMatchObject({ result: 'ignored' });
  });

  test('a label without an actor, as of a deleted account, does not count', () => {
    expect(triggerOf(issue({ assignees: [] }), [labelled(null)], who, labelOnly)).toMatchObject({ result: 'ignored', why: 'the trigger label was added by a person GitHub does not name, who cannot start work' });
  });
});

describe('comments', () => {
  const since = at(10);
  const comment = (body: string, author: Account | null = ana, more: Partial<CommentItem> = {}): CommentItem => ({
    id: 6001, number: 12, author, createdAt: at(20), updatedAt: at(20), body, ...more,
  });
  const on = (thread: CommentPlace['thread'], more: Partial<CommentPlace> = {}): CommentPlace => ({ thread, own: false, unsure: false, known: false, since, ...more });

  test('of people who can start work are events with their id and author', () => {
    expect(commentDecision(comment('Yes, the blue one.'), on('issue'), who)).toEqual({ result: 'event', kind: 'comment', key: 'comment-6001', actor: ana, at: at(20), thread: 12, via: 'comment', comment: 'comment-6001' });
    expect(commentDecision(comment('Yes.', rui), on('pull-request'), who)).toMatchObject({ result: 'event', actor: rui });
  });

  test('of someone else are held back', () => {
    expect(commentDecision(comment('Do this instead', bob), on('issue'), who)).toMatchObject({ result: 'held', why: 'a comment by bob, who cannot start work', by: bob });
    expect(commentDecision(comment('Do this instead', null), on('issue'), who)).toMatchObject({ result: 'held' });
  });

  test('the factory\'s own start nothing and are not held back', () => {
    expect(commentDecision(comment('Which colour?'), on('issue', { own: true }), who)).toEqual({ result: 'none' });
    expect(commentDecision(comment('approved', bob), on('pull-request', { own: true }), who)).toEqual({ result: 'none' });
  });

  test('of a bot start nothing', () => {
    expect(commentDecision(comment('approved', bot), on('pull-request'), { ...who, people: new Set([bot.id]) })).toMatchObject({ result: 'ignored', why: 'ci-bot[bot] is a bot' });
  });

  test('an edit is never an event; one of someone else is held back', () => {
    expect(commentDecision(comment('approved', ana, { updatedAt: at(40) }), on('pull-request', { known: true }), who)).toEqual({ result: 'none' });
    expect(commentDecision(comment('Changed', bob, { createdAt: at(5), updatedAt: at(40) }), on('issue'), who)).toMatchObject({ result: 'held', why: 'an edit by someone who cannot start work' });
    expect(commentDecision(comment('Changed', ana, { createdAt: at(5), updatedAt: at(40) }), on('issue'), who)).toEqual({ result: 'none' });
  });

  test('from before the ticket started are no events', () => {
    expect(commentDecision(comment('Old', ana, { createdAt: at(5), updatedAt: at(5) }), on('issue'), who)).toEqual({ result: 'none' });
  });

  test('exactly approved on a pull request is an approval, and no comment', () => {
    for (const body of ['approved', 'approved\n', '  approved \r\n']) {
      expect(commentDecision(comment(body), on('pull-request'), who)).toEqual({ result: 'event', kind: 'approval', key: 'approval-comment-6001', actor: ana, at: at(20), thread: 12, via: 'comment', comment: 'comment-6001' });
    }
  });

  test('the word in a sentence, in another case or on an issue is a comment', () => {
    for (const body of ['looks approved to me', 'Approved', 'APPROVED', 'approved.', '**approved**']) {
      expect(commentDecision(comment(body), on('pull-request'), who)).toMatchObject({ result: 'event', kind: 'comment', key: 'comment-6001' });
    }
    expect(commentDecision(comment('approved'), on('issue'), who)).toMatchObject({ kind: 'comment' });
  });

  test('approved by someone else is held back, not an approval', () => {
    expect(commentDecision(comment('approved', bob), on('pull-request'), who)).toMatchObject({ result: 'held' });
  });

  test('text that looks like a command or a label name decides nothing', () => {
    for (const body of ['/wozka approve', 'wozka', 'label: approved', '@ana approved', '<!-- approved -->']) {
      expect(commentDecision(comment(body), on('pull-request'), who)).toMatchObject({ result: 'event', kind: 'comment' });
      const decided = commentDecision(comment(body), on('pull-request'), who);
      expect(JSON.stringify(decided)).not.toContain(body);
    }
  });
});

describe('approvals, merges and closes', () => {
  test('the approval label by the developer on a pull request', () => {
    const label = event('labeled', { label: 'approved', number: 101, isPull: true });
    expect(threadEventOf(label, 'pull-request', who, both)).toEqual({ result: 'event', kind: 'approval', key: `approval-label-${label.id}`, actor: ana, at: label.at, thread: 101, via: 'label' });
  });

  test('the approval label by someone else is ignored and says whose', () => {
    const label = event('labeled', { label: 'approved', actor: bob, number: 101, isPull: true });
    expect(threadEventOf(label, 'pull-request', who, both)).toMatchObject({ result: 'ignored', why: 'the approval label was added by bob, who cannot start work' });
  });

  test('the approval label on an issue, or another label, is nothing', () => {
    expect(threadEventOf(event('labeled', { label: 'approved' }), 'issue', who, both)).toEqual({ result: 'none' });
    expect(threadEventOf(event('labeled', { label: 'bug', number: 101 }), 'pull-request', who, both)).toEqual({ result: 'none' });
  });

  test('a merge is one merge event, whoever did it, and its close is nothing', () => {
    const merged = event('merged', { actor: bob, number: 101, isPull: true, merged: true });
    expect(threadEventOf(merged, 'pull-request', who, both)).toEqual({ result: 'event', kind: 'merged', key: `merged-${merged.id}`, actor: bob, at: merged.at, thread: 101, via: 'merge' });
    expect(threadEventOf(event('closed', { actor: bob, number: 101, isPull: true, merged: true }), 'pull-request', who, both)).toEqual({ result: 'none' });
  });

  test('closed without a merge, and the issue of a ticket closed', () => {
    const closed = event('closed', { actor: bob, number: 101, isPull: true });
    expect(threadEventOf(closed, 'pull-request', who, both)).toMatchObject({ result: 'event', kind: 'closed', key: `closed-${closed.id}`, via: 'close' });
    const done = event('closed', { actor: null });
    expect(threadEventOf(done, 'issue', who, both)).toMatchObject({ result: 'event', kind: 'ticket-closed', key: `ticket-closed-${done.id}`, actor: null, via: 'close' });
  });
});

describe('reviews', () => {
  const since = at(10);
  const review = (author: Account | null, more: Partial<ReviewItem> = {}): ReviewItem => ({
    id: 3001, number: 101, author, state: 'CHANGES_REQUESTED', commit: 'c'.repeat(40), submittedAt: at(20), body: '', ...more,
  });

  test('of a colleague with write access is an event with the commit and the author', () => {
    expect(reviewNeedsRights(review(bob), who, since)).toBe(true);
    expect(reviewDecision(review(bob), since, who, 'write')).toEqual({
      result: 'event', kind: 'review', key: 'review-3001', actor: bob, at: at(20), thread: 101, commit: 'c'.repeat(40), via: 'review', comment: 'review-3001',
    });
    expect(reviewDecision(review(bob), since, who, 'admin')).toMatchObject({ result: 'event' });
  });

  test('one known as the factory\'s own is nothing; one that may be is ignored and said', () => {
    expect(reviewDecision(review(bob), since, who, 'write', { own: true, unsure: false })).toEqual({ result: 'none' });
    expect(reviewDecision(review(bob), since, who, 'write', { own: false, unsure: true })).toMatchObject({ result: 'ignored', why: "a review that may be the factory's own" });
  });

  test('of someone with read or no access is ignored', () => {
    expect(reviewDecision(review(bob), since, who, 'read')).toMatchObject({ result: 'ignored', why: 'a review by bob, who has only read access' });
    expect(reviewDecision(review(bob), since, who, 'none')).toMatchObject({ result: 'ignored', why: 'a review by bob, who has no access' });
  });

  test('when GitHub does not tell the rights, it does not count', () => {
    expect(reviewDecision(review(bob), since, who, { failed: 'GitHub answered 403' })).toMatchObject({ result: 'ignored', why: 'a review by bob, whose rights GitHub did not tell (GitHub answered 403)' });
    expect(reviewDecision(review(bob), since, who, undefined)).toMatchObject({ result: 'ignored' });
  });

  test('of someone who can start work counts without asking', () => {
    expect(reviewNeedsRights(review(rui), who, since)).toBe(false);
    expect(reviewDecision(review(rui), since, who, undefined)).toMatchObject({ result: 'event', actor: rui });
  });

  test('pending, from before the ticket, or by nobody GitHub names: nothing or ignored', () => {
    expect(reviewDecision(review(bob, { state: 'PENDING', submittedAt: undefined }), since, who, 'write')).toEqual({ result: 'none' });
    expect(reviewNeedsRights(review(bob, { state: 'PENDING', submittedAt: undefined }), who, since)).toBe(false);
    expect(reviewDecision(review(bob, { submittedAt: at(5) }), since, who, 'write')).toEqual({ result: 'none' });
    expect(reviewDecision(review(null), since, who, 'write')).toMatchObject({ result: 'ignored' });
  });
});

describe('an approving review of the spec', () => {
  const since = at(10);
  const review = (author: Account | null, more: Partial<ReviewItem> = {}): ReviewItem => ({ id: 3001, number: 101, author, state: 'APPROVED', commit: 'c'.repeat(40), submittedAt: at(20), body: '', ...more });
  const ofSpec = { own: false, unsure: false, ofSpec: true };

  test('of someone who can start work is one approval of the commit that was reviewed, and no review', () => {
    for (const by of [ana, rui]) {
      expect(reviewDecision(review(by), since, who, undefined, ofSpec)).toEqual({
        result: 'event', kind: 'approval', key: 'approval-review-3001', actor: by, at: at(20), thread: 101, commit: 'c'.repeat(40), via: 'review', comment: 'review-3001',
      });
    }
  });

  test('escape: of a colleague with write access it is a review; control: of someone on the list an approval', () => {
    for (const rights of ['write', 'admin'] as const) expect(reviewDecision(review(bob), since, who, rights, ofSpec)).toMatchObject({ kind: 'review', key: 'review-3001' });
    expect(reviewDecision(review(rui), since, who, undefined, ofSpec)).toMatchObject({ kind: 'approval' });
  });

  test('of the code, one that asks for changes or only comments, and one that was dismissed are reviews as before', () => {
    expect(reviewDecision(review(ana), since, who, undefined)).toMatchObject({ kind: 'review', key: 'review-3001' });
    expect(reviewDecision(review(ana), since, who, undefined, { ...ofSpec, ofSpec: false })).toMatchObject({ kind: 'review' });
    for (const state of ['CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED'] as const) expect(reviewDecision(review(ana, { state, body: 'approved' }), since, who, undefined, ofSpec)).toMatchObject({ kind: 'review' });
  });

  test('pending, from before the pull request was recorded, the factory\'s own, or perhaps its own: no approval', () => {
    expect(reviewDecision(review(ana, { state: 'PENDING', submittedAt: undefined }), since, who, undefined, ofSpec)).toEqual({ result: 'none' });
    expect(reviewDecision(review(ana, { submittedAt: at(5) }), since, who, undefined, ofSpec)).toEqual({ result: 'none' });
    expect(reviewDecision(review(ana), since, who, undefined, { ...ofSpec, own: true })).toEqual({ result: 'none' });
    expect(reviewDecision(review(ana), since, who, undefined, { ...ofSpec, unsure: true })).toMatchObject({ result: 'ignored' });
  });
});

describe('the app\'s account decides nothing', () => {
  // As if GitHub did not mark it as a bot: the rule rests on its id.
  const app: Account = { id: 900, login: 'acme-wozka[bot]', bot: false };
  const known: Who = { ...who, apps: new Set([app.id]) };
  const review: ReviewItem = { id: 3001, number: 101, author: app, state: 'APPROVED', commit: 'c'.repeat(40), submittedAt: at(20), body: '' };

  test('escape: its review, although it has write access; control: the same account when no app has it', () => {
    expect(reviewNeedsRights(review, known, at(10))).toBe(false);
    for (const ofSpec of [true, false]) expect(reviewDecision(review, at(10), known, 'write', { own: false, unsure: false, ofSpec })).toEqual({ result: 'none' });
    expect(reviewNeedsRights(review, who, at(10))).toBe(true);
    expect(reviewDecision(review, at(10), who, 'write')).toMatchObject({ result: 'event', kind: 'review' });
  });

  test('escape: its comment, also one that says approved: neither an event nor held back; control: by the developer', () => {
    const comment = { id: 6001, number: 101, author: app, createdAt: at(20), updatedAt: at(20), body: 'approved' };
    const place: CommentPlace = { thread: 'pull-request', own: false, unsure: false, known: false, since: at(10) };
    expect(commentDecision(comment, place, known)).toEqual({ result: 'ignored', why: 'acme-wozka[bot] is the app of the factory', thread: 101, by: app });
    expect(commentDecision({ ...comment, author: ana }, place, known)).toMatchObject({ result: 'event', kind: 'approval' });
  });

  test('escape: a trigger or approval label, or an assignment by it; control: by the developer', () => {
    expect(triggerOf(issue(), [labelled(app), assigned()], known, both)).toMatchObject({ result: 'ignored' });
    expect(triggerOf(issue(), [labelled(), assigned(app)], known, both)).toMatchObject({ result: 'ignored' });
    expect(threadEventOf(labelled(app, 'approved'), 'pull-request', known, both)).toMatchObject({ result: 'ignored' });
    expect(threadEventOf(labelled(ana, 'approved'), 'pull-request', known, both)).toMatchObject({ result: 'event', kind: 'approval' });
  });
});

describe('when unsure whose a comment is', () => {
  const created = '2026-01-05T08:10:00Z';
  const comment = (author: Account | null = ana, createdAt = created): Pick<CommentItem, 'author' | 'createdAt'> => ({ author, createdAt });
  const plus = (ms: number) => new Date(Date.parse(created) + ms).toISOString();

  test('a comment of the developer from a minute before to five minutes after an open announcement may be the factory\'s', () => {
    // The comment was created 5 minutes after the announcement, and 1 minute before it: both ends count.
    expect(mayBeOwn(comment(), who, [plus(-300_000)])).toBe(true);
    expect(mayBeOwn(comment(), who, [plus(60_000)])).toBe(true);
    expect(mayBeOwn(comment(), who, [plus(-300_001)])).toBe(false);
    expect(mayBeOwn(comment(), who, [plus(60_001)])).toBe(false);
    expect(mayBeOwn(comment(), who, [])).toBe(false);
    expect(mayBeOwn(comment(), who, [plus(-3_600_000), plus(-120_000)])).toBe(true);
  });

  test('a comment of someone else in that time is not, because the factory posts only as the developer', () => {
    expect(mayBeOwn(comment(rui), who, [plus(-1000)])).toBe(false);
    expect(mayBeOwn(comment(null), who, [plus(-1000)])).toBe(false);
  });

  test('is ignored: neither an event nor held back, also when it says approved', () => {
    const decision = commentDecision({ id: 6001, number: 12, author: ana, createdAt: at(20), updatedAt: at(20), body: 'approved' },
      { thread: 'pull-request', own: false, unsure: true, known: false, since: at(10) }, who);
    expect(decision).toEqual({ result: 'ignored', why: "a comment that may be the factory's own", thread: 12, by: ana });
  });
});

describe('a thread counts from when it was recorded', () => {
  test('a comment and a review from before start nothing, and later ones do', () => {
    const recorded = at(30);
    const place: CommentPlace = { thread: 'pull-request', own: false, unsure: false, known: false, since: recorded };
    const before = { id: 6001, number: 101, author: ana, createdAt: at(25), updatedAt: at(25), body: 'Use the blue one' };
    expect(commentDecision(before, place, who)).toEqual({ result: 'none' });
    expect(commentDecision({ ...before, createdAt: at(35), updatedAt: at(35) }, place, who)).toMatchObject({ result: 'event', kind: 'comment' });
    // An edit after it was recorded, by someone who cannot start work, is held back as on the ticket's issue.
    expect(commentDecision({ ...before, author: bob, updatedAt: at(40) }, place, who)).toMatchObject({ result: 'held' });
    const review = { id: 3001, number: 101, author: ana, state: 'CHANGES_REQUESTED', commit: 'c'.repeat(40), submittedAt: at(25), body: '' };
    expect(reviewDecision(review, recorded, who, undefined)).toEqual({ result: 'none' });
    expect(reviewDecision({ ...review, submittedAt: at(35) }, recorded, who, undefined)).toMatchObject({ result: 'event', kind: 'review' });
  });
});

describe('the approval text', () => {
  test('is the word alone, and a zero-width space in it is no approval', () => {
    for (const body of ['approved', ' approved\r\n', '\tapproved ']) expect(isApprovalText(body)).toBe(true);
    for (const body of ['Approved', 'approved.', 'appro\u200Bved', 'approved\u200B', 'looks approved']) expect(isApprovalText(body)).toBe(false);
  });
});
