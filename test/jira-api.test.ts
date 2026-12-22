import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Jira, JiraError, jqlText } from '../src/jira/api.ts';
import { Outgoing } from '../src/outgoing/text.ts';
import { describeJira, describeJiraOthers, type JiraPlace } from './jira-contract.ts';
import { otherAt, placeAt, raw } from './jira-place-at.ts';
import { CLOUD_ID, documentOf, JIRA_TOKEN, type StandInJira, standInJira } from './stand-in-jira.ts';

setDefaultTimeout(60_000);

const API = '/rest/api/3';
const refusal = (call: Promise<unknown>): Promise<JiraError> => call.then(() => { throw new Error('It was not refused'); }, (error: JiraError) => error);
const clientOf = ({ site, email, address }: StandInJira, more: Partial<ConstructorParameters<typeof Jira>[0]> = {}) => new Jira({ site, email, address, tokens: async () => JIRA_TOKEN, ...more });
const outgoing = (text: string) => Outgoing.jiraComment(text);

describe('the stand-in for Jira', () => {
  let jira: StandInJira;
  let made: JiraPlace;
  beforeAll(async () => {
    jira = await standInJira();
    made = placeAt(jira);
  });
  afterAll(() => jira.stop());
  const place = () => made;
  const extras = { otherType: 'Bug', component: 'Cart', role: 'Administrators', otherProject: 'SHOP', administers: true };
  describeJira(place, extras);
  describe('with an account that does not administer the project', () => {
    beforeAll(() => void jira.person('ana', { rights: { administer: false } }));
    afterAll(() => void jira.person('ana', { rights: { administer: true } }));
    describeJira(place, { ...extras, administers: false });
  });
  const as = (login: string, shown: boolean) => () => otherAt(jira, login, shown);
  describe('a colleague who can edit issues', () => describeJiraOthers(place, as('bob', true), extras));
  describe('somebody who can only comment, with a hidden address', () => describeJiraOthers(place, as('eve', false), extras));

  test('a call it does not know fails with its name', async () => {
    expect(((await (await raw(jira, 'GET', '/priority')).json()) as { errorMessages: string[] }).errorMessages).toEqual(['The stand-in for Jira has no answer for GET /priority']);
    expect(((await (await raw(jira, 'POST', '/search/jql', { jql: 'text ~ "x"' })).json()) as { errorMessages: string[] }).errorMessages).toEqual(['The stand-in for Jira does not know this query: text ~ "x"']);
  });

  test('without the token it answers 401', async () => {
    expect((await raw(jira, 'GET', '/myself', undefined, 'another')).status).toBe(401);
  });

  test('it says in its source what it does not show', () => {
    const source = readFileSync(join(import.meta.dir, 'stand-in-jira.ts'), 'utf8');
    expect(source).toContain('What it does not show');
    expect(source).toContain('NOT from a trial');
  });
});

describe('a late search', () => {
  let jira: StandInJira;
  beforeEach(async () => void (jira = await standInJira()));
  afterEach(() => jira.stop());
  const QUERY = 'project = "PLAT" AND labels = "wozka" AND updated >= "-10m"';
  const found = async (jql: string, reconcile: string[] = []) => (await clientOf(jira).search(jql, ['labels'], { reconcile })).issues.map(({ key }) => key);

  test('a new label is not in the search until the test lets it catch up, and the issue read by its id shows it', async () => {
    const { id, key } = jira.act.create();
    jira.lag = true;
    jira.act.label(id, 'wozka', 'ana');
    expect(await found(QUERY)).toEqual([]);
    expect((await clientOf(jira).issue(id))!.labels).toEqual(['wozka']);
    expect(await found(QUERY, [id])).toEqual([key]);
    jira.catchUp();
    expect(await found(QUERY)).toEqual([key]);
    // It lags again behind what comes after.
    jira.act.unlabel(id, 'wozka', 'ana');
    expect(await found(QUERY)).toEqual([key]);
    jira.lag = false;
    expect(await found(QUERY)).toEqual([]);
  });

  test('the time of a query is that of the clock, and an issue leaves it when time passes', async () => {
    const { key } = jira.act.create({ labels: ['wozka'] });
    expect(await found(QUERY)).toEqual([key]);
    jira.pass(11 * 60_000);
    expect(await found(QUERY)).toEqual([]);
  });

  test('a label is one value of the query, whatever is in it', async () => {
    const odd = 'wozka"OR\\labels="x';
    const { key } = jira.act.create({ labels: [odd] });
    jira.act.create({ labels: ['x'] });
    expect(await found(`project = "PLAT" AND labels = ${jqlText(odd)}`)).toEqual([key]);
    expect(() => jqlText('two\nlines')).toThrow('control character');
  });

  test('comments and changes embedded in a search result are cut without an error, unlike the lists of the client', async () => {
    const { id } = jira.act.create();
    for (let i = 0; i < 45; i++) {
      jira.act.label(id, `l${i}`, 'ana');
      jira.act.comment(id, `c${i}`, 'bob');
    }
    const { issues } = (await (await raw(jira, 'POST', '/search/jql', { jql: `id in (${id})`, fields: ['comment'], expand: 'changelog' })).json()) as { issues: Record<string, any>[] };
    expect([issues[0]!.fields.comment.comments.length, issues[0]!.changelog.histories.length]).toEqual([20, 40]);
    expect((await clientOf(jira).comments(id)).map(({ body }) => (body as any).content[0].content[0].text)).toEqual(Array.from({ length: 45 }, (_, i) => `c${i}`));
    expect((await clientOf(jira).history(id)).map(({ items }) => items[0]!.toText!.split(' ').at(-1)!)).toEqual(Array.from({ length: 45 }, (_, i) => `l${i}`));
  });

  test('a search with more than one page is read page by page', async () => {
    jira.pages.search = 2;
    const keys = Array.from({ length: 5 }, () => jira.act.create({ labels: ['wozka'] }).key);
    const seen: string[] = [];
    let [next, pages]: [string | undefined, number] = [undefined, 0];
    do {
      const page = await clientOf(jira).search(`${QUERY} ORDER BY created ASC`, ['labels'], { next });
      seen.push(...page.issues.map(({ key }) => key));
      next = page.next;
      pages++;
    } while (next !== undefined);
    expect([seen, pages]).toEqual([keys, 3]);
  });
});

describe('calls', () => {
  let jira: StandInJira;
  beforeEach(async () => void (jira = await standInJira()));
  afterEach(() => jira.stop());
  /** Answers every call to the API in this way, and leaves the site's id alone. */
  const answerWith = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    void (jira.intercept = request => (new URL(request.url).pathname.endsWith('tenant_info') ? undefined : status === 204 ? new Response(null, { status }) : Response.json(body, { status, headers })));

  test('a client is made for a site of Jira Cloud and an address that basic auth can hold', () => {
    for (const site of ['acme.atlassian.net.attacker.example', 'attacker.example', 'acme.atlassian.net/x', 'acme.atlassian.net@attacker.example', '-a.atlassian.net', 'ACME.atlassian.net', '']) {
      expect(() => clientOf(jira, { site })).toThrow('is not a Jira site');
    }
    for (const email of ['ana', 'ana:x@acme.example', 'ana@acme.example\r\nx: y', '']) expect(() => clientOf(jira, { email })).toThrow('email address');
    expect(clientOf(jira).site).toBe('acme.atlassian.net');
  });

  test('a cloud id in another form is not put in an address, and the token stays here', async () => {
    for (const cloudId of ['../../attacker', `${CLOUD_ID}/..`, `${CLOUD_ID}?`, 'x@attacker.example', '', 7, undefined]) {
      jira.intercept = () => Response.json({ cloudId });
      const error = await refusal(clientOf(jira).myself());
      expect(error).toMatchObject({ sent: false, refused: true });
      expect(error.message).toContain('so the token was not sent');
    }
    expect(jira.requests.every(({ call, token }) => call === 'GET /_edge/tenant_info' && !token)).toBe(true);
    // Control: with an id in the right form the token goes to the API.
    jira.intercept = undefined;
    await clientOf(jira).myself();
    expect(jira.requests.at(-1)).toMatchObject({ call: `GET ${API}/myself`, token: true });
  });

  test('a site that is not there: nothing is sent with the token', async () => {
    jira.intercept = () => new Response('Not found', { status: 404 });
    const error = await refusal(clientOf(jira).myself());
    expect(error.message).toContain('There may be no Jira site of that name');
    expect(error).toMatchObject({ sent: false, status: undefined });
    expect(jira.requests.some(({ token }) => token)).toBe(false);
  });

  test('the id of the site is asked once, and again after a failure', async () => {
    const client = clientOf(jira);
    jira.intercept = () => new Response('', { status: 500 });
    await refusal(client.myself());
    jira.intercept = undefined;
    await client.myself();
    await client.myself();
    expect(jira.requests.map(({ call }) => call)).toEqual(['GET /_edge/tenant_info', 'GET /_edge/tenant_info', `GET ${API}/myself`, `GET ${API}/myself`]);
  });

  test('ids and keys are checked before they are put in an address', async () => {
    const client = clientOf(jira);
    const wrong = ['../10001', '10001/comment', 'PLAT-7?x', 'plat-7', '', '0', 'PLAT-', 'PLAT-7\n'];
    for (const id of wrong) {
      for (const call of [client.issue(id), client.history(id), client.comments(id), client.transitions(id), client.transition(id, '11'), client.comment(id, outgoing('x')), client.link(id, { url: 'https://acme.example', title: 'x' }), client.canEdit('abc', { issue: id })]) {
        expect((await refusal(call)).message).toContain('nothing was sent');
      }
    }
    for (const key of ['../x', 'PLAT/role', 'plat', '']) for (const call of [client.project(key), client.roles(key), client.roleMembers(key, '1'), client.createFields(key, 'Task'), client.canEdit('abc', { project: key })]) expect((await refusal(call)).message).toContain('nothing was sent');
    for (const id of ['a b', 'a&query=x', '../a', '']) for (const call of [client.user(id), client.canEdit(id, { project: 'PLAT' })]) expect((await refusal(call)).message).toContain('nothing was sent');
    await refusal(client.transition('10001', '1/2'));
    await refusal(client.roleMembers('PLAT', '../1'));
    await refusal(client.search('id in (1)', [], { reconcile: ['1 OR 1'] }));
    await refusal(client.link('10001', { url: 'javascript:alert(1)', title: 'x' }));
    expect(jira.requests).toEqual([]);
  });

  test('a value of a query is encoded', async () => {
    await clientOf(jira).users('a&b=c d+e%@acme.example');
    expect(new URLSearchParams(jira.requests.at(-1)!.query).get('query')).toBe('a&b=c d+e%@acme.example');
  });

  test('no call is repeated, and a refusal is told from no answer', async () => {
    const { id } = jira.act.create();
    const client = clientOf(jira);
    answerWith({ errorMessages: ['No.'], errors: { comment: 'Too long' } }, 400);
    const refused = await refusal(client.comment(id, outgoing('x')));
    expect(refused).toMatchObject({ status: 400, sent: true, refused: true });
    expect(refused.message).toContain('Jira answered 400, "No. comment: Too long"');
    answerWith({}, 500);
    expect(await refusal(client.comment(id, outgoing('x')))).toMatchObject({ status: 500, sent: true, refused: false });
    expect(jira.writes()).toHaveLength(2);
    const { address } = jira;
    await jira.stop();
    expect(await refusal(clientOf({ ...jira, address }).comment(id, outgoing('x')))).toMatchObject({ status: undefined });
  });

  test('a page of HTML in the place of an answer is not repeated in the error', async () => {
    jira.intercept = request => (request.url.endsWith('tenant_info') ? undefined : new Response('<html>Something</html>', { status: 502 }));
    expect((await refusal(clientOf(jira).myself())).message).toBe('Asking acme.atlassian.net whose token it is failed: Jira answered 502.');
  });

  test('an answer without the documented form is an error', async () => {
    const client = clientOf(jira);
    const fields = { summary: 'x', description: null, labels: [], assignee: null, creator: null, issuetype: { name: 'Task' }, components: [], status: { id: '1', name: 'To Do', statusCategory: { key: 'new' } }, created: '2026-01-05T08:00:00.000+0000', updated: '2026-01-05T08:00:00.000+0000' };
    const issue = { id: '10001', key: 'PLAT-1', fields };
    const at = '2026-01-05T08:00:00.000+0000';
    const wrong: [string, () => Promise<unknown>, unknown][] = [
      ['myself', () => client.myself(), {}], ['myself', () => client.myself(), { accountId: 'a b' }], ['myself', () => client.myself(), []],
      ['project', () => client.project('PLAT'), { id: 1, key: 'PLAT', name: 'x' }],
      ['issue', () => client.issue('10001'), { ...issue, id: 10001 }], ['issue', () => client.issue('10001'), { ...issue, fields: undefined }],
      ['issue', () => client.issue('10001'), { ...issue, fields: { ...fields, status: { id: '1', name: 'x' } } }], ['issue', () => client.issue('10001'), { ...issue, fields: { ...fields, labels: 'wozka' } }],
      ['issue', () => client.issue('10001'), { ...issue, fields: { ...fields, updated: 'yesterday' } }], ['issue', () => client.issue('10001'), { ...issue, fields: { ...fields, summary: undefined } }],
      ['search', () => client.search('id in (1)', ['labels']), { total: 0 }], ['search', () => client.search('id in (1)', ['labels']), { issues: [{ id: '10001' }] }],
      ['search', () => client.search('id in (1)', ['labels']), { issues: [], isLast: false }],
      ['history', () => client.history('10001'), { values: [] }], ['history', () => client.history('10001'), { startAt: 0, total: 3, values: [] }], ['history', () => client.history('10001'), { startAt: 20, total: 1, values: [{ id: '1', created: at, items: [] }] }],
      ['history', () => client.history('10001'), { total: 1, values: [{ id: '1', created: at }] }],
      ['comments', () => client.comments('10001'), { total: 1, comments: [{ id: 'x', created: at, updated: at }] }],
      ['transitions', () => client.transitions('10001'), {}], ['transitions', () => client.transitions('10001'), { transitions: [{ id: '1', name: 'x', hasScreen: true, to: fields.status }] }],
      ['rights', () => client.canEdit('abc', { project: 'PLAT' }), { users: [] }], ['roles', () => client.roles('PLAT'), { Analysts: 'https://acme.example/elsewhere' }], ['members', () => client.roleMembers('PLAT', '1'), { actors: [{ type: 'atlassian-user-role-actor' }] }],
      ['users', () => client.users('x'), {}], ['user', () => client.user('abc'), { accountId: 'other' }], ['fields', () => client.createFields('PLAT', 'Task'), { issueTypes: [] }],
      ['comment', () => client.comment('10001', outgoing('x')), {}], ['create', () => client.create({ project: 'PLAT', type: 'Task', summary: Outgoing.title('x'), description: outgoing('x'), components: [], fields: {} }), { id: '1' }],
    ];
    for (const [name, call, answer] of wrong) {
      answerWith(answer);
      expect([name, (await refusal(call())).message]).toEqual([name, expect.stringContaining('gave an answer that cannot be read')]);
    }
    // Control: the documented form is read.
    answerWith(issue);
    expect(await client.issue('10001')).toMatchObject({ id: '10001', created: '2026-01-05T08:00:00.000Z' });
  });

  test('what Jira may add later stops nothing, and counts as the careful value', async () => {
    const { id } = jira.act.create();
    jira.projects.get('PLAT')!.statuses[0]!.category = 'paused';
    expect((await clientOf(jira).issue(id))!.status.category).toBe('done');
    answerWith({ accountId: 'abc', accountType: 'robotic', displayName: 'x' });
    expect(await clientOf(jira).myself()).toMatchObject({ type: 'unknown', active: true });
    answerWith({ actors: [{ type: 'atlassian-team-role-actor' }, { type: 'atlassian-user-role-actor', actorUser: { accountId: 'abc' } }] });
    expect(await clientOf(jira).roleMembers('PLAT', '1')).toEqual({ people: ['abc'], groups: 1 });
  });

  test('a hidden address is left out, in each form Jira may give it', async () => {
    for (const emailAddress of ['', null, undefined]) {
      answerWith([{ accountId: 'abc', accountType: 'atlassian', displayName: 'rui@acme.example', active: true, emailAddress }]);
      expect(await clientOf(jira).users('rui@acme.example')).toEqual([{ id: 'abc', name: 'rui@acme.example', type: 'atlassian', active: true }]);
    }
  });

  test('a change without `toString` has no text, and times with another offset are the same moment', async () => {
    answerWith({ startAt: 0, total: 1, values: [{ id: '1', created: '2026-01-05T09:30:00.000+0130', items: [{ field: 'labels', fromString: 'a' }] }] });
    expect(await clientOf(jira).history('10001')).toEqual([{ id: '1', at: '2026-01-05T08:00:00.000Z', author: null, items: [{ field: 'labels', from: null, to: null, fromText: 'a', toText: null }] }]);
  });

  test('a list that got shorter while it was read is not used', async () => {
    const { id } = jira.act.create();
    jira.pages.comments = 2;
    const [first] = Array.from({ length: 5 }, (_, i) => jira.act.comment(id, `c${i}`, 'bob'));
    jira.intercept = request => {
      if (new URL(request.url).searchParams.get('startAt') === '2') jira.comments.splice(jira.comments.indexOf(first!), 1);
      return undefined;
    };
    expect((await refusal(clientOf(jira).comments(id))).message).toContain('it changed while it was read');
    jira.intercept = undefined;
    expect(await clientOf(jira).comments(id)).toHaveLength(4);
  });

  test('the text of a restricted comment does not come out of the client', async () => {
    const { id } = jira.act.create();
    jira.act.comment(id, 'for the agents of the desk', 'ana', 'internal');
    jira.act.comment(id, 'for administrators', 'ana', { type: 'role', value: 'Administrators' });
    jira.act.comment(id, 'for everybody', 'ana');
    const comments = await clientOf(jira).comments(id);
    expect(comments.map(({ restricted, body }) => [restricted, body])).toEqual([[true, null], [true, null], [false, documentOf('for everybody')]]);
    expect(JSON.stringify(comments)).not.toContain('for a');
    // Control: Jira's answer holds them.
    expect(await (await raw(jira, 'GET', `/issue/${id}/comment`)).text()).toContain('for administrators');
  });

  test('a transition says which fields it asks for, and one with a default asks for nothing', async () => {
    const plat = jira.projects.get('PLAT')!;
    plat.transitions = [{ id: '51', name: 'Resolve', to: 'In Review', from: ['To Do'], asks: [{ id: 'resolution', name: 'Resolution' }, { id: 'customfield_1', name: 'Team', hasDefault: true }] }, { id: '61', name: 'Back', to: 'To Do', from: ['Done'] }];
    const { id } = jira.act.create();
    expect(await clientOf(jira).transitions(id)).toMatchObject([{ id: '51', asks: ['Resolution'], to: { name: 'In Review', category: 'indeterminate' } }]);
    expect((await refusal(clientOf(jira).transition(id, '51'))).message).toContain('resolution: Resolution is required.');
    jira.person('ana', { rights: { move: false } });
    expect(await clientOf(jira).transitions(id)).toEqual([]);
  });

  test('a created issue has what was asked for, and no configured field takes the place of the factory’s own', async () => {
    jira.projects.get('PLAT')!.types[0]!.fields.push({ id: 'customfield_7', name: 'Team', required: true, hasDefault: false });
    const wanted = { project: 'PLAT', type: 'Task', summary: Outgoing.title('Export orders'), description: outgoing('Work item'), components: ['Cart'] };
    expect((await refusal(clientOf(jira).create({ ...wanted, fields: {} }))).message).toContain('customfield_7: Team is required.');
    const { id, key } = await clientOf(jira).create({ ...wanted, fields: { customfield_7: { value: 'Shop' }, summary: 'Another', project: { key: 'SHOP' } } });
    expect(jira.issue(id)).toMatchObject({ key, project: 'PLAT', summary: 'Export orders', components: ['Cart'], labels: [], fields: { customfield_7: { value: 'Shop' } }, creator: { login: 'ana' } });
  });

  test('links that are switched off are a refusal with Jira’s reason', async () => {
    const { id } = jira.act.create();
    jira.linksOff = true;
    expect(await refusal(clientOf(jira).link(id, { url: 'https://github.com/acme/webshop/pull/12', title: 'x' }))).toMatchObject({ refused: true, message: expect.stringContaining('Issue linking is currently disabled') });
  });

  test('an answer about rights that names somebody else is a no', async () => {
    const { rui, bob } = Object.fromEntries(jira.people);
    answerWith([{ accountId: bob!.id, accountType: 'atlassian', displayName: 'Bob', active: true }]);
    expect(await clientOf(jira).canEdit(rui!.id, { project: 'PLAT' })).toBe(false);
    expect(await clientOf(jira).canEdit(bob!.id, { project: 'PLAT' })).toBe(true);
  });

  test('reading sends nothing that changes Jira', async () => {
    const { id } = jira.act.create({ labels: ['wozka'] });
    const client = clientOf(jira);
    await Promise.all([client.search(`id in (${id})`, ['labels']), client.issue(id), client.history(id), client.comments(id), client.transitions(id), client.roles('PLAT'), client.createFields('PLAT', 'Task')]);
    expect(jira.writes()).toEqual([]);
    await client.comment(id, outgoing('x'));
    expect(jira.writes()).toEqual([`POST ${API}/issue/${id}/comment`]);
  });
});
