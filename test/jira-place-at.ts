// The stand-in for Jira as the place of the shared suites (test/jira-contract.ts, test/jira-flow.ts): what its people do there,
// in the form in which `jira/place.ts` does it in a real project.
import { jiraAuthorization } from '../src/jira/token.ts';
import type { JiraPlace, OtherPerson } from './jira-contract.ts';
import { CLOUD_ID, JIRA_TOKEN, type StandInJira } from './stand-in-jira.ts';

/** A call as the holder of the token that the client does not make. */
export const raw = async ({ address, email }: StandInJira, method: string, path: string, body?: unknown, token = JIRA_TOKEN) =>
  await fetch(`${address}/ex/jira/${CLOUD_ID}/rest/api/3${path}`, { method, headers: { authorization: jiraAuthorization(email, token) }, ...(body !== undefined && { body: JSON.stringify(body) }) });

const loginOf = (jira: StandInJira, account: string | null) => (account === null ? null : [...jira.people.values()].find(({ id }) => id === account)!.login);

export function placeAt(jira: StandInJira): JiraPlace {
  const properties = new Map<string, unknown>();
  return {
    site: jira.site, email: jira.email, tokens: async () => JIRA_TOKEN, address: jira.address, project: 'PLAT', type: 'Task',
    clean: async ids => ids.forEach(id => jira.act.remove(id)),
    acts: {
      create: async ({ assignee, ...fields }) => jira.act.create({ ...fields, assignee: loginOf(jira, assignee ?? null) }),
      async labels(id, { add = [], remove = [] }) {
        if (add.length > 0) jira.act.label(id, add, 'ana');
        if (remove.length > 0) jira.act.unlabel(id, remove, 'ana');
      },
      assign: async (id, account) => jira.act.assign(id, loginOf(jira, account), 'ana'),
      edit: async (id, fields) => jira.act.edit(id, fields, 'ana'),
      async comment(id, document, { role, property } = {}) {
        const answer = await raw(jira, 'POST', `/issue/${id}/comment`, { body: document, ...(role !== undefined && { visibility: { type: 'role', value: role } }) });
        if (!answer.ok) throw new Error(`The comment was refused with ${answer.status}`);
        const { id: made } = (await answer.json()) as { id: string };
        if (property !== undefined) properties.set(`${made} ${property.key}`, property.value);
        return made;
      },
      editComment: async (_, comment, document) => jira.act.editComment(comment, document),
      property: async (comment, key) => properties.get(`${comment} ${key}`),
      links: async id => jira.issue(id).links.map(({ url, title }) => ({ url, title })),
      moveProject: async (id, project) => void jira.act.moveProject(id, project, 'ana'),
    },
  };
}

export function otherAt(jira: StandInJira, login: string, shown: boolean): OtherPerson {
  const { id: account, email, rights } = jira.person(login, { hidden: !shown });
  return {
    account, email, shown, edits: rights.edit,
    label: async (id, label) => jira.act.label(id, label, login),
    assign: async (id, assignee) => jira.act.assign(id, loginOf(jira, assignee), login),
    comment: async (id, document) => jira.act.comment(id, document, login).id,
  };
}
