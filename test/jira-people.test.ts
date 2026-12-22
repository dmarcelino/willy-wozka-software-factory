import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Jira, JiraError } from '../src/jira/api.ts';
import { canInform, type InformPlace, jiraStart, resolvePeople, UnknownPerson } from '../src/jira/people.ts';
import { JIRA_TOKEN, type StandInJira, standInJira } from './stand-in-jira.ts';

let jira: StandInJira;
let client: Jira;
beforeEach(async () => {
  jira = await standInJira();
  client = new Jira({ site: jira.site, email: jira.email, address: jira.address, tokens: async () => JIRA_TOKEN });
});
afterEach(() => jira.stop());
const idOf = (login: string) => jira.people.get(login)!.id;
const failure = (call: Promise<unknown>): Promise<Error> => call.then(() => { throw new Error('It did not fail'); }, (error: Error) => error);
const RUI = { github: 'rui-acme', email: 'rui@acme.example' };

describe('the accounts of listed people', () => {
  test('found: the one person whose address Jira shows, without regard to case', async () => {
    expect(await resolvePeople(client, [RUI])).toEqual({ people: new Set([idOf('rui')]), without: [] });
    expect((await resolvePeople(client, [{ github: 'rui-acme', email: 'Rui@Acme.example' }])).people).toEqual(new Set([idOf('rui')]));
  });

  test('escape: a display name that looks like the address', async () => {
    jira.person('rui', { active: false });
    jira.person('mallory', { name: 'rui@acme.example', email: 'mallory@attacker.example', hidden: true });
    // Jira's search does find them by that name.
    expect((await client.users('rui@acme.example')).filter(({ active }) => active).map(({ id }) => id)).toEqual([idOf('mallory')]);
    const error = await failure(resolvePeople(client, [RUI]));
    expect(error).toBeInstanceOf(UnknownPerson);
    expect(error.message).toContain('acme.atlassian.net shows no person with the address rui@acme.example');
    expect(error.message).toContain('Put the account id in the place of it, as `{ github: rui-acme, jira: <account id> }`');
    // Also when Jira shows the other address.
    jira.person('mallory', { hidden: false });
    expect(await failure(resolvePeople(client, [RUI]))).toBeInstanceOf(UnknownPerson);
    // Control: a person whose address Jira shows as that one is taken, beside the other.
    jira.person('rui', { active: true });
    expect((await resolvePeople(client, [RUI])).people).toEqual(new Set([idOf('rui')]));
  });

  test('a hidden address, a longer address, an app, a customer and an account that was switched off do not count', async () => {
    const wrong: Parameters<StandInJira['person']>[1][] = [{ hidden: true }, { email: 'rui@acme.example.org' }, { type: 'app' }, { type: 'customer' }, { active: false }];
    for (const fields of wrong) {
      jira.person('rui', { hidden: false, email: 'rui@acme.example', type: 'atlassian', active: true, ...fields });
      expect(await failure(resolvePeople(client, [RUI]))).toBeInstanceOf(UnknownPerson);
    }
  });

  test('two people with the address: nobody is guessed', async () => {
    jira.person('rui2', { email: 'rui@acme.example' });
    expect((await failure(resolvePeople(client, [RUI]))).message).toContain('shows more than one person');
  });

  test('without the right to look for people nobody is found, and that stops the start too', async () => {
    jira.browseUsers = false;
    expect(await failure(resolvePeople(client, [RUI]))).toBeInstanceOf(UnknownPerson);
  });

  test('an account id: no address is looked up, and one that Jira does not know stops the start', async () => {
    expect((await resolvePeople(client, [{ github: 'rui-acme', jira: idOf('rui') }])).people).toEqual(new Set([idOf('rui')]));
    expect(jira.requests.some(({ call }) => call.includes('/user/search'))).toBe(false);
    const error = await failure(resolvePeople(client, [{ github: 'rui-acme', jira: '712020:nobody' }]));
    expect(error).toBeInstanceOf(UnknownPerson);
    expect(error.message).toContain('knows no account with the id that is listed for rui-acme');
  });

  test('the account id of an app or a customer is no person', async () => {
    for (const login of ['robot', 'cleo']) expect((await failure(resolvePeople(client, [{ github: 'rui-acme', jira: idOf(login) }]))).message).toContain('is not that of a person');
  });

  test('a login only: known on GitHub, and named', async () => {
    expect(await resolvePeople(client, [{ github: 'kim-acme' }, RUI])).toEqual({ people: new Set([idOf('rui')]), without: ['kim-acme'] });
  });

  test('no answer is not the same as nobody', async () => {
    jira.intercept = request => (request.url.includes('/user/search') ? Response.json({}, { status: 500 }) : undefined);
    const error = await failure(resolvePeople(client, [RUI]));
    expect(error).toBeInstanceOf(JiraError);
    expect(error).not.toBeInstanceOf(UnknownPerson);
  });
});

describe('who can answer the questions of triage', () => {
  let issue: string;
  beforeEach(() => void (issue = jira.act.create({ by: 'cleo' }).id));
  const asks = async (login: string, more: Partial<InformPlace> = {}) => {
    const { id, type } = jira.people.get(login)!;
    return await canInform(client, { id, type }, { issue, inform: undefined, roleMembers: new Set(), ...more });
  };
  /** The roles as the start reads them. */
  const withRoles = async (...inform: string[]) => ({ inform, roleMembers: (await jiraStart(client, { project: 'PLAT', developer: idOf('ana'), inform })).roleMembers });
  const askedForRights = () => jira.requests.filter(({ call }) => call.includes('/user/permission/search') || call.includes('/role')).length;

  test('escape: someone who can only comment', async () => {
    expect(await asks('eve')).toBe(false);
    // Control: somebody who can edit the issue.
    expect(await asks('bob')).toBe(true);
  });

  test('escape: a service desk customer, also when the rights let everyone edit', async () => {
    jira.person('cleo', { rights: { edit: true } });
    expect(await asks('cleo')).toBe(false);
    // Control: Jira does say that the customer can edit, and a colleague under the same rights can answer.
    expect(await client.canEdit(idOf('cleo'), { issue })).toBe(true);
    expect(await asks('bob')).toBe(true);
  });

  test('escape: an app', async () => {
    expect(await asks('robot')).toBe(false);
    // Control: Jira does say that it can edit, and the same account as a person's can answer.
    expect(await client.canEdit(idOf('robot'), { issue })).toBe(true);
    jira.person('robot', { type: 'atlassian' });
    expect(await asks('robot')).toBe(true);
  });

  test('an account of a type that is not known, and nobody at all, cannot', async () => {
    const place = { issue, inform: undefined, roleMembers: new Set<string>() };
    expect(await canInform(client, { id: idOf('bob'), type: 'unknown' }, place)).toBe(false);
    expect(await canInform(client, null, place)).toBe(false);
    expect(askedForRights()).toBe(0);
  });

  test('escape: when Jira does not tell, nobody can', async () => {
    jira.person('ana', { rights: { administer: false } });
    for (const rights of [401, 403, 404] as const) {
      jira.untold.rights = rights;
      expect(await asks('bob')).toBe(false);
    }
    // Control: told to somebody who administers the project.
    jira.person('ana', { rights: { administer: true } });
    expect(await asks('bob')).toBe(true);
  });

  test('any other failure is thrown, so that no answer is lost', async () => {
    for (const status of [400, 429, 500, 502]) {
      jira.intercept = request => (request.url.includes('/permission/') ? Response.json({}, { status, headers: { 'retry-after': '0' } }) : undefined);
      expect(await failure(asks('bob'))).toMatchObject({ status });
    }
  });

  test('a token that is refused altogether is a failure too, not a no', async () => {
    jira.intercept = request => (request.url.endsWith('tenant_info') || request.url.includes('/issue/') ? undefined : Response.json({ code: 401, message: 'Unauthorized' }, { status: 401 }));
    expect(await failure(asks('bob'))).toMatchObject({ status: 401 });
  });

  test('an issue that moved is asked for by its key now', async () => {
    const key = jira.act.moveProject(issue, 'SHOP', 'ana');
    expect(await asks('bob')).toBe(true);
    expect(new URLSearchParams(jira.requests.at(-1)!.query).get('issueKey')).toBe(key);
  });

  test('with a role: only its direct members, read once', async () => {
    const roles = await withRoles('analysts');
    const before = askedForRights();
    expect([await asks('bob', roles), await asks('rui', roles)]).toEqual([true, false]);
    expect(askedForRights()).toBe(before);
    // Control: without the role the other colleague can answer.
    expect(await asks('rui')).toBe(true);
  });

  test('a customer and an app do not count as members of a role either', async () => {
    jira.projects.get('PLAT')!.roles[1]!.people = ['bob', 'cleo', 'robot'];
    const roles = await withRoles('Analysts');
    expect(roles.roleMembers.has(idOf('cleo'))).toBe(true);
    expect([await asks('cleo', roles), await asks('robot', roles), await asks('bob', roles)]).toEqual([false, false, true]);
  });

  test('escape: a role whose members Jira does not tell', async () => {
    jira.person('ana', { rights: { administer: false } });
    expect(await asks('bob', await withRoles('Analysts'))).toBe(false);
    // Control: the same role, told to somebody who administers the project.
    jira.person('ana', { rights: { administer: true } });
    expect(await asks('bob', await withRoles('Analysts'))).toBe(true);
  });

  test('switched off: nobody, and Jira is not asked', async () => {
    const off = await withRoles();
    expect(await asks('bob', off)).toBe(false);
    expect(jira.requests).toEqual([]);
  });
});

describe('what the start says about a project', () => {
  const linesOf = async (more: Partial<Parameters<typeof jiraStart>[1]> = {}) => (await jiraStart(client, { project: 'PLAT', developer: idOf('ana'), ...more })).lines;
  const TASK = { required: true, type: 'Task', components: [], fields: {} };

  test('nothing when there is nothing to know', async () => {
    expect(await linesOf()).toEqual([]);
    expect(await linesOf({ inform: ['Analysts'], tickets: TASK })).toEqual([]);
  });

  test('no right to administer the project: one line says who can answer, and why', async () => {
    jira.person('ana', { rights: { administer: false } });
    const line = (what: string) => `acme.atlassian.net PLAT: only people who can start work can answer triage's questions there. Jira tells ${what} only to somebody with the right "Administer Projects", and your account does not have it.`;
    expect(await linesOf()).toEqual([line('who can edit its issues')]);
    expect(await linesOf({ inform: ['Analysts', 'Developers'] })).toEqual([line('who is in its roles')]);
    // Switched off, there is nothing to say.
    expect(await linesOf({ inform: [] })).toEqual([]);
  });

  test('a role with groups, a role that Jira does not know, and one whose members it does not tell', async () => {
    jira.projects.get('PLAT')!.roles.push({ id: '10400', name: 'Developers', people: ['rui'], groups: ['shop-team'] }, { id: '10401', name: 'Closed', people: ['rui'], groups: [] });
    jira.intercept = request => (request.url.endsWith('/role/10401') ? Response.json({}, { status: 403 }) : undefined);
    const { lines, roleMembers } = await jiraStart(client, { project: 'PLAT', developer: idOf('ana'), inform: ['Developers', 'Testers', 'Closed', 'Analysts'] });
    expect(lines).toEqual([
      'acme.atlassian.net PLAT: the role "Developers" holds a group. Members of a group do not count, only people who are in the role directly.',
      'acme.atlassian.net PLAT: Jira knows no role "Testers" there, so nobody counts by it. Correct `inform` in the machine configuration.',
      'acme.atlassian.net PLAT: Jira does not tell who is in the role "Closed", so nobody counts by it.',
    ]);
    expect(roleMembers).toEqual(new Set([idOf('rui'), idOf('bob')]));
  });

  test('each field that a required ticket still needs, and none that is given or has a default', async () => {
    const { fields } = jira.projects.get('PLAT')!.types[0]!;
    fields.push({ id: 'customfield_7', name: 'Team', required: true, hasDefault: false }, { id: 'customfield_8', name: 'Severity', required: true, hasDefault: true });
    fields.find(({ id }) => id === 'components')!.required = true;
    const lines = await linesOf({ tickets: TASK });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('needs the field "Components"');
    expect(lines[0]).toContain('`tickets.components`');
    expect(lines[1]).toContain('needs the field "Team"');
    expect(lines[1]).toContain('`tickets.fields.customfield_7`');
    expect(await linesOf({ tickets: { ...TASK, components: ['Cart'], fields: { customfield_7: { value: 'Shop' } } } })).toEqual([]);
    // Not asked for when the project requires no tickets.
    expect(await linesOf({ tickets: { ...TASK, required: false } })).toEqual([]);
  });

  test('a type of issue that the project does not have, and fields that Jira does not tell', async () => {
    expect((await linesOf({ tickets: { ...TASK, type: 'Chore' } }))[0]).toContain('Jira offers no issue type "Chore" there');
    jira.intercept = request => (request.url.includes('/createmeta/') ? Response.json({}, { status: 403 }) : undefined);
    expect((await linesOf({ tickets: TASK }))[0]).toContain('Jira does not tell which fields a new issue needs');
  });

  test('no answer is thrown, and not said to be a missing right', async () => {
    jira.intercept = request => (request.url.includes('/permission/') ? Response.json({}, { status: 500 }) : undefined);
    expect(await failure(linesOf())).toMatchObject({ status: 500 });
  });

  test('a project that Jira does not show is not there', async () => {
    jira.projects.get('PLAT')!.hidden = true;
    expect([await client.project('PLAT'), (await client.project('SHOP'))?.key]).toEqual([undefined, 'SHOP']);
  });
});
