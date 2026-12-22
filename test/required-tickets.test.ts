// Work that did not start from a ticket, in a project that requires one (spec required-tickets): the issue the factory creates
// in Jira, once, and what it is for. With the stand-ins for Jira, GitHub, Archon and sbx. `wozka spec start` is in
// test/spec-cli.test.ts. Escape tests are marked, each with its control.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { commitWork, moveStatus, openPullRequest, pushWork } from '../src/host-steps/host-steps.ts';
import { JiraError } from '../src/jira/api.ts';
import { CLAIM_WAIT_MS, descriptionOf, ensureIssue, missingFields, needsTicket, summaryOf } from '../src/jira/required.ts';
import { recordPullIn } from '../src/pull/records.ts';
import { claimOf, linkedIssueOf } from '../src/state/jira.ts';
import { findTicket, moveTicket, recordTicket, type Ref } from '../src/state/tickets.ts';
import { AUTHOR } from './git-repos.ts';
import { pullAt } from './pull-at.ts';
import { JIRA_TOKEN, standInJira, type StandInJira } from './stand-in-jira.ts';
import { CHANGE, terminalSpecAt } from './terminal-spec-at.ts';
import { ticketFactory, REPO, writeFiles } from './ticket-factory.ts';
import { JIRA_TICKET, jiraConfig, SITE, textOf, writeConfig } from './ticket-at-jira.ts';

setDefaultTimeout(120_000);

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

const REQUIRED = '    tickets: { required: true, type: Task }\n';
const PULL: Ref = { tracker: REPO, key: '57' };
const WORK = { title: 'Export orders', pull: { repo: REPO, number: 57 } };
const messageOf = (call: Promise<unknown>) => call.then(() => '', (error: Error) => error.message);

async function jiraFor(config: string, more = REQUIRED) {
  const jira = await standInJira({ site: SITE });
  stops.push(jira.stop);
  writeConfig(config, jiraConfig(more));
  return { jira, options: { jiraTokens: async () => JIRA_TOKEN, jiraAddress: jira.address } };
}
/** A state with a pull request ticket and nothing else, for what does not need a repo. */
async function stateWithPull(more = REQUIRED) {
  const at = await ticketFactory();
  const { jira, options } = await jiraFor(at.layout.config, more);
  recordTicket(at.store, PULL);
  at.store.transaction(db => recordPullIn(db, PULL, { number: 57, headRepo: REPO, headBranch: 'ana/export', fork: false, base: 'main' }));
  return { ...at, jira, options: { layout: at.layout, store: at.store, ...options }, created: () => jira.issues.filter(({ project }) => project === 'PLAT') };
}
/** The claim as a process that ended some time ago left it. */
function ageClaim(state: string, ms: number): void {
  const db = new Database(state);
  db.run('UPDATE linked_issue SET claimed_at = ?', [new Date(Date.now() - ms).toISOString()]);
  db.close();
}
/** Jira creates the issue, and its answer never arrives. */
const losingTheAnswer = (jira: StandInJira) => {
  jira.intercept = async (request, body) => {
    if (request.method !== 'POST' || !new URL(request.url).pathname.endsWith('/issue')) return undefined;
    const { fields } = JSON.parse(body) as { fields: { summary: string; description: unknown } };
    jira.act.create({ project: 'PLAT', by: 'ana', summary: fields.summary, description: fields.description });
    return new Response('nothing readable', { status: 502 });
  };
};

describe('an issue is created once', () => {
  test('created and linked; asked for again, Jira is not asked', async () => {
    const at = await stateWithPull();
    const made = await ensureIssue(at.options, PULL, WORK);
    expect(made).toMatchObject({ result: 'created', issue: { site: SITE, key: at.created()[0]!.key } });
    expect(linkedIssueOf(at.store, PULL)).toEqual(made.issue!);
    at.jira.requests.length = 0;
    expect(await ensureIssue(at.options, PULL, WORK)).toMatchObject({ result: 'linked', issue: made.issue });
    expect(at.jira.requests).toEqual([]);
    expect(at.created()).toHaveLength(1);
  });

  test('killed after creating: the next attempt finds that issue and links it, also among others with the same title', async () => {
    const at = await stateWithPull();
    losingTheAnswer(at.jira);
    expect(await messageOf(ensureIssue(at.options, PULL, WORK))).not.toBe('');
    expect(claimOf(at.store, PULL)).toBeDefined();
    at.jira.intercept = undefined;
    const { key } = at.created()[0]!;
    // Neither a person's copy nor an issue of the factory for other work is taken for it.
    at.jira.act.create({ project: 'PLAT', by: 'bob', summary: 'Export orders', description: at.created()[0]!.description });
    at.jira.act.create({ project: 'PLAT', by: 'ana', summary: 'Export orders', description: descriptionOf({ tracker: REPO, key: '5' }, WORK).document });
    expect(await ensureIssue(at.options, PULL, WORK)).toMatchObject({ result: 'created', issue: { key } });
    expect(at.created()).toHaveLength(3);
  });

  test('Jira\'s search is behind: it waits, says until when, and finds it later without a second issue', async () => {
    const at = await stateWithPull();
    at.jira.lag = true;
    losingTheAnswer(at.jira);
    await messageOf(ensureIssue(at.options, PULL, WORK));
    at.jira.intercept = undefined;
    const waits = await messageOf(ensureIssue(at.options, PULL, WORK));
    expect(waits).toContain('It is looked for again until');
    // The same words at each pass, so that `wozka watch` says them once.
    expect(await messageOf(ensureIssue(at.options, PULL, WORK))).toBe(waits);
    expect(at.created()).toHaveLength(1);
    at.jira.lag = false;
    expect(await ensureIssue(at.options, PULL, WORK)).toMatchObject({ result: 'created', issue: { key: at.created()[0]!.key } });
    expect(at.created()).toHaveLength(1);
  });

  test('the issue did not arrive: created once, after the time in which the search would show it', async () => {
    const at = await stateWithPull();
    at.jira.intercept = request => (request.method === 'POST' && new URL(request.url).pathname.endsWith('/issue') ? new Response('', { status: 503 }) : undefined);
    await messageOf(ensureIssue(at.options, PULL, WORK));
    at.jira.intercept = undefined;
    expect(await messageOf(ensureIssue(at.options, PULL, WORK))).toContain('ended without an answer');
    expect(at.created()).toEqual([]);
    ageClaim(at.layout.state, CLAIM_WAIT_MS + 1000);
    expect(await ensureIssue(at.options, PULL, WORK)).toMatchObject({ result: 'created' });
    expect(at.created()).toHaveLength(1);
  });

  test('refused by Jira: certainly not created, so the next attempt creates it at once', async () => {
    const at = await stateWithPull();
    at.jira.intercept = request => (request.method === 'POST' && new URL(request.url).pathname.endsWith('/issue') ? Response.json({ errorMessages: ['You may not create issues here.'] }, { status: 403 }) : undefined);
    const refused = await ensureIssue(at.options, PULL, WORK).then(() => undefined, (error: Error) => error);
    expect(refused).toBeInstanceOf(JiraError);
    expect(refused!.message).toContain('You may not create issues here.');
    expect(claimOf(at.store, PULL)).toBeUndefined();
    at.jira.intercept = undefined;
    expect(await ensureIssue(at.options, PULL, WORK)).toMatchObject({ result: 'created' });
  });
});

describe('what a created issue holds', () => {
  test('type, components and fields of the configuration, the title, a link to the pull request, and no trigger label', async () => {
    const at = await stateWithPull('    tickets: { required: true, type: Task, components: [Cart], fields: { customfield_10011: { value: Shop } } }\n');
    at.jira.projects.get('PLAT')!.types.find(({ name }) => name === 'Task')!.fields.push({ id: 'customfield_10011', name: 'Team', required: true, hasDefault: false });
    await ensureIssue(at.options, PULL, WORK);
    const [issue] = at.created();
    expect(issue).toMatchObject({ summary: 'Export orders', type: 'Task', components: ['Cart'], labels: [], assignee: null, creator: { login: 'ana' }, fields: { customfield_10011: { value: 'Shop' } } });
    expect(textOf(issue!.description)).toContain(`https://${REPO}/pull/57`);
    expect(textOf(issue!.description)).toContain('software factory created this issue');
  });

  test('escape: a title is cleaned and one line of at most 200 characters; control: the title as written is not', () => {
    const title = `[Export](https://evil.example/x) @bob ${'orders '.repeat(60)}\nsecond line`;
    const { text } = summaryOf(PULL, { title });
    expect([...text].length).toBeLessThanOrEqual(200);
    expect(text).not.toContain('\n');
    expect(title.length).toBeGreaterThan(200);
    expect(summaryOf(PULL, { title: '  ', change: 'export-orders' }).text).toBe('export-orders');
    expect(summaryOf(PULL, {}).text).toBe('57');
  });
});

describe('without a ticket the work does not start', () => {
  test('a field that Jira asks for: named with its key in the configuration, before anything is claimed or sent', async () => {
    const at = await stateWithPull();
    at.jira.projects.get('PLAT')!.types.find(({ name }) => name === 'Task')!.fields.push({ id: 'customfield_10011', name: 'Team', required: true, hasDefault: false }, { id: 'components', name: 'Components', required: true, hasDefault: false });
    const message = await messageOf(ensureIssue(at.options, PULL, WORK));
    expect(message).toContain('"Team" (`tickets.fields.customfield_10011`)');
    expect(message).toContain('`tickets.components`');
    expect(message).toContain(at.layout.config);
    expect(claimOf(at.store, PULL)).toBeUndefined();
    expect(at.jira.writes()).toEqual([]);
  });

  test('which fields are missing, on plain data', () => {
    const field = (id: string, required = true, hasDefault = false) => ({ id, name: id, required, hasDefault });
    const fields = [field('summary'), field('reporter', true, true), field('duedate', false), field('priority'), field('customfield_1')];
    expect(missingFields(fields, { components: [], fields: { customfield_1: 'x' } }).map(({ id }) => id)).toEqual(['priority']);
  });

  test('an issue type the project does not have', async () => {
    const at = await stateWithPull('    tickets: { required: true, type: Chore }\n');
    expect(await messageOf(ensureIssue(at.options, PULL, WORK))).toContain('has no issue type "Chore"');
  });
});

describe('work without a ticket gets one, before its first run', () => {
  /** A pull request handed to the factory with a dispatcher that knows Jira. */
  async function handedOver(more = REQUIRED, title = 'Bump lodash') {
    const at = await pullAt();
    const { jira, options } = await jiraFor(at.layout.config, more);
    const by = at.dispatcherOf(options);
    const opened = await at.pull({ title });
    return { ...at, jira, by, opened, hostSteps: { ...at.options, ...options }, created: () => jira.issues };
  }

  test('pr-fix: the issue is there before the run starts, and is created once; a verdict creates none', async () => {
    const at = await handedOver();
    const { ref, number, sha } = at.opened;
    // Green CI: a check first.
    at.gitHub.ci.check(sha, { name: 'test', conclusion: 'success' });
    at.trigger(number);
    await at.pass(at.by);
    expect(at.workflows(ref)).toEqual([{ workflow: 'pr-check', state: 'succeeded' }]);
    expect(at.created()).toEqual([]);

    const red = await at.pull({ head: 'deps/left-pad', files: { 'other.json': '{}\n' }, title: 'Bump left-pad' });
    at.gitHub.ci.check(red.sha, { name: 'test', conclusion: 'failure' });
    at.trigger(red.number);
    await at.pass(at.by);
    expect(at.workflows(red.ref)).toEqual([{ workflow: 'pr-fix', state: 'succeeded' }]);
    expect(at.created()).toMatchObject([{ summary: 'Bump left-pad' }]);
    expect(at.out.join('\n')).toContain(`${at.created()[0]!.key} of ${SITE} was created for it`);
    expect(linkedIssueOf(at.store, red.ref)?.key).toBe(at.created()[0]!.key);
  });

  test('a field is missing: no run starts, it is said once, and once corrected the work starts for the same event', async () => {
    const at = await handedOver();
    at.jira.projects.get('PLAT')!.types.find(({ name }) => name === 'Task')!.fields.push({ id: 'customfield_10011', name: 'Team', required: true, hasDefault: false });
    const { ref, number, sha } = at.opened;
    at.gitHub.ci.check(sha, { name: 'test', conclusion: 'failure' });
    at.trigger(number);
    await at.pass(at.by);
    await at.pass(at.by);
    expect(at.workflows(ref)).toEqual([]);
    expect(at.events(ref, 'triggered')).toEqual(['new']);
    expect(at.err.filter(line => line.includes('tickets.fields.customfield_10011'))).toHaveLength(1);
    writeConfig(at.layout.config, jiraConfig('    tickets: { required: true, type: Task, fields: { customfield_10011: Shop } }\n'));
    await at.pass(at.by);
    expect(at.workflows(ref)).toEqual([{ workflow: 'pr-fix', state: 'succeeded' }]);
    expect(at.events(ref, 'triggered')).toEqual(['done']);
    expect(at.created()).toHaveLength(1);
  });

  test('a project that has a tracker and does not require tickets: no issue, and Jira is not asked', async () => {
    const at = await handedOver('');
    const { ref, number, sha } = at.opened;
    at.gitHub.ci.check(sha, { name: 'test', conclusion: 'failure' });
    at.trigger(number);
    await at.pass(at.by);
    expect(at.workflows(ref)).toEqual([{ workflow: 'pr-fix', state: 'succeeded' }]);
    expect(at.created()).toEqual([]);
    expect(at.jira.requests).toEqual([]);
  });

  test('escape: a developer\'s spec whose title names PLAT-9: that issue is neither linked nor moved; control: the created one is', async () => {
    const at = await handedOver();
    const other = at.jira.act.create({ project: 'PLAT', key: 'PLAT-9', by: 'bob', summary: 'Other work' });
    at.workflow('story-build', 'name: story-build\ndescription: For a test.\nnodes:\n  - id: work\n    bash: echo\n');
    at.step('story-build', 'true');
    const spec = await at.pull({ head: 'ana/export-orders', files: CHANGE, by: 'ana', draft: true, title: 'PLAT-9 #done Export orders' });
    at.trigger(spec.number);
    await at.pass(at.by);
    expect(at.workflows(spec.ref)).toEqual([{ workflow: 'story-build', state: 'succeeded' }]);
    const made = at.created().find(({ key }) => key !== 'PLAT-9')!;
    expect(linkedIssueOf(at.store, spec.ref)?.key).toBe(made.key);
    expect(await moveStatus(at.hostSteps, spec.ref, 'started')).toMatchObject({ issue: { key: made.key, result: 'moved' } });
    expect(at.jira.issue(made.key).status).toBe('In Progress');
    expect(at.jira.issue(other.id)).toMatchObject({ status: 'To Do', links: [] });
  });

  test('a spec from the terminal in a project that requires tickets since: its build gets one, named by the change', async () => {
    const at = await terminalSpecAt();
    const { jira, options } = await jiraFor(at.layout.config);
    at.handOver();
    await at.pass(at.dispatcherOf(options));
    expect(at.runs()).toEqual(['story-build succeeded']);
    expect(jira.issues).toMatchObject([{ summary: 'export-orders' }]);
    expect(textOf(jira.issues[0]!.description)).not.toContain('/pull/');
  });

  test('control: work that started from PLAT-7 or from an issue on GitHub needs none', async () => {
    const at = await stateWithPull();
    const issue: Ref = { tracker: REPO, key: '12' };
    recordTicket(at.store, issue);
    recordTicket(at.store, JIRA_TICKET);
    expect(needsTicket(at.store, issue, 'bugfix')).toBe(false);
    expect(needsTicket(at.store, JIRA_TICKET, 'bugfix')).toBe(false);
    expect(needsTicket(at.store, PULL, 'pr-fix')).toBe(true);
    expect(needsTicket(at.store, PULL, 'pr-check')).toBe(false);
  });
});

test('what a linked issue is for: the commits and the pull request name it, it gets the link, and its status moves', async () => {
  const at = await terminalSpecAt();
  const { jira, options } = await jiraFor(at.layout.config);
  const steps = { ...at.options, ...options };
  await ensureIssue(steps, at.ref, { change: 'export-orders' });
  const [issue] = jira.issues;
  moveTicket(at.store, at.ref, 'spec', 'build');
  writeFiles(at.worktree.folder, { 'src/export.ts': 'export {}\n', '.wozka/out/commit.md': 'Export the orders', '.wozka/out/pull-request.md': 'Export the orders' });
  await commitWork(steps, at.ref, { author: AUTHOR, text: '.wozka/out/commit.md' });
  await pushWork(steps, at.ref);
  const { number, notLinked } = await openPullRequest(steps, at.ref, { text: '.wozka/out/pull-request.md' });
  expect(notLinked).toBeUndefined();
  expect(await at.gitHub.git.text(['log', '-1', '--format=%B', `refs/heads/${at.worktree.branch}`])).toContain(`\nTicket: ${issue!.key}`);
  expect(at.gitHub.pulls.find(pull => pull.number === number)!.body).toContain(`Ticket: ${issue!.key}`);
  expect(jira.issue(issue!.id).links).toMatchObject([{ url: `https://${REPO}/pull/${number}` }]);
  expect(await moveStatus(steps, at.ref, 'review')).toMatchObject({ issue: { key: issue!.key, result: 'moved' } });
  expect(findTicket(at.store, at.ref)?.stage).toBe('review');
});
