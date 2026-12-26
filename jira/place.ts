// The real Jira, for the tests in this folder. They run only when asked for: docs/testing.md. Nobody has run them yet.
import { beforeAll, describe } from 'bun:test';
import { credentialStore } from '../src/credentials/store.ts';
import { Jira } from '../src/jira/api.ts';
import { checkedSite, jiraAuthorization, noJiraToken, storedJiraTokens } from '../src/jira/token.ts';
import { PROJECT_KEY } from '../src/jira/types.ts';
import { layoutOf, resolveHome } from '../src/layout.ts';
import type { JiraExtras, JiraPlace, OtherPerson, OwnerActs } from '../test/jira-contract.ts';

/** `acme.atlassian.net/TEST`: a site and the key of a project made for tests. */
export const named = process.env.WOZKA_TEST_JIRA ?? '';
const [site = '', project = ''] = named.split('/');
/** The address of the account whose token is stored. */
const email = process.env.WOZKA_TEST_JIRA_EMAIL ?? '';
const type = process.env.WOZKA_TEST_JIRA_TYPE || 'Task';
/** The address of a second account that can see the project, and the service under which its token is stored, kept for these tests alone. */
export const secondEmail = process.env.WOZKA_TEST_JIRA_SECOND ?? '';
export const SECOND = 'wozka-jira-test-second';
/** The credentials of the person who runs the tests. */
const credentials = credentialStore(layoutOf(resolveHome(process.env)));
export const tokens = storedJiraTokens(credentials);

const yesOrNo = (name: string): boolean | undefined => ({ yes: true, no: false })[process.env[name] ?? ''];

/** What the developer says that the project has. What they do not name is reported as skipped. */
export const extras: JiraExtras = {
  otherType: process.env.WOZKA_TEST_JIRA_OTHER_TYPE || undefined,
  component: process.env.WOZKA_TEST_JIRA_COMPONENT || undefined,
  role: process.env.WOZKA_TEST_JIRA_ROLE || undefined,
  otherProject: process.env.WOZKA_TEST_JIRA_OTHER_PROJECT || undefined,
  administers: yesOrNo('WOZKA_TEST_JIRA_ADMINISTERS'),
  links: yesOrNo('WOZKA_TEST_JIRA_LINKS'),
};

/** Reported as skipped unless the developer names a project made for tests. Then a missing token is a failure, with what to do. */
export function describeRealJira(name: string, tests: () => void): void {
  if (named === '') return describe.skip(name, tests);
  describe(name, () => {
    beforeAll(async () => {
      if (named.split('/').length !== 2 || !PROJECT_KEY.test(project)) throw new Error('WOZKA_TEST_JIRA has to be a site and the key of a project made for tests, such as acme.atlassian.net/TEST');
      if (email === '') throw new Error('WOZKA_TEST_JIRA_EMAIL has to be the address of the account whose token is stored');
      if ((await tokens(checkedSite(site))) === undefined) throw noJiraToken(site);
    });
    tests();
  });
}

let cloud: Promise<string> | undefined;
/** The site's id, asked without a token. */
const cloudId = () =>
  (cloud ??= fetch(`https://${checkedSite(site)}/_edge/tenant_info`, { redirect: 'manual' }).then(async answer => {
    const { cloudId: id } = (await answer.json()) as { cloudId?: unknown };
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw new Error(`${site} did not give its id`);
    return id;
  }));

/** A call that the factory never makes, for the tests alone, with this token. */
async function asHolder(token: string, address: string, method: string, path: string, body?: unknown): Promise<any> {
  const answer = await fetch(`https://api.atlassian.com/ex/jira/${await cloudId()}/rest/api/3${path}`, {
    method, redirect: 'manual', headers: { accept: 'application/json', authorization: jiraAuthorization(address, token), 'content-type': 'application/json', 'user-agent': 'willy-wozka-software-factory-tests' },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  if (!answer.ok) throw Object.assign(new Error(`${method} ${path} failed: Jira answered ${answer.status}`), { status: answer.status });
  const text = await answer.text();
  return text === '' ? undefined : JSON.parse(text);
}
const asOwner = async (method: string, path: string, body?: unknown) => await asHolder((await tokens(site))!, email, method, path, body);

const acts: OwnerActs = {
  create: async ({ summary, labels, assignee }) => {
    const { id, key } = await asOwner('POST', '/issue', { fields: { project: { key: project }, issuetype: { name: type }, summary, ...(labels !== undefined && { labels }), ...(assignee !== undefined && { assignee: { accountId: assignee } }) } });
    return { id, key };
  },
  labels: async (id, { add = [], remove = [] }) => void (await asOwner('PUT', `/issue/${id}`, { update: { labels: [...add.map(label => ({ add: label })), ...remove.map(label => ({ remove: label }))] } })),
  assign: async (id, account) => void (await asOwner('PUT', `/issue/${id}/assignee`, { accountId: account })),
  edit: async (id, { summary, description, type: other, components }) =>
    void (await asOwner('PUT', `/issue/${id}`, {
      fields: { ...(summary !== undefined && { summary }), ...(description !== undefined && { description }), ...(other !== undefined && { issuetype: { name: other } }), ...(components !== undefined && { components: components.map(name => ({ name })) }) },
    })),
  comment: async (id, body, { role, property } = {}) =>
    (await asOwner('POST', `/issue/${id}/comment`, { body, ...(role !== undefined && { visibility: { type: 'role', value: role } }), ...(property !== undefined && { properties: [property] }) })).id,
  editComment: async (id, comment, body) => void (await asOwner('PUT', `/issue/${id}/comment/${comment}`, { body })),
  property: async (comment, key) => (await asOwner('GET', `/comment/${comment}/properties/${key}`)).value,
  links: async id => ((await asOwner('GET', `/issue/${id}/remotelink`)) as { object: { url: string; title: string } }[]).map(({ object: { url, title } }) => ({ url, title })),
  async moveProject(id, target) {
    const { issueTypes } = (await asOwner('GET', `/issue/createmeta/${target}/issuetypes`)) as { issueTypes: { id: string; name: string }[] };
    const wanted = issueTypes.find(({ name }) => name === type);
    if (wanted === undefined) throw new Error(`The second project has no issue type ${type}`);
    const { taskId } = await asOwner('POST', '/bulk/issues/move', {
      sendBulkNotification: false,
      targetToSourcesMapping: { [`${target},${wanted.id}`]: { inferClassificationDefaults: true, inferFieldDefaults: true, inferStatusDefaults: true, inferSubtaskTypeDefault: true, issueIdsOrKeys: [id] } },
    });
    // Jira moves it later, on its own.
    for (const until = Date.now() + 90_000; Date.now() < until; await Bun.sleep(2000)) {
      const { status } = await asOwner('GET', `/bulk/queue/${taskId}`);
      if (status === 'COMPLETE') return;
      if (['FAILED', 'CANCELLED', 'DEAD'].includes(status)) break;
    }
    throw new Error('Jira did not move the issue');
  },
};

export const realJira = (): JiraPlace => ({
  site, email, tokens, project, type, acts,
  async clean(ids) {
    const left: string[] = [];
    for (const id of ids) {
      try {
        await asOwner('DELETE', `/issue/${id}`);
      } catch (error) {
        if ((error as { status?: number }).status === 404) continue;
        const key = await new Jira({ site, email, tokens }).issue(id).then(issue => issue?.key, () => undefined);
        left.push(`${key ?? `the issue with the id ${id}`} (${(error as Error).message})`);
      }
    }
    if (left.length > 0) throw new Error(`Not deleted in ${named}: ${left.join(', ')}`);
  },
});

/** The second account, from its token. What it may do in the project is the developer's to say. */
export async function secondPerson(): Promise<OtherPerson> {
  const token = await credentials.read(SECOND, site, `Jira token of the second account for ${site}`);
  if (token === undefined) throw new Error(`There is no Jira token of the second account for ${site}. docs/testing.md says how to add it`);
  const as = (method: string, path: string, body?: unknown) => asHolder(token, secondEmail, method, path, body);
  return {
    account: (await as('GET', '/myself')).accountId, email: secondEmail,
    edits: yesOrNo('WOZKA_TEST_JIRA_SECOND_EDITS') ?? false, shown: yesOrNo('WOZKA_TEST_JIRA_SECOND_SHOWN') ?? false,
    label: async (id, label) => void (await as('PUT', `/issue/${id}`, { update: { labels: [{ add: label }] } })),
    assign: async (id, account) => void (await as('PUT', `/issue/${id}/assignee`, { accountId: account })),
    comment: async (id, body) => (await as('POST', `/issue/${id}/comment`, { body })).id,
  };
}
