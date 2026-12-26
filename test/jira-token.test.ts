import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { SECRET, storedSecrets } from '../src/credentials/secrets.ts';
import { Jira, JiraError } from '../src/jira/api.ts';
import { JIRA_TOKEN as KIND, jiraAuthorization, jiraTokenCommand, noJiraToken, SCOPES, storedJiraTokens } from '../src/jira/token.ts';
import { Outgoing } from '../src/outgoing/text.ts';
import { emptyStore, PLACES } from './credential-stores.ts';
import { JIRA_TOKEN, type StandInJira, standInJira } from './stand-in-jira.ts';

const SITE = 'acme.atlassian.net';
const messageOf = (call: Promise<unknown>) => call.then(() => '', (error: Error) => error.message);
const refusal = (call: Promise<unknown>): Promise<JiraError> => call.then(() => { throw new Error('It was not refused'); }, (error: JiraError) => error);

describe.each(PLACES)('one token per site, in the %s', name => {
  const holding = (entries: Record<string, string> = {}) => {
    const at = emptyStore(name);
    for (const [site, value] of Object.entries(entries)) at.set(KIND.service, site, value);
    return { ...at, tokens: storedJiraTokens(at.store) };
  };

  test('two sites: each has the one that is stored for exactly it', async () => {
    const other = 'ATATT-of-the-other-site';
    const { tokens } = holding({ [SITE]: JIRA_TOKEN, 'umbrella.atlassian.net': other });
    expect([await tokens(SITE), await tokens('umbrella.atlassian.net'), await tokens('initech.atlassian.net')]).toEqual([JIRA_TOKEN, other, undefined]);
  });

  test('a site in another form is not looked up', async () => {
    const at = holding();
    at.refuse();
    for (const site of ['acme.atlassian.net.attacker.example', '-w', 'github.com/acme/webshop']) expect(await messageOf(at.tokens(site))).toContain('is not a Jira site');
  });

  test('one in the shell is not used', async () => {
    const before = process.env.JIRA_API_TOKEN;
    process.env.JIRA_API_TOKEN = JIRA_TOKEN;
    try {
      expect(await holding().tokens(SITE)).toBeUndefined();
    } finally {
      if (before === undefined) delete process.env.JIRA_API_TOKEN;
      else process.env.JIRA_API_TOKEN = before;
    }
  });

  test.each(['ATATT with spaces', 'ATATT-é-made-up', 'x7Qk'])('%j is refused, and not shown', async token => {
    const message = await messageOf(holding({ [SITE]: token }).tokens(SITE));
    expect(message).toContain('so it was not used');
    expect(message).toContain(jiraTokenCommand(SITE));
    expect(message).not.toContain(token);
  });

  test('a store that refuses is an error, and not the same as no token', async () => {
    const { tokens, refuse, refused } = holding({ [SITE]: JIRA_TOKEN });
    refuse();
    expect(await messageOf(tokens(SITE))).toContain(refused);
  });

  test("escape: a secret's name that leads to the token's file; control: a secret stored for sandboxes is found by its name", async () => {
    const at = holding({ [SITE]: JIRA_TOKEN });
    at.set(SECRET.service, 'npm-token', 'made-up-value');
    const secrets = storedSecrets(at.store);
    expect(await messageOf(secrets(`../${KIND.service}/${SITE}`))).toContain('cannot be the name of a secret');
    for (const name of [KIND.service, SITE]) expect(await messageOf(secrets(name))).toContain('There is no secret');
    expect(await secrets('npm-token')).toBe('made-up-value');
  });
});

test('without one, the error names the site, the scopes and the command', () => {
  const { message } = noJiraToken(SITE, ' More.');
  for (const part of [SITE, ' More. ', ...SCOPES]) expect(message).toContain(part);
  expect(message).toEndWith(jiraTokenCommand(SITE));
  expect(jiraTokenCommand(SITE)).toBe(`wozka credential set jira-token ${SITE}`);
  expect(SCOPES).toEqual(['read:jira-work', 'read:jira-user', 'write:jira-work']);
});

describe('where the token goes', () => {
  let jira: StandInJira;
  const stops: (() => Promise<void>)[] = [];
  beforeEach(async () => {
    jira = await standInJira();
    stops.push(jira.stop);
  });
  afterEach(async () => {
    for (const stop of stops.splice(0)) await stop();
  });
  const client = (more: Partial<ConstructorParameters<typeof Jira>[0]> = {}) => new Jira({ site: jira.site, email: jira.email, address: jira.address, tokens: async () => JIRA_TOKEN, ...more });
  const answerWith = (answer: () => Response) => void (jira.intercept = request => (new URL(request.url).pathname.endsWith('tenant_info') ? undefined : answer()));
  const text = Outgoing.jiraComment('x');
  const HEADER = jiraAuthorization('ana@acme.example', JIRA_TOKEN);

  test('without a token nothing is sent, and the error says what to do', async () => {
    const error = await refusal(client({ tokens: async () => undefined }).myself());
    expect(error).toMatchObject({ sent: false, refused: true, message: noJiraToken(SITE).message });
    expect(jira.requests).toEqual([]);
  });

  test('the site is asked for its id without the token, and the API gets it as basic auth', async () => {
    const seen: (string | null)[] = [];
    jira.intercept = request => void seen.push(request.headers.get('authorization'));
    await client().myself();
    expect(jira.requests.map(({ call, token }) => [call, token])).toEqual([['GET /_edge/tenant_info', false], ['GET /rest/api/3/myself', true]]);
    expect(seen).toEqual([null, HEADER]);
    expect(Buffer.from(HEADER.slice('Basic '.length), 'base64').toString()).toBe(`ana@acme.example:${JIRA_TOKEN}`);
  });

  test('without another address, Atlassian gets the calls over HTTPS, and nobody else', async () => {
    const real = globalThis.fetch;
    const asked: [string, boolean, unknown][] = [];
    globalThis.fetch = (async (at: string, options: RequestInit) => {
      asked.push([String(at), JSON.stringify(options.headers).includes(HEADER), options.redirect]);
      return Response.json(String(at).includes('tenant_info') ? { cloudId: jira.cloudId } : { accountId: 'abc', accountType: 'atlassian', displayName: 'Ana', active: true });
    }) as unknown as typeof fetch;
    try {
      await client({ address: undefined }).myself();
    } finally {
      globalThis.fetch = real;
    }
    expect(asked).toEqual([[`https://${SITE}/_edge/tenant_info`, false, 'manual'], [`https://api.atlassian.com/ex/jira/${jira.cloudId}/rest/api/3/myself`, true, 'manual']]);
  });

  test('escape: a redirect', async () => {
    const got: (string | null)[] = [];
    const elsewhere = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: request => (got.push(request.headers.get('authorization')), Response.json({ accountId: 'abc' })) });
    stops.push(() => elsewhere.stop(true));
    const { id } = jira.act.create();
    const to = `http://127.0.0.1:${elsewhere.port}/`;
    for (const status of [301, 302, 303, 307, 308]) {
      answerWith(() => new Response(null, { status, headers: { location: to } }));
      for (const call of [client().myself(), client().comment(id, text)]) {
        const error = await refusal(call);
        expect(error.status).toBe(status);
        expect(error.message).toContain('does not follow a redirect with a token');
      }
    }
    // The site itself can redirect too, before the token is sent.
    jira.intercept = () => new Response(null, { status: 302, headers: { location: to } });
    expect((await refusal(client().myself())).message).toContain('it answered 302');
    expect(got).toEqual([]);
    // Control: a client that follows redirects sends its request there.
    await fetch(`${jira.address}/ex/jira/${jira.cloudId}/rest/api/3/myself`, { headers: { authorization: HEADER } });
    expect(got).toHaveLength(1);
  });

  test('escape: an answer that repeats the token', async () => {
    const encoded = HEADER.slice('Basic '.length);
    const forms = [JIRA_TOKEN, encodeURIComponent(JIRA_TOKEN), encoded, encodeURIComponent(encoded)];
    const said = `You sent ${forms.join(' and ')}`;
    // The last one is cut in the middle of the token when the text is shortened first.
    const answers = [
      { errorMessages: [said], errors: {} }, { errorMessages: [], errors: { authorization: said } }, { code: 400, message: said },
      { errorMessages: [`${'x'.repeat(490)}${JIRA_TOKEN}`], errors: {} }, { errorMessages: [`${'x'.repeat(490)}${encoded}`], errors: {} },
    ];
    for (const status of [400, 401, 403, 404, 500]) {
      for (const answer of answers) {
        answerWith(() => Response.json(answer, { status }));
        const { message, stack } = await refusal(client().transitions('10001'));
        for (const form of [...forms, JIRA_TOKEN.slice(0, 8), encoded.slice(0, 8)]) expect(`${message}\n${stack}`).not.toContain(form);
      }
    }
    // Control: the answer as received holds it.
    answerWith(() => Response.json(answers[0], { status: 400 }));
    const received = await (await fetch(`${jira.address}/ex/jira/${jira.cloudId}/rest/api/3/myself`)).text();
    for (const form of forms) expect(received).toContain(form);
  });

  test('an expired token: the message says so, and names the scopes and the command that replaces it', async () => {
    const error = await refusal(client({ tokens: async () => 'ATATT-an-old-one' }).myself());
    expect(error).toMatchObject({ status: 401, refused: true });
    expect(error.message).toContain(`The Jira token for ${SITE} is not valid or has expired`);
    for (const scope of SCOPES) expect(error.message).toContain(scope);
    expect(error.message).toEndWith(jiraTokenCommand(SITE));
    expect(error.message).not.toContain('ATATT-an-old-one');
  });

  test('a token that was put in the place of the old one is used at the next call', async () => {
    let token = 'ATATT-an-old-one';
    const one = client({ tokens: async () => token });
    await refusal(one.myself());
    token = JIRA_TOKEN;
    expect((await one.myself()).name).toBe('Ana Lima');
  });
});

describe('when Jira asks to wait', () => {
  let jira: StandInJira;
  let other: StandInJira;
  let time = Date.parse('2026-01-05T08:00:00Z');
  beforeEach(async () => {
    [jira, other] = [await standInJira(), await standInJira({ site: 'umbrella.atlassian.net' })];
    time = Date.parse('2026-01-05T08:00:00Z');
  });
  afterEach(async () => {
    await Promise.all([jira.stop(), other.stop()]);
  });
  const client = (at = jira) => new Jira({ site: at.site, email: at.email, address: at.address, tokens: async () => JIRA_TOKEN, now: () => time });
  const answerOnce = (status: number, headers: Record<string, string>) =>
    void (jira.intercept = request => {
      if (new URL(request.url).pathname.endsWith('tenant_info')) return undefined;
      jira.intercept = undefined;
      return Response.json({}, { status, headers });
    });

  test('no call goes to the site before that time, from any client, and another site is read as before', async () => {
    const [one, two] = [client(), client()];
    await one.myself();
    answerOnce(429, { 'retry-after': '60' });
    expect(await refusal(one.myself())).toMatchObject({ status: 429, sent: true, waitUntil: time + 60_000 });
    const before = jira.requests.length;
    time += 59_000;
    for (const waiting of [one, two]) {
      const error = await refusal(waiting.comment('10001', Outgoing.jiraComment('x')));
      expect(error).toMatchObject({ sent: false, refused: true, waitUntil: time + 1000 });
      expect(error.message).toContain('nothing was sent, because acme.atlassian.net asked to wait. Try again after 2026-01-05T08:01:00.000Z.');
    }
    expect(jira.requests).toHaveLength(before);
    expect((await client(other).myself()).name).toBe('Ana Lima');
    time += 1000;
    expect((await one.myself()).name).toBe('Ana Lima');
    expect((await two.myself()).name).toBe('Ana Lima');
  });

  test('a write that was refused so is not repeated by itself', async () => {
    const { id } = jira.act.create();
    answerOnce(429, { 'retry-after': '1' });
    expect(await refusal(client().comment(id, Outgoing.jiraComment('x')))).toMatchObject({ refused: true });
    time += 10_000;
    await client().myself();
    expect(jira.writes()).toHaveLength(1);
    expect(jira.comments).toEqual([]);
  });

  test.each([
    ['a time as a date', 429, { 'retry-after': 'Mon, 05 Jan 2026 08:02:00 GMT' }, 120_000],
    ['the time of the next allowance', 429, { 'x-ratelimit-reset': '2026-01-05T08:05Z' }, 300_000],
    ['no time at all', 429, {}, 60_000],
    ['a busy Jira that names a time', 503, { 'retry-after': '30' }, 30_000],
  ])('%s', async (_, status, headers, wait) => {
    answerOnce(status, headers as Record<string, string>);
    expect(await refusal(client().myself())).toMatchObject({ status, waitUntil: time + wait });
  });

  test('control: a failure without a wait does not hold back the next call', async () => {
    answerOnce(503, {});
    expect((await refusal(client().myself())).waitUntil).toBeUndefined();
    expect((await client().myself()).name).toBe('Ana Lima');
  });

  test('the site asks to wait before it gives its id: nothing was sent with the token', async () => {
    jira.intercept = () => Response.json({}, { status: 429, headers: { 'retry-after': '60' } });
    expect(await refusal(client().myself())).toMatchObject({ sent: false, waitUntil: time + 60_000 });
    expect(jira.requests.map(({ token }) => token)).toEqual([false]);
  });
});
