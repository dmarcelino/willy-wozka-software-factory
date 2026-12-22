// What the factory takes for granted about Jira. `jira-api.test.ts` tries it with the stand-in, and `jira/contract.test.ts`
// with Jira itself. The facts come from the table in the design of the OpenSpec change jira-tickets; until somebody has run
// `bun run test:jira`, they are read and not tried.
import { describe, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { Jira, JiraError, jqlText, sameName } from '../src/jira/api.ts';
import { adfFingerprint, canonicalOf } from '../src/jira/adf.ts';
import type { JiraTokens } from '../src/jira/token.ts';
import type { FoundIssue, JiraChange } from '../src/jira/types.ts';
import { Outgoing } from '../src/outgoing/text.ts';

export interface JiraPlace {
  site: string;
  email: string;
  tokens: JiraTokens;
  /** The server of the site and of the API. Undefined for Jira itself. */
  address?: string | undefined;
  /** The key of a project made for tests, and a type of issue that needs no field but a summary. */
  project: string;
  type: string;
  acts: OwnerActs;
  /** Deletes these issues. Throws with the keys of those that are left. */
  clean: (ids: readonly string[]) => Promise<void>;
}

/** What the owner of the token does in Jira. There they are calls that the factory itself never makes. */
export interface OwnerActs {
  create(fields: { summary: string; labels?: string[]; assignee?: string }): Promise<{ id: string; key: string }>;
  labels(id: string, change: { add?: string[]; remove?: string[] }): Promise<void>;
  assign(id: string, account: string | null): Promise<void>;
  edit(id: string, fields: { summary?: string; description?: unknown; type?: string; components?: string[] }): Promise<void>;
  /** With a restriction to a role, or with a property set in the same call. Returns Jira's id. */
  comment(id: string, document: unknown, more?: { role?: string; property?: { key: string; value: unknown } }): Promise<string>;
  editComment(id: string, comment: string, document: unknown): Promise<void>;
  /** The value of a property of a comment, or undefined. */
  property(comment: string, key: string): Promise<unknown>;
  links(id: string): Promise<{ url: string; title: string }[]>;
  /** Moves the issue to another project. */
  moveProject(id: string, project: string): Promise<void>;
}

/** What not every project for tests has. A test without what it needs is reported as skipped. */
export interface JiraExtras {
  /** Another type of issue of the project. */
  otherType?: string | undefined;
  component?: string | undefined;
  /** The name of a role that the owner of the token is in. */
  role?: string | undefined;
  /** The key of a second project. */
  otherProject?: string | undefined;
  /** Whether the owner of the token administers the project. */
  administers?: boolean | undefined;
  /** Whether links on issues are switched on. */
  links?: boolean | undefined;
}

/** Another person, for the rules about other people. */
export interface OtherPerson {
  account: string;
  email: string;
  /** Whether they can edit issues of the project. */
  edits: boolean;
  /** Whether their profile shows their address to the owner of the token. */
  shown: boolean;
  label(id: string, label: string): Promise<void>;
  assign(id: string, account: string): Promise<void>;
  comment(id: string, document: unknown): Promise<string>;
}

const paragraph = (text: string) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const refusal = (call: Promise<unknown>): Promise<JiraError | undefined> => call.then(() => undefined, (error: JiraError) => error);

function helpersOf(place: () => JiraPlace) {
  const jira = () => {
    const { site, email, tokens, address } = place();
    return new Jira({ site, email, tokens, address });
  };
  /** Does `work` with an issue of its own, and deletes it, also after a failure. */
  const withIssue = async (work: (issue: { id: string; key: string }) => Promise<void>, fields: { labels?: string[]; assignee?: string } = {}) => {
    const issue = await place().acts.create({ summary: `Made by the tests of the factory ${randomBytes(4).toString('hex')}`, ...fields });
    try {
      await work(issue);
    } finally {
      await place().clean([issue.id]);
    }
  };
  /** Whether the issue's time of its last change moved. */
  const moves = async (id: string, act: () => Promise<unknown>): Promise<boolean> => {
    const before = (await jira().issue(id))!.updated;
    await act();
    return (await jira().issue(id))!.updated > before;
  };
  return { jira, withIssue, moves };
}

const itemsOf = (history: JiraChange[], field: string) => history.flatMap(({ items }) => items.filter(item => item.field === field || item.fieldId === field));

/** The search can be behind. How long it took is in the error when it took too long. */
async function untilFound(search: () => Promise<FoundIssue[]>, id: string): Promise<FoundIssue> {
  const until = Date.now() + 300_000;
  for (;;) {
    const found = (await search()).find(issue => issue.id === id);
    if (found !== undefined) return found;
    if (Date.now() > until) throw new Error('The search did not show the issue within 5 minutes, so the overlap of 10 minutes in the poller may be too short');
    await Bun.sleep(3000);
  }
}

export function describeJira(place: () => JiraPlace, extras: JiraExtras = {}): void {
  const { jira, withIssue, moves } = helpersOf(place);

  test('GET /_edge/tenant_info and /myself: the site gives its id, and Jira says whose token it is', async () => {
    const me = await jira().myself();
    expect(me).toMatchObject({ type: 'atlassian', active: true });
    if (me.email !== undefined) expect(me.email.toLowerCase()).toBe(place().email.toLowerCase());
  });

  test('with another token Jira answers 401', async () => {
    const { site, email, address } = place();
    expect(await refusal(new Jira({ site, email, tokens: async () => 'ATATT-not-a-token-at-all', address }).myself())).toMatchObject({ status: 401, refused: true });
  });

  test('GET /project: one that is there, and one that is not', async () => {
    expect(await jira().project(place().project)).toMatchObject({ key: place().project });
    expect(await jira().project('ZZQXNOTHERE')).toBeUndefined();
  });

  describe('the history', () => {
    test('labels and an assignee set at creation leave no entry', async () => {
      const me = await jira().myself();
      await withIssue(async ({ id, key }) => {
        const issue = (await jira().issue(id))!;
        expect(issue).toMatchObject({ id, key, assignee: { id: me.id }, creator: { id: me.id } });
        expect([...issue.labels].sort()).toEqual(['wozka-contract', 'wozka-contract:bugfix']);
        const history = await jira().history(id);
        expect(itemsOf(history, 'labels')).toEqual([]);
        expect(itemsOf(history, 'assignee')).toEqual([]);
      }, { labels: ['wozka-contract', 'wozka-contract:bugfix'], assignee: me.id });
    });

    test('labels: the whole set before and after as text, in one change for two at once, oldest first, and each moves `updated`', () => withIssue(async ({ id }) => {
      const { acts } = place();
      const me = await jira().myself();
      expect(await moves(id, () => acts.labels(id, { add: ['one', 'two:three'] }))).toBe(true);
      expect(await moves(id, () => acts.labels(id, { remove: ['one'] }))).toBe(true);
      expect(await moves(id, () => acts.labels(id, { add: ['one'] }))).toBe(true);
      const history = (await jira().history(id)).filter(({ items }) => items.some(({ field }) => field === 'labels'));
      const sets = itemsOf(history, 'labels').map(({ fromText, toText }) => [fromText, toText].map(text => (text ?? '').split(' ').filter(label => label !== '').sort()));
      expect(sets).toEqual([[[], ['one', 'two:three']], [['one', 'two:three'], ['two:three']], [['two:three'], ['one', 'two:three']]]);
      expect(history.map(({ author }) => author?.id)).toEqual([me.id, me.id, me.id]);
      expect(history.map(({ at }) => at)).toEqual(history.map(({ at }) => at).sort());
    }));

    test('the assignee: account ids before and after, and it moves `updated`', () => withIssue(async ({ id }) => {
      const me = await jira().myself();
      expect(await moves(id, () => place().acts.assign(id, me.id))).toBe(true);
      expect(await moves(id, () => place().acts.assign(id, null))).toBe(true);
      expect(itemsOf(await jira().history(id), 'assignee').map(({ from, to }) => [from, to])).toEqual([[null, me.id], [me.id, null]]);
    }));

    test('the summary and the description: the old and the new text', () => withIssue(async ({ id }) => {
      const { acts } = place();
      await acts.edit(id, { description: paragraph('First words') });
      expect(await moves(id, () => acts.edit(id, { summary: 'Another summary', description: paragraph('Other words') }))).toBe(true);
      const history = await jira().history(id);
      expect(itemsOf(history, 'summary').at(-1)).toMatchObject({ fieldId: 'summary', toText: 'Another summary' });
      expect(itemsOf(history, 'description').at(-1)).toMatchObject({ fieldId: 'description', fromText: 'First words', toText: 'Other words' });
    }));

    test.skipIf(extras.otherType === undefined)('the issue type: ids and names', () => withIssue(async ({ id }) => {
      expect(await moves(id, () => place().acts.edit(id, { type: extras.otherType! }))).toBe(true);
      const [item] = itemsOf(await jira().history(id), 'issuetype');
      expect(item).toMatchObject({ fromText: place().type, toText: extras.otherType, from: expect.any(String), to: expect.any(String) });
      expect((await jira().issue(id))!.type).toBe(extras.otherType!);
    }));

    test.skipIf(extras.component === undefined)('a component: one item for each that comes or goes', () => withIssue(async ({ id }) => {
      expect(await moves(id, () => place().acts.edit(id, { components: [extras.component!] }))).toBe(true);
      expect(await moves(id, () => place().acts.edit(id, { components: [] }))).toBe(true);
      expect(itemsOf(await jira().history(id), 'components').map(({ fromText, toText }) => [fromText, toText])).toEqual([[null, extras.component!], [extras.component!, null]]);
    }));
  });

  describe('comments', () => {
    test('oldest first, and an edit shows only in the comment and in `updated` of the issue', () => withIssue(async ({ id }) => {
      const { acts } = place();
      const me = await jira().myself();
      const one = await acts.comment(id, paragraph('one'));
      const two = await acts.comment(id, paragraph('two'));
      expect((await jira().comments(id)).map(comment => comment.id)).toEqual([one, two]);
      expect(await moves(id, () => acts.editComment(id, one, paragraph('one, changed')))).toBe(true);
      const [first, second] = await jira().comments(id);
      expect(first).toMatchObject({ id: one, author: { id: me.id }, updatedBy: { id: me.id }, restricted: false });
      expect(canonicalOf(first!.body)).toBe(canonicalOf(paragraph('one, changed')));
      expect(first!.updatedAt > first!.createdAt).toBe(true);
      expect(second!.updatedAt).toBe(second!.createdAt);
      expect(await jira().history(id)).toEqual([]);
    }));

    test.skipIf(extras.role === undefined)('one for a role only is known as restricted', () => withIssue(async ({ id }) => {
      await place().acts.comment(id, paragraph('for some'), { role: extras.role! });
      expect(await jira().comments(id)).toMatchObject([{ restricted: true, body: null }]);
    }));

    /** Every part of the format that the factory writes. */
    const PARTS: Record<string, string> = {
      paragraphs: 'One line.\n\nAnother, with  two spaces and a line  \nbreak.',
      marks: 'Text that is **strong**, *slanted*, ~~gone~~ and `code`, and **both *at* once**.',
      headings: '# One\n\n## Two\n\ntext',
      lists: '- a\n- b\n  - c\n\n3. d\n4. e',
      quote: '> quoted\n>\n> twice',
      code: '```ts\nconst one = 1;\n\n  indented();\n```',
      rule: 'above\n\n---\n\nbelow',
      table: '| a | b |\n|---|---|\n| 1 | 2 |',
      link: 'See [the page](https://github.com/acme/webshop/pull/12) and https://acme.example/x?y=1.',
      characters: 'Ana & Rui <b>, "quotes", 10 €, é, 👍 and @ana, PLAT-7, :smile: and \\backslash.',
    };
    test('POST comment: the text of each part of the format comes back with the same fingerprint', () => withIssue(async ({ id }) => {
      const sent = new Map<string, Outgoing<'jira'>>();
      const names = new Map<string, string>();
      for (const [name, markdown] of Object.entries({ ...PARTS, together: Object.values(PARTS).join('\n\n') })) {
        const text = Outgoing.jiraComment(markdown);
        const posted = await jira().comment(id, text);
        expect(posted).toMatch(/^comment-[1-9]\d*$/);
        sent.set(posted, text);
        names.set(posted, name);
      }
      const read = await jira().comments(id);
      expect(read).toHaveLength(sent.size);
      const changed = read.filter(({ id, body }) => adfFingerprint(body) !== adfFingerprint(JSON.parse(sent.get(`comment-${id}`)!.text))).map(({ id }) => names.get(`comment-${id}`));
      expect(changed).toEqual([]);
    }));

    test('the longest comment of the factory is taken, and a longer one is refused as a whole', () => withIssue(async ({ id }) => {
      await jira().comment(id, Outgoing.jiraComment('A sentence of the longest comment. '.repeat(3000)));
      const refused = await place().acts.comment(id, paragraph('x'.repeat(40_000))).then(() => false, () => true);
      expect(refused).toBe(true);
      expect(await jira().comments(id)).toHaveLength(1);
    }));

    test('a property can be set in the same call', () => withIssue(async ({ id }) => {
      const comment = await place().acts.comment(id, paragraph('with a property'), { property: { key: 'wozka', value: { fingerprint: 'abc' } } });
      expect(await place().acts.property(comment, 'wozka')).toEqual({ fingerprint: 'abc' });
    }));

    test('on an issue that is not there: 404, and certainly not done', async () => {
      expect(await refusal(jira().comment('999999999999', Outgoing.jiraComment('x')))).toMatchObject({ status: 404, refused: true });
    });
  });

  describe('the search', () => {
    const everything = async (jql: string, more: { reconcile?: string[] } = {}) => {
      const found: FoundIssue[] = [];
      for (let next: string | undefined, first = true; first || next !== undefined; first = false) {
        const page = await jira().search(jql, ['labels', 'updated', 'status'], { ...more, next });
        found.push(...page.issues);
        next = page.next;
      }
      return found;
    };

    test('by label and a time in minutes: a new label shows, and an answer has a date', () => withIssue(async ({ id }) => {
      await place().acts.labels(id, { add: ['wozka-contract-search'] });
      const jql = `project = ${jqlText(place().project)} AND labels = ${jqlText('wozka-contract-search')} AND updated >= "-15m"`;
      expect(await untilFound(() => everything(jql), id)).toMatchObject({ id, labels: ['wozka-contract-search'] });
      expect((await jira().search(jql, ['labels'])).date).toBeGreaterThan(0);
    }));

    test('issues the account created, for one whose answer was lost', () => withIssue(async ({ id }) => {
      expect((await untilFound(() => everything(`project = ${jqlText(place().project)} AND creator = currentUser() AND created >= "-15m"`), id)).id).toBe(id);
    }));

    test('an issue named in `reconcileIssues` is current at once', () => withIssue(async ({ id }) => {
      for (const label of ['first', 'second', 'third']) {
        await place().acts.labels(id, { add: [label] });
        const found = await everything(`id in (${id})`, { reconcile: [id] });
        expect(found[0]!.labels).toContain(label);
        expect(found[0]!.updated).toBe((await jira().issue(id))!.updated);
      }
    }));

    test('only the fields that were asked for are there', () => withIssue(async ({ id, key }) => {
      expect((await jira().search(`id in (${id})`, [], { reconcile: [id] })).issues).toEqual([{ id, key }]);
    }));

    test('an issue that was deleted: the search is refused with 400, or leaves it out', async () => {
      let gone = '';
      await withIssue(async ({ id }) => void (gone = id));
      await withIssue(async ({ id }) => {
        const answer = await everything(`id in (${gone}, ${id})`, { reconcile: [id, gone] }).catch((error: unknown) => error);
        if (answer instanceof JiraError) expect(answer.status).toBe(400);
        else expect((answer as FoundIssue[]).map(issue => issue.id)).toEqual([id]);
      });
    });

    test('a project that is not there: 400', async () => {
      expect(await refusal(jira().search('project = "ZZQXNOTHERE" AND labels = "x"', ['labels']))).toMatchObject({ status: 400, refused: true });
    });
  });

  test('transitions: each with the category of its status and what it asks for, and one that is taken shows in the history', () => withIssue(async ({ id }) => {
    const before = (await jira().issue(id))!.status;
    const offered = await jira().transitions(id);
    expect(offered.length).toBeGreaterThan(0);
    const wanted = offered.find(({ to, asks }) => to.id !== before.id && asks.length === 0)!;
    await jira().transition(id, wanted.id);
    expect((await jira().issue(id))!.status).toEqual(wanted.to);
    expect(itemsOf(await jira().history(id), 'status').at(-1)).toMatchObject({ from: before.id, to: wanted.to.id, fromText: before.name, toText: wanted.to.name });
    expect(await refusal(jira().transition(id, '999999'))).toMatchObject({ status: 400, refused: true });
  }));

  test.skipIf(extras.links === false)('POST remotelink: the same address twice is one link', () => withIssue(async ({ id }) => {
    const url = 'https://github.com/acme/webshop/pull/12';
    await jira().link(id, { url, title: 'Pull request 12' });
    await jira().link(id, { url, title: 'Pull request 12, again' });
    expect(await place().acts.links(id)).toEqual([{ url, title: 'Pull request 12, again' }]);
  }));

  describe('people and rights', () => {
    test('GET /user/search: the start of an address finds its account, and nobody is no error', async () => {
      const me = await jira().myself();
      expect((await jira().users(place().email)).map(({ id }) => id)).toContain(me.id);
      expect(await jira().users('zzqx-nobody@acme.example')).toEqual([]);
    });

    test('GET /user: an account by its id, and one that is not there', async () => {
      const me = await jira().myself();
      expect(await jira().user(me.id)).toMatchObject({ id: me.id, type: 'atlassian' });
      expect(await jira().user('712020:00000000-0000-4000-8000-000000000000')).toBeUndefined();
    });

    // One of the two, or both skipped when nobody said which holds.
    if (extras.administers !== false) test.skipIf(extras.administers === undefined)('who can edit, and the roles: told to somebody who administers the project', () => withIssue(async ({ id, key }) => {
      const me = await jira().myself();
      expect(await jira().canEdit(me.id, { project: place().project })).toBe(true);
      expect(await jira().canEdit(me.id, { issue: id })).toBe(true);
      expect(await jira().canEdit(me.id, { issue: key })).toBe(true);
      const roles = await jira().roles(place().project);
      expect(roles.length).toBeGreaterThan(0);
      const members = await Promise.all(roles.map(role => jira().roleMembers(place().project, role.id)));
      expect(members.every(({ groups, people }) => Number.isInteger(groups) && Array.isArray(people))).toBe(true);
    }));

    if (extras.administers !== true) test.skipIf(extras.administers === undefined)('who can edit, and the roles: not told to anybody else', async () => {
      const me = await jira().myself();
      for (const call of [jira().canEdit(me.id, { project: place().project }), jira().roles(place().project)]) expect([401, 403, 404]).toContain((await refusal(call))?.status as number);
    });
  });

  describe('creating', () => {
    test('GET createmeta and POST /issue: the fields of the type, and an issue with a text of the factory', async () => {
      const { project, type } = place();
      const fields = (await jira().createFields(project, type))!;
      expect(fields.find(({ id }) => id === 'summary')).toMatchObject({ required: true, hasDefault: false });
      expect(await jira().createFields(project, 'No such type')).toBeUndefined();
      const description = Outgoing.jiraComment('Made by the tests of the factory.\n\nWork item: github.com/acme/webshop/57');
      const made = await jira().create({ project, type, summary: Outgoing.title('A contract'), description, components: [], fields: {} });
      try {
        const issue = (await jira().issue(made.id))!;
        expect(issue).toMatchObject({ ...made, summary: 'A contract', labels: [], creator: { id: (await jira().myself()).id } });
        expect(sameName(issue.type, type)).toBe(true);
        expect(canonicalOf(issue.description)).toBe(canonicalOf(JSON.parse(description.text)));
      } finally {
        await place().clean([made.id]);
      }
    });

    test('a field that Jira does not know: 400 with the id of the field', async () => {
      const { project, type } = place();
      const refused = await refusal(jira().create({ project, type, summary: Outgoing.title('x'), description: Outgoing.jiraComment('x'), components: [], fields: { customfield_99999: 'x' } }));
      expect(refused).toMatchObject({ status: 400, refused: true });
      expect(refused!.message).toContain('customfield_99999');
    });
  });

  test.skipIf(extras.otherProject === undefined)('an issue moved to another project keeps its id, and its old key still answers', () => withIssue(async ({ id, key }) => {
    await place().acts.moveProject(id, extras.otherProject!);
    const now = (await jira().issue(id))!;
    expect(now.key.startsWith(`${extras.otherProject}-`)).toBe(true);
    expect(await jira().issue(key)).toMatchObject({ id, key: now.key });
    expect((await jira().search(`id in (${id})`, ['status'], { reconcile: [id] })).issues).toMatchObject([{ id, key: now.key }]);
  }));
}

/** The rules about other people, with a second account. */
export function describeJiraOthers(place: () => JiraPlace, other: () => OtherPerson, extras: JiraExtras = {}): void {
  const { jira, withIssue } = helpersOf(place);

  test('the history and the comments name who did it, by account id', () => withIssue(async ({ id }) => {
    const me = await jira().myself();
    const them = other();
    expect(them.account).not.toBe(me.id);
    const comment = await them.comment(id, paragraph('from somebody else'));
    expect(await jira().comments(id)).toMatchObject([{ id: comment, author: { id: them.account, type: 'atlassian' } }]);
    if (!them.edits) return;
    await place().acts.labels(id, { add: ['by-me'] });
    await them.label(id, 'by-them');
    await them.assign(id, me.id);
    const history = await jira().history(id);
    expect(history.filter(({ items }) => items.some(({ field }) => field === 'labels')).map(({ author }) => author?.id)).toEqual([me.id, them.account]);
    expect(history.filter(({ items }) => items.some(({ field }) => field === 'assignee')).map(({ author }) => author?.id)).toEqual([them.account]);
  }));

  test('a user search: the address is there only when the profile shows it', async () => {
    const found = (await jira().users(other().email)).find(({ id }) => id === other().account);
    if (other().shown) expect(found?.email?.toLowerCase()).toBe(other().email.toLowerCase());
    else expect(found?.email).toBeUndefined();
  });

  test.skipIf(extras.administers !== true)('whether they can edit an issue', () => withIssue(async ({ id }) => {
    expect(await jira().canEdit(other().account, { issue: id })).toBe(other().edits);
  }));
}
