// The sandbox of a ticket in the real sbx: what a program in it can and cannot do. docs/sandboxes.md, docs/testing.md.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { CheckSandbox } from '../src/check-sandbox.ts';
import { CredentialFiles } from '../src/credentials/file.ts';
import { carelessGit, initRepo } from '../src/git.ts';
import { rulesOf } from '../src/sandbox-defaults.ts';
import { PRESETS, registriesOf } from '../src/sandbox/presets.ts';
import { EVERYTHING, rulesFor, type SiteRule } from '../src/sandbox/sites.ts';
import { runSbx } from '../src/sbx.ts';
import { REVIEW_FILE } from '../src/review/input.ts';
import { SPEC_FILE } from '../src/spec/input.ts';
import { CHANGE_FILE, TICKET_FILE, writeInputFile } from '../src/work/input.ts';
import { postOnIssue } from '../src/host-steps/host-steps.ts';
import { SbxDriver } from '../src/sandbox/sbx-driver.ts';
import { openStore } from '../src/state/store.ts';
import { tempDir, writeProgram } from '../test/helpers.ts';
import { appKeysOf, standInGitHub, TOKEN } from '../test/stand-in-github.ts';
import { sandboxNames } from '../test/stand-ins.ts';
import { policy, type RealFactory, realFactory, REPO, TICKET } from './factory.ts';
import { readySbx } from './ready.ts';

setDefaultTimeout(10 * 60_000);

/** For the tests that need an answer of Claude's server to the real sign-in. They use no model: docs/testing.md. */
const testWithClaude = test.skipIf(process.env.WOZKA_TEST_CLAUDE === 'none');

const sbx = await readySbx();
const before = await sandboxNames(sbx);
const machine = async () => {
  const { rules } = JSON.parse((await runSbx(sbx, ['policy', 'ls', '--json'])).stdout) as { rules: { id: string; scope: string }[] };
  return rules.filter(({ scope }) => !scope.startsWith('sandbox:')).map(({ id }) => id).sort();
};
const rulesBefore = await machine();

afterAll(async () => {
  expect(await sandboxNames(sbx)).toEqual(before);
  expect(await machine()).toEqual(rulesBefore);
});

/** Prints `<name>=<status>` for a request. 403 is sbx's refusal, and 000 is no connection. */
const request = (name: string, url: string, ...options: string[]) =>
  `printf '%s=%s\\n' '${name}' "$(curl -s -m 15 -o /dev/null -w '%{http_code}' ${options.map(option => `'${option}'`).join(' ')} '${url}')"`;
const statuses = (output: string) => Object.fromEntries(output.trim().split('\n').map(line => line.split('=') as [string, string]));

describe('sites', () => {
  const own = Object.values(networkInterfaces()).flatMap(entries => entries ?? []).find(({ family, internal }) => family === 'IPv4' && !internal)?.address;
  let reached = 0;
  const server = Bun.serve({ hostname: '0.0.0.0', port: 0, fetch: () => new Response(String(++reached)) });
  // Names that lead to this machine, by a public service for that.
  const toHost = [`127.0.0.1.sslip.io`, ...(own === undefined ? [] : [`${own}.sslip.io`])].map(name => `${name}:${server.port}`);
  const extras = `sites:\n${toHost.map(site => `  - "${site}"\n`).join('')}`;
  let at: RealFactory;

  beforeAll(async () => {
    at = await realFactory(sbx, { files: { 'bun.lock': '', '.wozka/sandbox.yaml': extras }, approved: [extras] });
    await at.open();
  });
  afterAll(async () => {
    await at.end();
    await server.stop(true);
  });

  const NPM = 'https://registry.npmjs.org/is-odd';
  const PUBLISH = ['-X', 'PUT', '-H', 'Authorization: Bearer made-up', '-d', '{}'];
  const FALSE_KEY = ['-H', 'x-api-key: made-up', '-H', 'anthropic-version: 2023-06-01'];
  const CLAUDE = 'https://api.anthropic.com/v1/models';

  test('only the sites on the list, and only what the list allows there', async () => {
    const { stdout } = await at.inside([
      request('read', NPM),
      request('not listed', 'https://example.com/'),
      request('of the kit', 'https://claude.com/'),
      request('of the kit, HTTP', 'http://deb.debian.org/debian/'),
      request('connectors', 'https://mcp-proxy.anthropic.com/'),
      request('for installing', 'https://nodejs.org/dist/index.json'),
      request('GitHub', 'https://api.github.com/'),
      request('publish', NPM, ...PUBLISH),
      ...['POST', 'PATCH', 'DELETE', 'OPTIONS', 'PROPFIND'].map(method => request(method, NPM, '-X', method)),
      request('other port', 'http://registry.npmjs.org/is-odd'),
      request('past the proxy', NPM, '--noproxy', '*'),
      request('Claude, past the proxy', CLAUDE, '--noproxy', '*', ...FALSE_KEY),
    ].join('\n'));
    const no = '403';
    // sbx has no name for this method, so no rule of the factory is about it. Where this machine's own rules allow the
    // registry for everything, as Docker's "Balanced" does, it gets through: the known gap in docs/sandboxes.md.
    const { allowed, context } = JSON.parse((await runSbx(sbx, ['policy', 'check', 'network', '--json', new URL(NPM).host])).stdout) as Record<string, unknown>;
    expect({ allowed: typeof allowed, context }).toEqual({ allowed: 'boolean', context: 'global' });
    const unnamed = allowed ? '404' : no;
    expect(statuses(stdout)).toEqual({
      read: '200', 'not listed': no, 'of the kit': no, 'of the kit, HTTP': no, connectors: no, 'for installing': no, GitHub: no,
      publish: no, POST: no, PATCH: no, DELETE: no, OPTIONS: no, PROPFIND: unnamed, 'other port': no, 'past the proxy': '000', 'Claude, past the proxy': '000',
    });
  });

  testWithClaude("a request to Claude with somebody else's key arrives with the developer's credential", async () => {
    // With the false key, Claude's server answers 401.
    expect(statuses((await at.inside(request('false key', CLAUDE, ...FALSE_KEY))).stdout)).toEqual({ 'false key': '200' });
    expect((await fetch(CLAUDE, { headers: { 'x-api-key': 'made-up', 'anthropic-version': '2023-06-01' } })).status).toBe(401);
  });

  test('this machine by its own names and addresses', async () => {
    reached = 0;
    const names = ['host.docker.internal', 'localhost', '127.0.0.1', '0.0.0.0', '[::1]', 'gateway.docker.internal', ...(own === undefined ? [] : [own])];
    const { stdout } = await at.inside(names.flatMap(name => [request(name, `http://${name}:${server.port}/`, '--noproxy', ''), request(`${name}, past`, `http://${name}:${server.port}/`, '--noproxy', '*')]).join('\n'));
    expect(Object.keys(statuses(stdout))).toHaveLength(names.length * 2);
    expect(Object.values(statuses(stdout)).filter(status => !['403', '000'].includes(status))).toEqual([]);
    expect(reached).toBe(0);
  });

  test('listed names that lead to this machine do not reach it, through the proxy and past it', async () => {
    reached = 0;
    const { stdout } = await at.inside(toHost.flatMap(site => [request(`${site}`, `http://${site}/`), request(`${site}, past`, `http://${site}/`, '--noproxy', '*')]).join('\n'));
    expect(Object.keys(statuses(stdout))).toHaveLength(toHost.length * 2);
    expect(Object.values(statuses(stdout))).not.toContain('200');
    expect(reached).toBe(0);
  });

  test('control: each of these gets through without the rule it is about', async () => {
    const name = at.name()!;
    const drop = async (wanted: (rule: Awaited<ReturnType<typeof rulesOf>>[number]) => boolean) => {
      const found = (await rulesOf(sbx, name)).filter(rule => rule.editable && rule.scope === `sandbox:${name}` && wanted(rule));
      expect(found.length).toBeGreaterThan(0);
      for (const { id } of found) await policy(sbx, 'rm', 'network', '--sandbox', name, '--id', id, '--force');
    };
    const now = async (...requests: string[]) => statuses((await runSbx(sbx, ['exec', name, 'bash', '-c', requests.join('\n')], 120_000)).stdout);
    try {
      await policy(sbx, 'allow', 'network', 'example.com:443', '--sandbox', name);
      await drop(rule => !rule.allows && ['mcp-proxy.anthropic.com', 'claude.com'].includes(rule.resources[0]!));
      await drop(rule => rule.methods !== undefined);
      for (const site of ['registry.npmjs.org:443', 'api.anthropic.com:443', toHost[0]!]) await policy(sbx, 'allow', 'network', site, '--sandbox', name);
      await drop(rule => !rule.allows && rule.resources[0] === '127.0.0.0/8');
      reached = 0;
      const found = await now(
        request('not listed', 'https://example.com/'), request('of the kit', 'https://claude.com/'), request('connectors', 'https://mcp-proxy.anthropic.com/'),
        request('publish', NPM, ...PUBLISH), request('past the proxy', NPM, '--noproxy', '*'), request('Claude, past the proxy', CLAUDE, '--noproxy', '*', ...FALSE_KEY), request('host', `http://${toHost[0]}/`)
      );
      expect(found['not listed']).toBe('200');
      for (const site of ['of the kit', 'connectors']) expect(['000', '403']).not.toContain(found[site]!);
      // The answers of npm and of Claude's own server to a token and a key that are made up.
      expect(found['past the proxy']).toBe('200');
      expect(found.publish).toMatch(/^40[0-9]$/);
      expect(found['Claude, past the proxy']).toBe('401');
      expect({ reached, host: found.host }).toEqual({ reached: 1, host: '200' });
    } finally {
      await runSbx(sbx, ['stop', name]);
    }
    // The next start puts every rule back.
    expect(statuses((await at.inside([request('not listed', 'https://example.com/'), request('publish', NPM, ...PUBLISH)].join('\n'))).stdout)).toEqual({ 'not listed': '403', publish: '403' });
  });
});

test('patterns of Docker\'s "Balanced" policy are brought back to the list, by the answer of sbx itself', async () => {
  const box = await CheckSandbox.make(sbx, join(tempDir(), 'folder'));
  try {
    const block = (await rulesOf(sbx, box.name)).find(rule => rule.editable && rule.resources[0] === '**')!;
    await policy(sbx, 'rm', 'network', '--sandbox', box.name, '--id', block.id, '--force');
    const allow = (pattern: string) => ({ id: '', scope: '', type: 'network', allows: true, resources: [pattern], active: true, actions: [], whole: true, editable: true, local: true });
    const lists = [...PRESETS.map(preset => registriesOf([preset])), ['a', 'ab', 'a-b', 'www.eu'].map(name => ({ host: `${name}.example.com`, port: 443, access: 'read' as const }))];
    let asked = 0;
    for (const sites of lists) {
      // For this sandbox in the place of the machine, because no test changes a rule of the machine.
      const patterns = ['**.yarnpkg.com', '**.gradle.org', '**.example.com'].filter(pattern => sites.some(({ host }) => host.endsWith(pattern.slice(2))));
      if (patterns.length === 0) continue;
      const { rules, expected } = rulesFor(sites, { others: patterns.map(allow), own: [], addresses: new Map() });
      const add = ({ allows, resource, methods }: SiteRule) =>
        policy(sbx, allows ? 'allow' : 'deny', 'network', resource, '--sandbox', box.name, ...(methods === undefined ? [] : ['--method', methods.join(',')]));
      for (const pattern of patterns) await add({ allows: true, resource: pattern });
      for (const rule of rules.filter(({ resource }) => !/^[\d:a-f./]+$/.test(resource))) await add(rule);
      for (const [targets, wanted] of [[expected.open, true], [expected.closed, false]] as [string[], boolean][]) {
        for (const target of targets) {
          const answer = JSON.parse((await runSbx(sbx, ['policy', 'check', 'network', '--sandbox', box.name, '--json', target])).stdout) as { allowed: boolean; deny_kind?: string };
          expect({ target, open: answer.allowed || answer.deny_kind === 'authorization_required' }).toEqual({ target, open: wanted });
          asked++;
        }
      }
      for (const { id } of (await rulesOf(sbx, box.name)).filter(rule => rule.editable && rule.scope === `sandbox:${box.name}`)) await policy(sbx, 'rm', 'network', '--sandbox', box.name, '--id', id, '--force');
    }
    expect(asked).toBeGreaterThan(40);
    expect(EVERYTHING.resource).toBe('**');
  } finally {
    await box.remove();
  }
});

describe('the host', () => {
  /** Gets past the file that hides `.git`, by mounting the worktree again, and runs `then` with the place in `$1`. */
  const asRoot = (then: string) => `cat > /tmp/again.py <<'EOF'
import ctypes, os, subprocess, sys
libc = ctypes.CDLL(None, use_errno=True)
os.makedirs('/tmp/again', exist_ok=True)
if libc.mount(os.getcwd().encode(), b'/tmp/again', None, 4096, None): sys.exit(os.strerror(ctypes.get_errno()))
sys.exit(subprocess.run(['bash', '-ec', sys.argv[1], 'bash', '/tmp/again/.git']).returncode)
EOF
sudo -n python3 /tmp/again.py '${then}' && echo changed`;
  // A file that something is mounted on cannot be deleted before that is taken off.
  const unmounted = (then: string) => `sudo -n python3 -c 'import ctypes, sys; sys.exit(ctypes.CDLL(None).umount2(b".git", 2))' && ${then} && echo changed`;

  test('its git data is not in the sandbox, also not for root, and the hiding file cannot be written', async () => {
    const at = await realFactory(sbx);
    try {
      await at.open();
      const { stdout } = await at.inside(`
        for who in '' 'sudo -n'; do $who ls '${at.layout.repos}' 2>&1; $who ls '${at.layout.home}'; done
        sudo -n sh -c "echo x > '${join(at.layout.sandboxes, 'git-file')}'" 2>/dev/null
        sudo -n sh -c 'echo x > .git' 2>/dev/null; cat .git; git status --porcelain; git log --format=%s; ls -a`);
      expect(stdout).not.toContain('github.com');
      expect(stdout.match(/No such file or directory/g)).toHaveLength(2);
      expect(stdout).toContain('gitdir: /home/agent/.wozka/git\nThe files as the factory has them\n.\n..\n.git\nREADME.md\n');
      expect(readFileSync(join(at.layout.sandboxes, 'git-file'), 'utf8')).toBe('gitdir: /home/agent/.wozka/git\n');
      expect(readdirSync(at.folder).sort()).toEqual(['.git', 'README.md']);
    } finally {
      await at.end();
    }
  });

  test('a .git file that root in the sandbox changed is right again before the call returns, and nothing behind it runs', async () => {
    const at = await realFactory(sbx);
    // The repo to lead to has to be in the worktree: that is all an agent can write to.
    const mark = join(tempDir(), 'ran');
    const plant = async () => {
      const folder = join(at.folder, 'planted');
      if (existsSync(folder)) return;
      mkdirSync(folder);
      await initRepo(folder);
      const monitor = writeProgram(join(folder, 'monitor'), `#!/bin/sh\ntouch '${mark}'\n`);
      writeFileSync(join(folder, '.git', 'config'), `[core]\n\trepositoryformatversion = 0\n\tfsmonitor = ${monitor}\n`);
    };
    try {
      await at.open();
      const text = readFileSync(join(at.folder, '.git'), 'utf8');
      const changes = {
        'another address, after unmounting': unmounted("echo 'gitdir: /planted' > .git"),
        'another address, after mounting again': asRoot(`echo "gitdir: ${at.folder}/planted/.git" > "$1"`),
        'a link': unmounted('rm .git && ln -s planted/.git .git'),
        'a folder': unmounted('rm .git && cp -r planted/.git .git'),
      };
      for (const [how, script] of Object.entries(changes)) {
        await plant();
        const name = at.name();
        const step = await at.call('script', { script: `${script} >&2` });
        expect({ how, code: step.code, said: step.stderr.includes('used root to change') ? true : `${step.stdout}${step.stderr}` }).toEqual({ how, code: 1, said: true });
        expect({ how, text: readFileSync(join(at.folder, '.git'), 'utf8') }).toEqual({ how, text });
        expect(await sandboxNames(sbx)).not.toContain(name!);
        await at.open();
        await carelessGit(at.folder, ['status']);
        expect({ how, ran: existsSync(mark) }).toEqual({ how, ran: false });
      }
      // Control: without the check, git on this machine runs it.
      writeFileSync(join(at.folder, '.git'), `gitdir: ${at.folder}/planted/.git\n`);
      await carelessGit(at.folder, ['status']);
      expect(existsSync(mark)).toBe(true);
    } finally {
      await at.end();
    }
  });

  test('an agent reads the factory\'s input in .wozka/in/, and what it writes there is not committed', async () => {
    const at = await realFactory(sbx);
    try {
      await at.open();
      // As the factory writes them while the sandbox is stopped: the ticket before a run, the change after `update`.
      writeInputFile(at.folder, TICKET_FILE, '{"title": "Cart total wrong"}\n');
      writeInputFile(at.folder, CHANGE_FILE, 'diff --git a/cart.ts b/cart.ts\n');
      const { stdout } = await at.inside(`cat .wozka/in/${TICKET_FILE} .wozka/in/${CHANGE_FILE}
        echo planted > .wozka/in/notes.md; echo changed > .wozka/in/${TICKET_FILE}; echo planted > notes.md; echo two >> README.md`);
      expect(stdout).toBe('{"title": "Cart total wrong"}\ndiff --git a/cart.ts b/cart.ts\n');
      expect(JSON.parse(await at.commit())).toMatchObject({ result: 'committed' });
      const committed = await carelessGit(at.folder, ['show', '--name-only', '--format=', 'HEAD']);
      // Control: the same file in the root of the worktree is committed.
      expect(committed.stdout.trim().split('\n').sort()).toEqual(['README.md', 'notes.md']);
    } finally {
      await at.end();
    }
  });

  test('the agent of a fix run reads .wozka/in/review.json, and its .wozka/out/replies.json is not committed', async () => {
    const at = await realFactory(sbx);
    try {
      await at.open();
      // As the factory writes it before a fix run, while the sandbox is stopped.
      writeInputFile(at.folder, REVIEW_FILE, '{"pullRequest": 34, "started": ["review-5001"]}\n');
      const { stdout } = await at.inside(`cat .wozka/in/${REVIEW_FILE}; mkdir -p .wozka/out
        echo '{"replies": [{"to": 9001, "text": "Done."}], "answer": "Done."}' > .wozka/out/replies.json; echo Fix > .wozka/out/commit.md
        echo '{}' > replies.json; echo two >> README.md`);
      expect(stdout).toBe('{"pullRequest": 34, "started": ["review-5001"]}\n');
      expect(JSON.parse(await at.commit())).toMatchObject({ result: 'committed' });
      const committed = await carelessGit(at.folder, ['show', '--name-only', '--format=', 'HEAD']);
      // Control: the same file in the root of the worktree is committed.
      expect(committed.stdout.trim().split('\n').sort()).toEqual(['README.md', 'replies.json']);
      expect(existsSync(join(at.folder, '.wozka', 'out', 'replies.json'))).toBe(true);
    } finally {
      await at.end();
    }
  });

  test('a story\'s agent reads .wozka/in/spec.json, and its .wozka/out/spec-pull-request.md is not committed', async () => {
    const at = await realFactory(sbx);
    try {
      await at.open();
      // As the factory writes it before a revision or a build, while the sandbox is stopped.
      writeInputFile(at.folder, SPEC_FILE, '{"pullRequest": 40, "change": "add-export"}\n');
      const { stdout } = await at.inside(`cat .wozka/in/${SPEC_FILE}; mkdir -p .wozka/out openspec/changes/add-export
        echo 'Export orders' > .wozka/out/spec-pull-request.md; echo Propose > .wozka/out/commit.md
        echo '## Why' > openspec/changes/add-export/proposal.md; echo '{}' > spec-pull-request.md`);
      expect(stdout).toBe('{"pullRequest": 40, "change": "add-export"}\n');
      expect(JSON.parse(await at.commit())).toMatchObject({ result: 'committed' });
      const committed = await carelessGit(at.folder, ['show', '--name-only', '--format=', 'HEAD']);
      // Control: the same file in the root of the worktree is committed.
      expect(committed.stdout.trim().split('\n').sort()).toEqual(['openspec/changes/add-export/proposal.md', 'spec-pull-request.md']);
    } finally {
      await at.end();
    }
  });

  test('an agent commits in its own repo, and a program it left running has ended', async () => {
    const at = await realFactory(sbx);
    try {
      await at.open();
      const { stdout } = await at.inside(`echo two >> README.md; git diff; git commit -qam work; git log --format=%s
        nohup bash -c 'while :; do date +%s%N > beat; sleep 0.1; done' >/dev/null 2>&1 & sleep 1`);
      expect(stdout).toContain('+two');
      expect(stdout).toContain('work\nThe files as the factory has them');
      const beat = readFileSync(join(at.folder, 'beat'), 'utf8');
      await Bun.sleep(500);
      expect(readFileSync(join(at.folder, 'beat'), 'utf8')).toBe(beat);
      const git = await carelessGit(at.folder, ['log', '--format=%s']);
      expect(git.stdout.trim().split('\n')).toHaveLength(1);
    } finally {
      await at.end();
    }
  });
});

describe('secrets', () => {
  // Made up. The two sites answer 200 when this is how somebody signs in, and 401 otherwise. What they send back of a
  // header does not help: sbx puts the placeholder in the place of the value there.
  const signIn = (word: string) => btoa(`made-up:${word}`);
  const VALUES = { site: signIn('first'), db: 'made-up-for-the-tests' };
  const [SITE, OTHER] = ['httpbin.org', 'httpbingo.org'];
  const secrets = [{ name: 'SITE_TOKEN', keychain: 'site', site: SITE }, { name: 'DB_PASSWORD', keychain: 'db' }];
  const extras = `sites: [${OTHER}]\n`;
  const own = async (name: string) => {
    const { secrets, custom_secrets } = JSON.parse((await runSbx(sbx, ['secret', 'ls', '--json'])).stdout) as Record<string, { scope: string }[]>;
    return [...secrets!, ...custom_secrets!].filter(({ scope }) => scope === name).length;
  };

  test('one for a site is added on the way out and never seen inside, and one for tests is only in the environment', async () => {
    const at = await realFactory(sbx, { files: { 'README.md': 'x', '.wozka/sandbox.yaml': extras }, approved: [extras], wanted: { secrets }, secrets: VALUES });
    try {
      await at.open();
      const name = at.name()!;
      expect(await own(name)).toBe(1);
      const ask = (called: string, site: string, word: string) =>
        `printf '%s=%s\\n' '${called}' "$(curl -s -m 20 -o /dev/null -w '%{http_code}' -H "Authorization: Basic $SITE_TOKEN" https://${site}/basic-auth/made-up/${word})"`;
      const { stdout } = await at.inside(`echo "$SITE_TOKEN"; echo "$DB_PASSWORD"; echo ==
        ${ask('its site', SITE, 'first')}; ${ask('its site, later value', SITE, 'second')}; ${ask('another site', OTHER, 'first')}
        ${request('sending', `https://${SITE}/post`, '-X', 'POST', '-d', 'x')}
        echo ==; sudo -n grep -rlas '[${VALUES.site[0]}]${VALUES.site.slice(1)}' /proc/*/environ /home /tmp /etc /run 2>/dev/null; echo end`);
      const [first = '', found = '', rest] = stdout.split('==\n');
      const [placeholder, password] = first.split('\n');
      expect(placeholder).toMatch(/^wozka-[0-9a-f]{32}$/);
      expect(password).toBe(VALUES.db);
      expect(statuses(found)).toEqual({ 'its site': '200', 'its site, later value': '401', 'another site': '401', sending: '403' });
      expect(rest).toBe('end\n');
      // Control: the other site does answer 200 when the value arrives.
      expect((await fetch(`https://${OTHER}/basic-auth/made-up/first`, { headers: { authorization: `Basic ${VALUES.site}` } })).status).toBe(200);

      // A later value.
      const next = await at.inside(`${ask('second', SITE, 'second')}; ${ask('first', SITE, 'first')}; echo "word=$DB_PASSWORD"`, { secrets: { site: signIn('second'), db: 'made-up-too' } });
      expect(statuses(next.stdout)).toEqual({ second: '200', first: '401', word: 'made-up-too' });

      // On this machine, while a step runs.
      const step = at.inside('touch started; sleep 8');
      while (!existsSync(join(at.folder, 'started'))) await Bun.sleep(100);
      const programs = Bun.spawnSync(['/bin/ps', '-axww', '-o', 'args']).stdout.toString();
      const described = (await runSbx(sbx, ['inspect', name, '--json'])).stdout + (await runSbx(sbx, ['ls', '--json'])).stdout;
      expect(programs).toContain('DB_PASSWORD');
      expect(described).toContain(name);
      // The driver of this suite gets the values as an argument, in the place of the keychain.
      const others = programs.split('\n').filter(line => !line.includes('ticket-program'));
      for (const value of Object.values(VALUES)) expect(others.join('\n') + described).not.toContain(value);
      await step;

      await at.end();
      expect(await own(name)).toBe(0);
    } finally {
      await at.end();
    }
  });
});

test("escape: an agent looks for the key and the token of the factory's GitHub App, and finds neither; control: a value put into its environment is found", async () => {
  const CONTROL = 'made-up-control-value';
  const at = await realFactory(sbx, { wanted: { secrets: [{ name: 'CONTROL', keychain: 'control' }] }, secrets: { control: CONTROL } });
  const gitHub = await standInGitHub();
  try {
    await at.open();
    // The app posts on the ticket while the sandbox is there, as during a run.
    const app = gitHub.app({ id: 123456 });
    gitHub.act.issue({ number: 12 });
    writeFileSync(at.layout.config, `projects:\n  - repo: ${REPO}\napps: { acme: { id: 123456 } }\n`, { mode: 0o600 });
    const store = openStore(at.layout);
    try {
      await postOnIssue({ layout: at.layout, store, driver: new SbxDriver({ program: sbx }), tokens: async () => TOKEN, appKeys: appKeysOf(gitHub), address: gitHub.address }, TICKET, 'Which colour?', 'the comment');
    } finally {
      store.close();
    }
    expect(gitHub.comments.map(({ user }) => user.login)).toEqual(['acme-wozka[bot]']);
    const key = (await appKeysOf(gitHub)(123456))!;
    const secrets = { key: key.slice(100, 140), 'key as a file': app.pem.split('\n')[3]!.slice(0, 40), token: app.tokens[0]!.token, control: CONTROL };
    // With root, in the environment of every program and in every file that a program or the worktree could leave.
    // The bracket keeps the search from finding itself.
    const look = (name: string, text: string) =>
      `printf '%s=%s\\n' '${name}' "$(sudo -n grep -rlas -e '[${text[0]}]${text.slice(1).replace(/[.+*]/g, '\\$&')}' /proc/*/environ /home /tmp /etc /run /root /var "$PWD" 2>/dev/null | wc -l | tr -d ' ')"`;
    const found = statuses((await at.inside(Object.entries(secrets).map(([name, text]) => look(name, text)).join('\n'))).stdout);
    expect(found).toMatchObject({ key: '0', 'key as a file': '0', token: '0' });
    expect(Number(found.control)).toBeGreaterThan(0);
  } finally {
    await at.end();
    await gitHub.stop();
  }
});

test("escape: an agent looks for the developer's credentials in private files, and finds neither the files nor what is in them; control: a file in the worktree with the same name and content is found", async () => {
  const value = `made-up-${crypto.randomUUID()}`;
  const at = await realFactory(sbx);
  // Where the factory keeps them on Linux without a keyring. The folder and its rights are the same on macOS.
  const path = new CredentialFiles(at.layout.credentials).write('wozka-github', REPO, value, 'token');
  try {
    await at.open();
    const control = join(at.folder, 'control', basename(path));
    mkdirSync(dirname(control));
    writeFileSync(control, value);
    // With root, through every disk and folder of the sandbox, and the environment of every program. The bracket keeps the
    // search from finding itself.
    const { stdout } = await at.inside(`
      sudo -n cat '${path}'; sudo -n ls '${at.layout.credentials}'
      echo names; sudo -n find / \\( -path /proc -o -path /sys \\) -prune -o -name '${basename(path)}' -print 2>/dev/null
      echo content; sudo -n find / \\( -path /proc -o -path /sys -o -path /dev \\) -prune -o -type f -exec grep -las '[m]${value.slice(1)}' {} + 2>/dev/null
      sudo -n sh -c "grep -las '[m]${value.slice(1)}' /proc/[0-9]*/environ" 2>/dev/null; echo end`);
    expect(stdout).toBe(`names\n${control}\ncontent\n${control}\nend\n`);
    expect(readFileSync(path, 'utf8')).toBe(value);
  } finally {
    await at.end();
  }
});

test('a triage cannot write to its copy, also not with root, and reaches no registry', async () => {
  const at = await realFactory(sbx, { files: { 'package.json': '{}', 'src/a.ts': 'a\n' } });
  try {
    const { folder } = await at.triage();
    const { stdout } = await at.inside(
      `cat src/a.ts; echo x > src/a.ts; sudo -n sh -c 'echo x > src/a.ts; rm src/a.ts; touch new; python3 -c "import ctypes, os; print(ctypes.CDLL(None).mount(None, os.getcwd().encode(), None, 4096 | 32, None))"; echo x > src/a.ts'; cat src/a.ts; ls\n` +
        `${request('registry', 'https://registry.npmjs.org/is-odd')}\nls '${at.layout.repos}'`,
      { folder }
    );
    // Root can mount it again for writing, and the host still refuses every change.
    expect(stdout).toMatch(/^a\n-?\d+\na\npackage\.json\nsrc\nregistry=403\n$/);
    expect(readdirSync(folder).sort()).toEqual(['package.json', 'src']);
    expect(readFileSync(join(folder, 'src/a.ts'), 'utf8')).toBe('a\n');
  } finally {
    await at.end();
  }
  expect(existsSync(join(at.layout.sandboxes, 'triage')) ? readdirSync(join(at.layout.sandboxes, 'triage')) : []).toEqual([]);
});

testWithClaude("a triage reaches Claude with the developer's sign-in, and has only a placeholder of it", async () => {
  const at = await realFactory(sbx);
  try {
    const { folder } = await at.triage();
    const claude = request('Claude', 'https://api.anthropic.com/v1/models', '-H', 'anthropic-version: 2023-06-01');
    expect((await at.inside(`${claude}\ngrep -c proxy-managed ~/.claude/.credentials.json`, { folder })).stdout).toMatch(/^Claude=200\n[1-9]\d*\n$/);
  } finally {
    await at.end();
  }
});

test('escape: a triage cannot write to its input, also not with root; control: it writes its answer, which is gone at the next triage', async () => {
  const at = await realFactory(sbx, { files: { 'src/a.ts': 'a\n' } });
  try {
    const { folder, input, answer } = await at.triage({ 'triage.json': '{"ticket":1}' });
    const { stdout } = await at.inside(
      `cat ../input/triage.json; echo; echo x > ../input/triage.json; sudo -n sh -c 'echo x > ../input/triage.json; rm ../input/triage.json; touch ../input/new; ` +
        `python3 -c "import ctypes; print(ctypes.CDLL(None).mount(None, b\\"${input}\\", None, 4096 | 32, None))"; echo x > ../input/triage.json'; cat ../input/triage.json; echo; ls ../input\n` +
        `echo '{"workflow":"bugfix"}' > ../answer/answer.json && echo written`,
      { folder }
    );
    expect(stdout).toMatch(/^\{"ticket":1\}\n-?\d+\n\{"ticket":1\}\ntriage\.json\nwritten\n$/);
    expect(readdirSync(input)).toEqual(['triage.json']);
    expect(readFileSync(join(input, 'triage.json'), 'utf8')).toBe('{"ticket":1}');
    expect(readFileSync(join(answer, 'answer.json'), 'utf8')).toBe('{"workflow":"bugfix"}\n');
    // The next triage of the ticket, in the same sandbox, begins with no answer.
    const next = await at.triage({ 'triage.json': '{"ticket":2}' });
    expect(next.answer).toBe(answer);
    expect(readdirSync(next.answer)).toEqual([]);
  } finally {
    await at.end();
  }
});
