import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Rule } from '../src/sandbox-defaults.ts';
import { inRange, isAddress, without } from '../src/sandbox/addresses.ts';
import { assertNoOtherCredential } from '../src/sandbox/credentials.ts';
import { PRESETS, registriesOf, REGISTRY_HOSTS, TOOLS } from '../src/sandbox/presets.ts';
import { INSTALL_HOSTS, installSites } from '../src/sandbox/toolchain.ts';
import { allBut, allButPath, CannotNarrow, CLAUDE_PROVIDER, CLAUDE_SITES, CODEX_PROVIDERS, matches, needsAddress, ruleKey, rulesFor, type Site, siteName, type Surroundings } from '../src/sandbox/sites.ts';

const OWN = ['192.0.2.10', '2001:db8::10', '192.168.1.7', '127.0.0.1', '::1', 'fe80::1'];
const read = (host: string, more: Partial<Site> = {}): Site => ({ host, port: 443, access: 'read', ...more });
const full = (host: string): Site => ({ host, port: 443, access: 'full' });
const allowing = (...resources: string[]): Rule => ({
  id: 'x', scope: 'global', type: 'network', allows: true, resources, active: true, actions: ['net:connect:tcp'], whole: true, editable: true, local: true,
});

const rulesOf = (sites: Site[], more: Partial<Surroundings> = {}) => rulesFor(sites, { others: [], own: OWN, addresses: new Map(), ...more });
const keys = (...args: Parameters<typeof rulesOf>) => rulesOf(...args).rules.map(ruleKey);

/** What sbx decides for a connection, by the rules of the factory and those of the machine. A block wins. */
function open(name: string, sites: Site[], others: Rule[], port = 443): boolean {
  const covers = (resource: string) => {
    const [, host = '', its = '*'] = /^(.*?)(?::(\d+|\*))?$/.exec(resource.toLowerCase())!;
    return !isAddress(resource) && (its === '*' || its === String(port)) && matches(host, name);
  };
  const { rules } = rulesOf(sites, { others });
  const connection = rules.filter(rule => !rule.allows && rule.methods === undefined);
  if (connection.some(rule => covers(rule.resource))) return false;
  return [...others.flatMap(rule => rule.resources), ...rules.filter(rule => rule.allows).map(rule => rule.resource)].some(covers);
}

describe('addresses', () => {
  test.each([
    ['10.1.2.3', '10.0.0.0/8', true], ['11.0.0.0', '10.0.0.0/8', false], ['10.0.0.0/16', '10.0.0.0/8', true], ['10.0.0.0/7', '10.0.0.0/8', false],
    ['::ffff:10.1.2.3', '10.0.0.0/8', true], ['::ffff:a01:203', '10.0.0.0/8', true], ['fd00::1', 'fc00::/7', true], ['fe80::1%en0', 'fe80::/10', true],
    ['2001:db8::1', '0.0.0.0/0', false], ['1.2.3.4', '0.0.0.0/0', true], ['::1', '::/128', false],
  ])('%s in %s: %p', (address, range, expected) => expect(inRange(address, range)).toBe(expected));

  test('a name, a pattern and a wrong range are no address', () => {
    for (const text of ['example.com', '*', '10.0.0.0/33', '10.0.0', '10.0.0.0/8/8', '', '10.0.0.0/x']) expect({ text, is: isAddress(text) }).toEqual({ text, is: false });
  });

  test.each([
    ['10.0.0.0/8', '10.20.30.40'],
    ['192.168.0.0/16', '192.168.0.0'],
    ['192.168.0.0/16', '192.168.255.255'],
    ['fc00::/7', 'fd12:3456:789a::1'],
  ])('%s without %s holds its neighbours and not the address', (range, address) => {
    const rest = without(range, [address]);
    const bits = range.includes(':') ? 128 : 32;
    expect(rest).toHaveLength(bits - Number(range.split('/')[1]));
    expect(rest.some(part => inRange(address, part))).toBe(false);
    // Together they have the size of the range less one, and none reaches outside it.
    const sizes = rest.map(part => 1n << BigInt(bits - Number(part.split('/')[1])));
    expect(sizes.reduce((a, b) => a + b)).toBe((1n << BigInt(bits - Number(range.split('/')[1]))) - 1n);
    expect(rest.every(part => inRange(part, range))).toBe(true);
  });

  test('without two addresses, and without one from elsewhere', () => {
    const rest = without('10.0.0.0/30', ['10.0.0.1', '10.0.0.2']);
    expect(rest).toEqual(['10.0.0.0/32', '10.0.0.3/32']);
    expect(without('10.0.0.0/8', ['192.0.2.1'])).toEqual(['10.0.0.0/8']);
    expect(without('fc00::/127', ['fc00::1'])).toEqual(['fc00::/128']);
  });
});

describe('the rules for a list of sites', () => {
  test('a site to read from, and one with full access', () => {
    expect(keys([read('registry.example.com'), full('api.example.com')]).slice(0, 4)).toEqual([
      'allow api.example.com:443',
      'deny TRACE api.example.com',
      'allow GET,HEAD registry.example.com:443',
      'deny DELETE,OPTIONS,PATCH,POST,PUT,TRACE registry.example.com',
    ]);
  });

  test('the same list gives the same rules, in whatever order and however often a site is named', () => {
    const [a, b, c] = [read('a.example.com'), full('b.example.com'), read('c.example.com', { port: 8443 })];
    const others = [allowing('**.example.com:443', 'x.example.org')];
    expect(rulesOf([c, a, b, a], { others })).toEqual(rulesOf([a, b, c], { others }));
    expect(new Set(keys([a, b, c], { others })).size).toBe(keys([a, b, c], { others }).length);
  });

  test('full access wins when a site is named for both', () => {
    expect(keys([read('api.example.com'), full('api.example.com')]).filter(key => key.includes('api.example'))).toEqual(['allow api.example.com:443', 'deny TRACE api.example.com']);
  });

  test("the host's names and addresses, and private networks, are blocked with any list", () => {
    const blocked = keys([]);
    for (const resource of [
      'localhost', '**.docker.internal', '127.0.0.0/8', '::1/128', '0.0.0.0/8', '::/128', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10',
      '169.254.0.0/16', 'fc00::/7', 'fe80::/10', '192.0.2.10', '2001:db8::10',
    ]) expect(blocked).toContain(`deny ${resource}`);
    // sbx would make `0.0.0.0/0` of it, which closes the listed sites too.
    expect(blocked.filter(key => key.includes('ffff'))).toEqual([]);
  });

  test('what the kit and the machine allow and the list does not is blocked, and the rest is left alone', () => {
    const others = [allowing('api.anthropic.com:443', 'claude.com:443', 'deb.debian.org:80'), allowing('203.0.113.0/24', '198.51.100.1', '[2001:db8::99]:443', 'Docs.Example.COM')];
    const blocked = keys([...CLAUDE_SITES], { others });
    for (const resource of ['claude.com', 'deb.debian.org', '203.0.113.0/24', '198.51.100.1', '2001:db8::99', 'docs.example.com']) expect(blocked).toContain(`deny ${resource}`);
    expect(blocked).not.toContain('deny api.anthropic.com');
  });

  test('a rule that is not in force, or that blocks, makes no difference', () => {
    const others = [{ ...allowing('a.example.com'), active: false }, { ...allowing('b.example.com'), allows: false }];
    expect(keys([], { others })).toEqual(keys([]));
  });

  test('another port of a listed site that the machine allows is blocked', () => {
    const list = [read('registry.example.com')];
    expect(keys(list, { others: [allowing('registry.example.com:8080')] })).toContain('deny registry.example.com:8080');
    expect(keys(list, { others: [allowing('registry.example.com')] })).toContain('deny registry.example.com:80');
    expect(keys(list, { others: [allowing('registry.example.com:443')] })).toEqual(keys(list));
  });
});

describe('sites in a private network', () => {
  const internal = read('maven.example.com', { internal: true });

  test('opens the one address, and nothing else there', () => {
    const { rules } = rulesOf([internal], { addresses: new Map([['maven.example.com', ['10.20.30.40']]]) });
    const ranges = rules.filter(rule => !rule.allows && isAddress(rule.resource)).map(rule => rule.resource);
    expect(ranges.some(range => inRange('10.20.30.40', range))).toBe(false);
    for (const other of ['10.20.30.41', '10.0.0.1', '192.168.1.1', '127.0.0.1']) expect(ranges.some(range => inRange(other, range))).toBe(true);
  });

  test('its address is needed, and one without is an error', () => {
    expect(needsAddress(internal, [])).toBe(true);
    expect(needsAddress(read('a.example.com'), [])).toBe(false);
    expect(() => rulesOf([internal])).toThrow('maven.example.com');
  });

  test.each(['127.0.0.1', '::1', '::ffff:127.0.0.1', '0.0.0.0', '169.254.1.1', '192.168.1.7', '192.0.2.10'])('an address of this machine is refused: %s', address => {
    expect(() => rulesOf([internal], { addresses: new Map([['maven.example.com', ['10.0.0.1', address]]]) })).toThrow('leads to this machine');
  });

  test('a listed name that is not marked stays closed there by the blocks on the ranges', () => {
    const { rules } = rulesOf([read('maven.example.com')], { addresses: new Map([['maven.example.com', ['10.20.30.40']]]) });
    expect(rules.map(ruleKey)).toContain('deny 10.0.0.0/8');
  });
});

describe('a pattern of the machine', () => {
  const ports = [80, 443, 8080];
  /** Names close to the listed ones, far from them, and above and below them. */
  const others = [
    'example.com', 'x.example.com', 'reg.example.com', 'registr.example.com', 'registryx.example.com', 'xregistry.example.com', 'registri.example.com',
    'x.registry.example.com', 'a.b.registry.example.com', 'registry.x.example.com', 'r.example.com', '-.example.com', '_dmarc.example.com', 'registry-2.example.com',
    'REGISTRYX.example.com', 'ns.example.com', '0.example.com', 'xn--registry-9za.example.com',
  ];
  const cases: [string, string[]][] = [
    ['registry', ['registry.example.com']],
    ['one letter', ['r.example.com']],
    ['two letters', ['ns.example.com']],
    ['three letters', ['reg.example.com']],
    ['two names', ['registry.example.com', 'reg.example.com']],
    ['a name with a hyphen that starts like another', ['plugins.example.com', 'plugins-artifacts.example.com', 'services.example.com']],
    ['two parts in front', ['registry.eu.example.com']],
    ['two parts, and one above it', ['registry.eu.example.com', 'eu.example.com', 'registry.example.com']],
    ['the bare domain', ['example.com']],
    ['the bare domain and a name', ['example.com', 'registry.example.com']],
  ];

  for (const pattern of ['*.example.com', '**.example.com', '**.example.com:443', '*.EXAMPLE.com']) {
    test.each(cases)(`${pattern} is brought back to the list: %s`, (_, names) => {
      const sites = names.map(name => read(name));
      const rules = [allowing(pattern)];
      const candidates = [...new Set([...others, ...cases.flatMap(([, its]) => its), 'eu.example.com', 'x.eu.example.com', 'x.registry.eu.example.com'])];
      for (const name of candidates) {
        for (const port of ports) {
          const listed = names.includes(name.toLowerCase()) && port === 443;
          // The other ports of a listed name are closed when the pattern has a port, and else for everything but reading.
          if (names.includes(name) && port !== 443) continue;
          expect({ name, port, open: open(name, sites, rules, port) }).toEqual({ name, port, open: listed });
        }
      }
    });
  }

  test('every name of up to three letters is closed, except the listed ones', () => {
    const alphabet = ['a', 'b', '-', '0'];
    const words = alphabet.flatMap(a => [a, ...alphabet.flatMap(b => [a + b, ...alphabet.map(c => a + b + c)])]);
    const listed = ['a', 'ab', 'a-b', '0b0'];
    const patterns = allBut('example.com', listed.map(word => `${word}.example.com`));
    const left = words.filter(word => !patterns.some(pattern => matches(pattern, `${word}.example.com`)));
    expect(left.sort()).toEqual(listed.sort());
  });

  test('that covers no listed site is blocked as it is', () => {
    expect(keys([read('a.example.com')], { others: [allowing('**.example.org', 'dev-*.example.net:443')] })).toEqual(expect.arrayContaining(['deny **.example.org', 'deny dev-*.example.net']));
  });

  test('two patterns over the same name', () => {
    const rules = [allowing('**.example.com'), allowing('*.eu.example.com')];
    const sites = [read('registry.eu.example.com')];
    expect(open('registry.eu.example.com', sites, rules)).toBe(true);
    for (const name of ['x.eu.example.com', 'eu.example.com', 'x.example.com']) expect({ name, open: open(name, sites, rules) }).toEqual({ name, open: false });
  });

  test('asks sbx about the listed names and about others close to them', () => {
    const { expected } = rulesOf([read('registry.example.com')], { others: [allowing('**.example.com')] });
    expect(expected.open).toEqual(['registry.example.com:443']);
    expect(expected.closed).toEqual(expect.arrayContaining(['example.com:443', 'registr.example.com:443', 'x.registry.example.com:443']));
    expect(rulesOf([read('registry.example.com')]).expected).toEqual({ open: [], closed: [] });
  });

  test.each([
    ['reg?stry.*.example.com', 'registry.eu.example.com'],
    ['registry.*.example.com', 'registry.eu.example.com'],
    ['**.eu.*.com', 'registry.eu.example.com'],
    ['[qr]egistry.eu.example.com', 'registry.eu.example.com'],
    ['*.example.*', 'registry.example.com'],
    ['registry**', 'registry.example.com'],
  ])('in a form that cannot be brought back is refused, with its name and the site: %s', (pattern, site) => {
    const refused = () => rulesOf([read(site)], { others: [allowing(pattern)] });
    expect(refused).toThrow(CannotNarrow);
    expect(refused).toThrow(`allows ${pattern}. That includes ${site},`);
  });

  test('a range that holds the address of a listed site is refused', () => {
    const others = [allowing('203.0.113.0/24')];
    const site = read('registry.example.com');
    expect(needsAddress(site, others)).toBe(true);
    expect(() => rulesOf([site], { others, addresses: new Map([[site.host, ['203.0.113.5']]]) })).toThrow(CannotNarrow);
    expect(keys([site], { others, addresses: new Map([[site.host, ['198.51.100.5']]]) })).toContain('deny 203.0.113.0/24');
  });
});

describe("Codex's one path of ChatGPT", () => {
  const PATH = '/backend-api/codex/responses';
  const [site] = CODEX_PROVIDERS.chatgpt.sites as [Site];
  /** What sbx decides for a request, on a machine that allows the whole site. */
  const goesOut = (path: string, method = 'POST') => {
    const about = rulesOf([site], { others: [allowing('chatgpt.com:443')] }).rules.filter(({ resource }) => matches(resource.replace(/:443$/, ''), 'chatgpt.com'));
    const covers = (rule: (typeof about)[number]) => rule.methods === undefined || (rule.methods.includes(method) && (rule.path === undefined || (path === '/' ? rule.path === '/' : new Bun.Glob(rule.path.slice(1)).match(path.slice(1)))));
    return !about.some(rule => !rule.allows && covers(rule));
  };

  test('is open for POST alone', () => {
    expect(goesOut(PATH)).toBe(true);
    for (const method of ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE']) expect({ method, out: goesOut(PATH, method) }).toEqual({ method, out: false });
  });

  test('every other path is closed: shorter, longer, one letter less, more or another, and other parts of the site', () => {
    const parts = PATH.slice(1).split('/');
    const changed = parts.flatMap((part, at) => [
      ...Array.from(part, (_, i) => part.slice(0, i) + part.slice(i + 1)), ...Array.from(part, (_, i) => `${part.slice(0, i)}~${part.slice(i + 1)}`), ...Array.from({ length: part.length }, (_, i) => part.slice(0, i + 1)),
      ...Array.from(`${part}x`, (_, i) => `${part.slice(0, i)}-${part.slice(i)}`), ...Array.from(part, letter => part + letter), '~', part + part, `${part}.`, `.${part}`, `${part};x`,
    ].map(other => `/${parts.with(at, other).join('/')}`));
    const others = ['/', '/me', '/backend-api', '/backend-api/me', '/backend-api/codex', '/backend-api/conversations', '/backend-api/codex/usage', '/backend-api/accounts/check', `${PATH}/x`, `${PATH}/x/y/z`, `/x${PATH}`, '/x/codex/responses', '/backend-api/x/responses'];
    for (const path of new Set([...changed, ...others])) if (path !== PATH) expect({ path, out: goesOut(path) }).toEqual({ path, out: false });
  });

  test('works for any path', () => {
    for (const path of ['/a', '/ab/c', '/aa/aab']) {
      const patterns = allButPath(path);
      const covered = (other: string) => patterns.some(pattern => (other === '/' ? pattern === '/' : new Bun.Glob(pattern.slice(1)).match(other.slice(1))));
      const words = ['a', 'b', 'c', 'aa', 'ab', 'ac', 'ba', 'aaa', 'aab', 'aac', 'aaba', 'aabc'];
      const all = ['/', ...words.map(one => `/${one}`), ...words.flatMap(one => words.map(two => `/${one}/${two}`)), '/a/a/a', '/aa/aab/c'];
      expect(all.filter(other => !covered(other))).toEqual([path]);
    }
  });

  test('no repo can ask for the site', () => {
    for (const host of ['chatgpt.com', 'CHATGPT.com', 'ab.chatgpt.com']) expect(() => siteName(host)).toThrow('ChatGPT');
    expect(siteName('api.openai.com')).toBe('api.openai.com');
  });
});

/** Read from sbx, since Docker does not publish it. */
export const BALANCED = readFileSync(join(import.meta.dir, 'fixtures', 'balanced.txt'), 'utf8').split('\n').filter(line => line !== '' && !line.startsWith('#'));

test("Docker's \"Balanced\" policy is as it was recorded", () => {
  expect(BALANCED).toHaveLength(195);
  expect(BALANCED).toEqual(expect.arrayContaining(['registry.npmjs.org:443', '**.gradle.org:443', '**.yarnpkg.com:443', '*.one.digicert.com:80']));
});

describe('with Docker\'s "Balanced" policy on the machine', () => {
  const machine = [allowing(...BALANCED)];
  const lists: [string, Site[]][] = [
    ['no preset', [...CLAUDE_SITES]],
    ['Codex with a key', [...CODEX_PROVIDERS['api-key'].sites]],
    ['Codex with a plan', [...CODEX_PROVIDERS.chatgpt.sites]],
    ...PRESETS.map((preset): [string, Site[]] => [`the preset ${preset}`, [...CLAUDE_SITES, ...registriesOf([preset])]]),
    ['all presets', [...CLAUDE_SITES, ...registriesOf(PRESETS)]],
    ...TOOLS.map((tool): [string, Site[]] => [`the installation of ${tool}`, installSites([{ tool, version: '1', from: '' }])]),
  ];
  test.each(lists)('the rest is closed with %s', (_, sites) => {
    const { expected } = rulesOf(sites, { others: machine });
    const listed = sites.map(({ host }) => host);
    for (const host of listed) expect({ host, open: open(host, sites, machine) }).toEqual({ host, open: true });
    // Every name the policy has, with another in the place of each pattern.
    const names = BALANCED.map(resource => resource.replace(/:\d+$/, '')).flatMap(name => [name.replace(/^\*\*?/, 'other'), name.replace(/^\*\*?\./, '')]);
    for (const name of [...names, ...expected.closed.map(target => target.replace(/:443$/, ''))]) {
      if (listed.includes(name) || /[*?[]/.test(name)) continue;
      for (const port of [443, 80]) expect({ name, port, open: open(name, sites, machine, port) }).toEqual({ name, port, open: false });
    }
  });

  test('no site for installing is one of GitHub, or one that a stored credential is for', () => {
    const stored = ['cursor', 'droid', 'github', 'google', 'groq', 'mistral', 'nebius', 'openai', 'openrouter', 'xai'].map(name => ({ name }));
    const providers = [CLAUDE_PROVIDER, ...Object.values(CODEX_PROVIDERS)];
    for (const [, sites] of lists) {
      const provider = providers.findLast(its => its.sites.some(({ host }) => sites.some(site => site.host === host)));
      assertNoOtherCredential(sites, stored, new Set([...providers.flatMap(its => its.sites).map(({ host }) => host), ...REGISTRY_HOSTS, ...INSTALL_HOSTS]), provider);
    }
    expect(INSTALL_HOSTS.filter(host => /github/.test(host))).toEqual([]);
  });
});
