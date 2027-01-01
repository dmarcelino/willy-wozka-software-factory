// What the state holds of tickets in Jira, and that no part of the factory takes a Jira site for a repo: docs/state.md.
import { Database } from 'bun:sqlite';
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { layoutOf } from '../src/layout.ts';
import { eventsOf, feedOf, keepFeedIn, type NewEvent, recordEvent } from '../src/state/events.ts';
import {
  chooseRepoIn, claimIssue, claimOf, forgetRepoIn, issueOf, jiraTicketOf, linkedIssueOf, linkIssue, openJiraTickets, projectKeyOf, recordJiraTicketIn, releaseIssueClaim, ticketOfIssueIn,
} from '../src/state/jira.ts';
import { claimTicketNotice, routeTicketIn } from '../src/state/notices.ts';
import { repoIfChosen, repoOf } from '../src/state/repo.ts';
import { endRun, recordRunIn, runOf } from '../src/state/runs.ts';
import { openStore, STEPS, type Store } from '../src/state/store.ts';
import { findThread, recordThread, threadsOf } from '../src/state/threads.ts';
import { findTicket, moveTicket, recordTicket, recordTicketIn, type Ref } from '../src/state/tickets.ts';
import { tempDir } from './helpers.ts';

setDefaultTimeout(30_000);

const SITE = 'acme.atlassian.net';
const REPO = 'github.com/acme/webshop';
const TICKET: Ref = { tracker: SITE, key: 'PLAT-7' };
const ON_GITHUB: Ref = { tracker: REPO, key: '12' };
const AT = '2026-01-05T08:00:00.000Z';
const JIRA_STEP = STEPS.findIndex(step => step.includes('CREATE TABLE jira_ticket'));

/** A store with an issue of Jira as a ticket, and a ticket on GitHub. */
function stateAt(repo?: string) {
  const layout = layoutOf(tempDir());
  const store = openStore(layout);
  recordTicket(store, TICKET);
  recordTicket(store, ON_GITHUB);
  store.transaction(db => recordJiraTicketIn(db, TICKET, { issueId: '10007', repo }));
  return { layout, store };
}
const comment = (more: Partial<NewEvent> = {}): NewEvent => ({
  tracker: SITE, key: 'comment-20001', ticket: TICKET, thread: 'PLAT-7', kind: 'comment', actor: null, account: '5b10:ana-0001', happenedAt: AT, via: 'comment', comment: 'comment-20001', ...more,
});
const bytesOf = (store: Store, path: string) => {
  store.close();
  return readFileSync(path, 'latin1');
};

describe('a Jira ticket has an issue and a repo', () => {
  test('its repo is empty until it is chosen, and asking for it then is an error, never the site', () => {
    const { store } = stateAt();
    expect(jiraTicketOf(store, TICKET)).toEqual({ site: SITE, issueId: '10007' });
    expect(repoIfChosen(store, TICKET)).toBeUndefined();
    expect(() => repoOf(store, TICKET)).toThrow('No repo is chosen yet for ticket PLAT-7 of acme.atlassian.net');
    store.transaction(db => chooseRepoIn(db, TICKET, REPO));
    expect(repoOf(store, TICKET)).toBe(REPO);
    // The control: a ticket on GitHub is in its repo.
    expect(repoOf(store, ON_GITHUB)).toBe(REPO);
    expect(jiraTicketOf(store, ON_GITHUB)).toBeUndefined();
  });

  test('a project with one repo has it from the trigger', () => {
    expect(repoOf(stateAt(REPO).store, TICKET)).toBe(REPO);
  });

  test('the repo is recorded with the route, or neither is', () => {
    const { store } = stateAt();
    const run = store.transaction(db => recordRunIn(db, TICKET, null, 'triage'));
    // The ticket is in `triage`, so a route from `questions` fails, and takes the repo with it.
    expect(() => endRun(store, run, 'succeeded', undefined, db => routeTicketIn(db, TICKET, run, { workflow: 'bugfix', by: 'triage', repo: 'github.com/acme/api' }, 'questions'))).toThrow('no longer in questions');
    expect(repoIfChosen(store, TICKET)).toBeUndefined();
    expect(runOf(store, run)).toMatchObject({ state: 'running', routedTo: null });
    endRun(store, run, 'succeeded', undefined, db => routeTicketIn(db, TICKET, run, { workflow: 'bugfix', by: 'triage', repo: 'github.com/acme/api' }, 'triage'));
    expect(repoOf(store, TICKET)).toBe('github.com/acme/api');
    expect(runOf(store, run)).toMatchObject({ state: 'succeeded', routedTo: 'bugfix' });
  });

  test('another repo than was chosen is refused until the ticket starts over', () => {
    const { store } = stateAt(REPO);
    expect(() => store.transaction(db => chooseRepoIn(db, TICKET, 'github.com/acme/api'))).toThrow('has another repo already');
    store.transaction(db => chooseRepoIn(db, TICKET, 'github.com/Acme/Webshop'));
    store.transaction(db => forgetRepoIn(db, TICKET));
    expect(repoIfChosen(store, TICKET)).toBeUndefined();
    store.transaction(db => chooseRepoIn(db, TICKET, 'github.com/acme/api'));
    expect(repoOf(store, TICKET)).toBe('github.com/acme/api');
    expect(() => store.transaction(db => chooseRepoIn(db, ON_GITHUB, REPO))).toThrow('is no Jira issue');
  });

  test('an issue belongs to one ticket, whatever key it has now', () => {
    const { store } = stateAt();
    const MOVED: Ref = { tracker: SITE, key: 'SHOP-31' };
    expect(() =>
      store.transaction(db => {
        recordTicketIn(db, MOVED);
        recordJiraTicketIn(db, MOVED, { issueId: '10007' });
      })
    ).toThrow('belongs to another ticket');
    expect(findTicket(store, MOVED)).toBeUndefined();
    expect(store.transaction(db => ticketOfIssueIn(db, 'Acme.atlassian.net', '10007'))).toEqual(TICKET);
    expect(store.transaction(db => ticketOfIssueIn(db, 'other.atlassian.net', '10007'))).toBeUndefined();
    // Another issue may be another ticket.
    store.transaction(db => {
      recordTicketIn(db, MOVED);
      recordJiraTicketIn(db, MOVED, { issueId: '10008' });
    });
    expect(findTicket(store, MOVED)).toBeDefined();
  });

  test('the open tickets of a project are found by the project they were recorded in', () => {
    const { store } = stateAt();
    for (const [key, issueId] of [['PLAT-8', '10008'], ['PLATFORM-1', '10009'], ['SHOP-4', '10010']] as const) {
      store.transaction(db => {
        recordTicketIn(db, { tracker: SITE, key });
        recordJiraTicketIn(db, { tracker: SITE, key }, { issueId });
      });
    }
    moveTicket(store, { tracker: SITE, key: 'PLAT-8' }, 'triage', 'ended');
    expect(openJiraTickets(store, SITE, 'PLAT')).toMatchObject([{ key: 'PLAT-7', issueId: '10007', stage: 'triage' }]);
    expect(openJiraTickets(store, 'other.atlassian.net', 'PLAT')).toEqual([]);
    expect(projectKeyOf({ key: 'AB_C-12' })).toBe('AB_C');
  });

  test('text in place of an issue, a site or a repo is refused and not repeated', () => {
    const { store } = stateAt();
    recordTicket(store, { tracker: SITE, key: 'PLAT-9' });
    const attempts: (() => unknown)[] = [
      () => store.transaction(db => recordJiraTicketIn(db, { tracker: SITE, key: 'PLAT-9' }, { issueId: 'the secret text' })),
      () => store.transaction(db => recordJiraTicketIn(db, { tracker: SITE, key: 'PLAT-9' }, { issueId: '10', repo: 'the secret text' })),
      () => store.transaction(db => recordJiraTicketIn(db, ON_GITHUB, { issueId: '10' })),
      () => store.transaction(db => chooseRepoIn(db, TICKET, SITE)),
      () => linkIssue(store, ON_GITHUB, { site: 'the secret text', issueId: '1', key: 'PLAT-1' }),
      () => linkIssue(store, ON_GITHUB, { site: SITE, issueId: '1', key: 'the secret text' }),
      () => claimIssue(store, ON_GITHUB, 'the secret text'),
    ];
    for (const attempt of attempts) {
      expect(attempt).toThrow();
      expect(attempt).not.toThrow('secret text');
    }
  });
});

describe('events from Jira', () => {
  test('are kept with the account, and never with text, a name or an address', () => {
    const { store, layout } = stateAt();
    expect(recordEvent(store, comment())).toBe(true);
    expect(recordEvent(store, comment())).toBe(false);
    expect(eventsOf(store, TICKET)).toMatchObject([{ key: 'comment-20001', account: '5b10:ana-0001', actor: null, happenedAt: AT, thread: 'PLAT-7' }]);
    for (const wrong of [
      { thread: 'the secret text' }, { thread: '12' }, { account: 'Ana Lima' }, { account: 'ana@acme.example' }, { actor: 7 }, { key: 'comment-the secret text' }, { kind: 'handed-over', via: 'terminal' },
      // An event of GitHub has no Jira account, and its thread is a number.
      { tracker: REPO, ticket: ON_GITHUB, thread: '12' }, { tracker: REPO, ticket: ON_GITHUB, account: undefined },
    ] as Partial<NewEvent>[]) {
      const attempt = () => recordEvent(store, comment({ key: 'comment-20002', ...wrong }));
      expect(attempt).toThrow('so nothing was recorded');
      expect(attempt).not.toThrow('secret text');
    }
    expect(eventsOf(store, TICKET)).toHaveLength(1);
    expect(bytesOf(store, layout.state)).not.toContain('Ana');
  });

  test('an event of nobody, as when Jira names no author, has no account', () => {
    const { store } = stateAt();
    recordEvent(store, comment({ key: 'ticket-closed-30001', kind: 'ticket-closed', via: 'close', account: undefined, comment: undefined }));
    expect(eventsOf(store, TICKET)[0]).not.toHaveProperty('account');
  });

  test('the issue is a thread of its ticket, and nothing else at the site is', () => {
    const { store } = stateAt();
    recordThread(store, TICKET, TICKET, 'issue', AT);
    recordThread(store, { tracker: REPO, key: '40' }, TICKET, 'pull-request', AT);
    expect(threadsOf(store, TICKET).map(({ tracker, key, kind }) => [tracker, key, kind])).toEqual([[SITE, 'PLAT-7', 'issue'], [REPO, '40', 'pull-request']]);
    expect(findThread(store, TICKET)?.ticket).toMatchObject(TICKET);
    expect(() => recordThread(store, { tracker: SITE, key: 'PLAT-8' }, TICKET, 'pull-request', AT)).toThrow('This is not an issue or a pull request of a repo');
    expect(() => recordThread(store, { tracker: SITE, key: '12' }, TICKET, 'issue', AT)).toThrow('This is not an issue or a pull request of a repo');
    expect(() => recordThread(store, { tracker: 'example.com', key: 'PLAT-8' }, TICKET, 'issue', AT)).toThrow('This is not an issue or a pull request of a repo');
  });
});

describe('where reading Jira stopped', () => {
  test('is kept per project, with from when it is read, and per issue, with the events or not at all', () => {
    const { store } = stateAt();
    const later = '2026-01-05T09:00:00.000Z';
    store.transaction(db => {
      keepFeedIn(db, SITE, 'jira-PLAT', { position: `${AT} ${later}` });
      keepFeedIn(db, SITE, 'jira-issue-10007', { position: later });
    });
    expect(feedOf(store, SITE, 'jira-PLAT')?.position).toBe(`${AT} ${later}`);
    expect(feedOf(store, SITE, 'jira-issue-10007')?.position).toBe(later);
    expect(() =>
      store.transaction(db => {
        keepFeedIn(db, SITE, 'jira-issue-10007', { position: '2026-01-05T10:00:00.000Z' });
        throw new Error('killed');
      })
    ).toThrow('killed');
    expect(feedOf(store, SITE, 'jira-issue-10007')?.position).toBe(later);
    for (const [list, position] of [['jira-PLAT', later], ['jira-issue-10007', `${AT} ${later}`], ['jira-plat text', later], ['jira-issue-10007', 'text'], ['events', `${AT} ${later}`]] as const) {
      expect(() => store.transaction(db => keepFeedIn(db, SITE, list, { position }))).toThrow('This is not where');
    }
  });
});

describe('the issue linked to other work', () => {
  test('is claimed once, then linked, at most one per ticket, and is no thread', () => {
    const { store } = stateAt();
    expect(claimIssue(store, ON_GITHUB, SITE)).toBe(true);
    expect(claimIssue(store, ON_GITHUB, SITE)).toBe(false);
    expect(claimOf(store, ON_GITHUB)?.site).toBe(SITE);
    expect(linkedIssueOf(store, ON_GITHUB)).toBeUndefined();
    linkIssue(store, ON_GITHUB, { site: SITE, issueId: '10057', key: 'PLAT-57' });
    linkIssue(store, ON_GITHUB, { site: SITE, issueId: '10057', key: 'PLAT-57' });
    expect(claimOf(store, ON_GITHUB)).toBeUndefined();
    expect(issueOf(store, ON_GITHUB)).toEqual({ site: SITE, issueId: '10057', key: 'PLAT-57' });
    expect(() => linkIssue(store, ON_GITHUB, { site: SITE, issueId: '10058', key: 'PLAT-58' })).toThrow('has another Jira issue already');
    expect(findThread(store, { tracker: SITE, key: 'PLAT-57' })).toBeUndefined();
    releaseIssueClaim(store, ON_GITHUB);
    expect(linkedIssueOf(store, ON_GITHUB)?.key).toBe('PLAT-57');
  });

  test('a claim is made anew only when it is older than the time given', () => {
    const { store } = stateAt();
    claimIssue(store, ON_GITHUB, SITE);
    const { claimedAt } = claimOf(store, ON_GITHUB)!;
    expect(claimIssue(store, ON_GITHUB, SITE, claimedAt)).toBe(false);
    expect(claimIssue(store, ON_GITHUB, SITE, new Date(Date.now() + 60_000).toISOString())).toBe(true);
    releaseIssueClaim(store, ON_GITHUB);
    expect(claimOf(store, ON_GITHUB)).toBeUndefined();
  });

  test('a Jira ticket is its own issue, and gets no other', () => {
    const { store } = stateAt();
    expect(issueOf(store, TICKET)).toEqual({ site: SITE, issueId: '10007', key: 'PLAT-7' });
    expect(() => linkIssue(store, TICKET, { site: SITE, issueId: '10057', key: 'PLAT-57' })).toThrow('is a Jira issue itself');
  });
});

test('a store of the previous form keeps what it holds and gets the new tables, and an older release refuses it', () => {
  const layout = layoutOf(tempDir());
  const before = openStore(layout, { steps: STEPS.slice(0, JIRA_STEP) });
  recordTicket(before, ON_GITHUB);
  before.transaction(db => db.run("INSERT INTO event (tracker, key, ticket_id, thread, kind, actor, happened_at, state, recorded_at, via) VALUES (?, 'comment-1', 1, '12', 'comment', 501, ?, 'new', ?, 'comment')", [REPO, AT, AT]));
  before.close();
  const store = openStore(layout);
  expect(eventsOf(store, ON_GITHUB)).toMatchObject([{ key: 'comment-1', actor: 501 }]);
  expect(eventsOf(store, ON_GITHUB)[0]).not.toHaveProperty('account');
  recordTicket(store, TICKET);
  store.transaction(db => recordJiraTicketIn(db, TICKET, { issueId: '10007' }));
  expect(claimTicketNotice(store, TICKET, 'no-transition')).toBe(true);
  store.close();
  expect(() => openStore(layout, { steps: STEPS.slice(0, JIRA_STEP) })).toThrow('was changed by a newer version of the factory');
  const db = new Database(layout.state, { readonly: true });
  expect(db.query('SELECT count(*) AS n FROM jira_ticket').get()).toEqual({ n: 1 });
  db.close();
});

/**
 * Code that hands a ticket's tracker on as a repo would clone, push to or read a Jira site. The scan counts each place outside
 * the state that reads `.tracker` of a ticket, other than within a text, and each one that is right is on the list below. A new
 * one fails here: use `repoOf`, or add it with what it does.
 */
test('no part of the factory takes the tracker of a ticket for its repo', () => {
  const src = join(import.meta.dir, '..', 'src');
  const ALLOWED: Record<string, number> = {
    // `wozka spec`: a terminal spec is always a ticket of its repo.
    'cli/spec.ts': 5,
    // Compares, names the event, and reads the issue on GitHub of a ticket whose tracker is a repo of the configuration.
    'control/start.ts': 3,
    // The same, and the web address of a ticket, which it makes from the tracker by what it is.
    'control/status.ts': 2,
    // Finds the ticket's own row, and compares the tracker of an event, twice.
    'dispatch/dispatch.ts': 3,
    // Whether a thread is of this ticket, twice.
    'host-steps/host-steps.ts': 4,
    // Whether the pull request of a ticket with several repos links an issue on GitHub or names one in Jira.
    'outgoing/text.ts': 1,
    // `readPull` reads a pull request that is the ticket itself, so it is on GitHub. The others find the ticket's own row or compare it.
    'pull/decide.ts': 4,
    // Finds the ticket's own row, as the next one does.
    'pull/fix.ts': 1,
    'pull/records.ts': 1,
    // The events and the records name the ticket.
    'poller/jira/read.ts': 3,
    'poller/jira/thread.ts': 1,
    'poller/thread.ts': 2,
    // Whether an event was in another repo than its ticket's, and the name of that one.
    'poller/watch.ts': 2,
    // Finds the ticket's own row, and compares where a comment without a repo is with the site of its event.
    'review/input.ts': 2,
    // The smoke test's own example ticket, on GitHub.
    'smoke-test.ts': 2,
    // Compares the tracker of a terminal spec, which is a repo.
    'spec/open.ts': 1,
  };
  const found: Record<string, number> = {};
  for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.ts') && !name.startsWith('state/')).sort()) {
    const count = readFileSync(join(src, file), 'utf8').split('\n').filter(line => !/^\s*(?:\/\/|\*|\/\*)/.test(line)).join('\n').match(/(?<!\$\{(?:\w+\.)*)\bticket\.tracker\b/g)?.length ?? 0;
    if (count > 0) found[file] = count;
  }
  expect(found).toEqual(ALLOWED);
});
