// What does not count for the end of a ticket with several repos, what else ends it, and what is told about its fix runs:
// beside test/superproject-end.test.ts and test/superproject-end-unmerged.test.ts.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { closeTicket } from '../src/close/close.ts';
import { beginSpecIn, recordSpecPullIn } from '../src/spec/records.ts';
import { recordJiraTicketIn } from '../src/state/jira.ts';
import { recordThread, setThreadOpen } from '../src/state/threads.ts';
import { findTicket, moveTicket, recordTicketIn } from '../src/state/tickets.ts';
import { standInJira } from './stand-in-jira.ts';
import { API, APP, BRANCH, PLATFORM, TICKET } from './superproject-at.ts';
import { stopSuperproject, superprojectEngine } from './superproject-at-github.ts';
import { APP_CHANGE, inReview, isGone, type InReview } from './superproject-close-at.ts';
import { JIRA_TICKET, jiraConfig, SITE, writeConfig } from './ticket-at-jira.ts';

setDefaultTimeout(120_000);
afterEach(stopSuperproject);

/** The calls that would change issue 12. */
const closes = (at: InReview) => at.platform.requests.filter(call => call.startsWith('PATCH ') && call.endsWith('/issues/12'));

describe('what does not count, and what else ends the ticket', () => {
  test('a person closes the issue: both pull requests are closed, all branches go, and nothing is posted on the issue', async () => {
    const at = await inReview();
    at.platform.act.close(12, 'ana');
    await at.pass();
    expect(at.stage()).toBe('ended');
    expect([at.platform, at.api].map(({ pulls }) => pulls.at(-1)!.state)).toEqual(['closed', 'closed']);
    expect(at.said(PLATFORM).filter(({ number }) => number === 12)).toEqual([]);
    expect(closes(at)).toEqual([]);
    await isGone(at);
  });

  test('the open spec pull request is not one of them: with both code pull requests merged the ticket ends; control: with a third code pull request open it does not', async () => {
    const at = await inReview();
    at.platform.act.pull({ head: `${BRANCH}-spec`, number: 99 });
    recordThread(at.store, { tracker: PLATFORM, key: '99' }, TICKET, 'pull-request', at.platform.now());
    at.store.transaction(db => {
      beginSpecIn(db, TICKET, { repo: PLATFORM, branch: `${BRANCH}-spec`, exists: false });
      recordSpecPullIn(db, TICKET, { thread: '99', then: 'story-build' });
    });
    await at.merge(API);
    await at.merge(PLATFORM, { number: 101 });
    await at.pass();
    expect(at.stage()).toBe('ended');
    expect(at.issue().state).toBe('closed');

    const other = await inReview(undefined, {});
    await other.propose(APP_CHANGE);
    await other.poll();
    await other.merge(API);
    await other.merge(PLATFORM);
    await other.pass();
    expect(other.stage()).toBe('review');
    expect(other.app.pulls.at(-1)!.state).toBe('open');
  });

  test('an open draft is one of them: with the other merged the ticket goes on, and it ends with the draft; control: without the draft it ends at once', async () => {
    const at = await inReview();
    await at.propose(APP_CHANGE, { draft: true });
    expect(at.app.pulls.at(-1)).toMatchObject({ draft: true, state: 'open' });
    for (const repo of [API, PLATFORM]) await at.merge(repo);
    await at.pass();
    expect([at.stage(), at.issue().state]).toEqual(['review', 'open']);
    expect(at.read('services/app/app.ts')).toBe('new\n');
    await at.merge(APP);
    await at.pass();
    expect([at.stage(), at.issue().state]).toEqual(['ended', 'closed']);
    const control = await inReview();
    for (const repo of [API, PLATFORM]) await control.merge(repo);
    await control.pass();
    expect([control.stage(), control.issue().state]).toEqual(['ended', 'closed']);
  });

  test('a ticket in Jira with every pull request merged: it ends, and its issue in Jira is not moved', async () => {
    const at = await superprojectEngine({});
    const jira = await standInJira({ site: SITE });
    try {
      writeConfig(at.layout.config, `${jiraConfig('', { repos: [PLATFORM] })}    submodules: [${API}, ${APP}]\n`);
      const issue = jira.act.create({ project: 'PLAT', key: 'PLAT-7', by: 'bob', summary: 'Export orders', description: 'Export them.' });
      at.store.transaction(db => {
        recordTicketIn(db, JIRA_TICKET);
        recordJiraTicketIn(db, JIRA_TICKET, { issueId: issue.id, repo: PLATFORM });
      });
      await at.open(JIRA_TICKET);
      moveTicket(at.store, JIRA_TICKET, 'triage', 'build');
      moveTicket(at.store, JIRA_TICKET, 'build', 'review');
      for (const repo of [API, PLATFORM]) {
        recordThread(at.store, { tracker: repo, key: '101' }, JIRA_TICKET, 'pull-request', at.platform.now());
        at.store.transaction(db => setThreadOpen(db, { tracker: repo, key: '101' }, false, 'merged'));
      }
      const { status } = jira.issue('PLAT-7');
      expect(await closeTicket({ ...at.options, engine: at.engine, say: () => {} }, JIRA_TICKET, [])).toMatchObject({ result: 'ended', pulls: { merged: 2, others: 0 } });
      expect(findTicket(at.store, JIRA_TICKET)?.stage).toBe('ended');
      expect(jira.issue('PLAT-7').status).toBe(status);
      expect(jira.writes()).toEqual([]);
      expect(at.platform.requests.filter(call => call.startsWith('PATCH ') && call.includes('/issues/'))).toEqual([]);
    } finally {
      await jira.stop();
    }
  });
});

describe('what wozka watch and the pull requests are told about a fix run', () => {
  test('a failed fix run: said on the pull request whose review started it, not on the other', async () => {
    const at = await inReview();
    at.step('exit 1');
    await at.platform.act.review(101, 'bob', 'COMMENTED', { body: 'One' });
    await at.pass();
    expect(at.runs()).toEqual(['failed']);
    expect(at.said(PLATFORM).map(({ number }) => number)).toEqual([101]);
    expect(at.said(API)).toEqual([]);
  });

  test('a failed fix run for a comment on the issue: said on the oldest open pull request', async () => {
    const at = await inReview();
    at.step('exit 1');
    at.platform.act.comment(12, 'Also the totals', 'ana');
    await at.pass();
    expect(at.runs()).toEqual(['failed']);
    const oldest = at.store.transaction(db => db.query("SELECT tracker FROM thread WHERE kind = 'pull-request' ORDER BY rowid").get() as { tracker: string }).tracker;
    const notices = (repo: string) => at.said(repo).filter(({ number }) => number !== 12).map(({ number }) => number);
    expect(notices(oldest)).toEqual([101]);
    expect([...notices(PLATFORM), ...notices(API)]).toEqual([101]);
  });

  test('a fix run refused because files of two submodules wait for approval: wozka watch says each repo with its command', async () => {
    const at = await inReview();
    for (const repo of [API, APP]) await at.change(repo, { '.wozka/sandbox.yaml': 'sites:\n  - host: npm.acme.example\n' });
    await at.platform.act.review(101, 'bob', 'COMMENTED', { body: 'One' });
    await at.pass();
    expect(at.runs()).toEqual(['refused']);
    const lines = at.err.filter(said => said.includes('files wait for your approval'));
    expect(lines).toHaveLength(2);
    for (const repo of [API, APP]) expect(lines.some(said => said.includes(`wozka approve ${repo}`))).toBe(true);
  });

  test('a fix run that leaves a pushed change without a pull request: said once, with the repo and the step; control: with one, nothing is said', async () => {
    const at = await inReview();
    await at.platform.act.review(101, 'bob', 'COMMENTED', { body: 'One' });
    await at.pass();
    expect(at.err).toEqual([]);
    await at.propose(APP_CHANGE, { open: false });
    for (const text of ['Two', 'Three']) {
      await at.platform.act.review(101, 'bob', 'COMMENTED', { body: text });
      await at.pass();
    }
    expect(at.runs()).toEqual(['succeeded', 'succeeded', 'succeeded']);
    const lines = at.err.filter(line => line.includes('no pull request is open there'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(APP);
    expect(lines[0]).toContain('pull-request --missing');
  });
});
