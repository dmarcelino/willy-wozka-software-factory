import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Archon } from '../src/archon.ts';
import { exec } from '../src/exec.ts';
import { basicHeader, keychainTokens, noToken, tokenCommand, type Tokens, withoutToken } from '../src/github/token.ts';
import { findGitLfs, Git, initRepo } from '../src/git.ts';
import { macKeychain } from '../src/keychain.ts';
import { layoutOf } from '../src/layout.ts';
import { openStore } from '../src/state/store.ts';
import { recordTicket } from '../src/state/tickets.ts';
import { Clone, type CloneOptions, onGitHub } from '../src/worktree/clone.ts';
import { ensureWorktree } from '../src/worktree/worktrees.ts';
import { AUTHOR, commit, newUpstream } from './git-repos.ts';
import { tempDir, writeProgram } from './helpers.ts';
import { describeLfs } from './lfs-server.ts';
import { standInGitHub, TOKEN } from './stand-in-github.ts';

setDefaultTimeout(60_000);

const REPO = 'github.com/acme/webshop';
const messageOf = (call: Promise<unknown>) => call.then(() => '', (error: Error) => error.message);

/** A keychain with these tokens in the place of the one of macOS. It answers as `security` does. */
function keychain(entries: Record<string, string>, code = 44) {
  const dir = tempDir();
  for (const [account, value] of Object.entries(entries)) writeFileSync(join(dir, account.replaceAll('/', ':')), `password: "${value}"\n`);
  const program = writeProgram(join(dir, 'security'), `#!/bin/sh
echo "$*" >> '${dir}/calls'
file='${dir}/'$(echo "$4/$6" | tr / :)
[ -e "$file" ] || { echo 'security: not found' >&2; exit ${code}; }
cat "$file" >&2
`);
  return { program, calls: () => (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n') : []) };
}

describe('one token per repo', () => {
  test('it is the one that is stored for exactly that repo', async () => {
    const { program, calls } = keychain({ [`wozka-github/${REPO}`]: TOKEN });
    expect(await keychainTokens(program)(REPO)).toBe(TOKEN);
    expect(await keychainTokens(program)('GitHub.com/Acme/WebShop')).toBe(TOKEN);
    expect(await keychainTokens(program)('github.com/acme/api')).toBeUndefined();
    expect(calls()[0]).toBe(`find-generic-password -g -s wozka-github -a ${REPO}`);
  });

  test('one in the shell is not used', async () => {
    const before = { ...process.env };
    Object.assign(process.env, { GITHUB_TOKEN: TOKEN, GH_TOKEN: TOKEN });
    try {
      expect(await keychainTokens(keychain({}).program)(REPO)).toBeUndefined();
    } finally {
      for (const name of ['GITHUB_TOKEN', 'GH_TOKEN']) {
        if (before[name] === undefined) delete process.env[name];
        else process.env[name] = before[name];
      }
    }
  });

  test.each(['ghp_madeup', 'gho_madeup', 'github_pat_', 'github_pat_a b', 'x'])('%j is refused, and not shown', async token => {
    const message = await messageOf(keychainTokens(keychain({ [`wozka-github/${REPO}`]: token }).program)(REPO));
    expect(message).toContain('is not a fine-grained one, so it was not used');
    expect(message).toContain(`security add-generic-password -s wozka-github -a ${REPO} -U -w`);
    if (token.length > 1 && token !== 'github_pat_') expect(message).not.toContain(token);
  });

  test('a keychain that refuses is an error, and not the same as no token', async () => {
    expect(await messageOf(keychainTokens(keychain({}, 128).program)(REPO))).toBe(`The GitHub token for ${REPO} could not be read from the keychain (exit code 128)`);
  });

  test('no name of a secret for a sandbox leads to a token', async () => {
    const { program, calls } = keychain({ [`wozka-github/${REPO}`]: TOKEN });
    expect(await messageOf(macKeychain(program)(REPO))).toContain('cannot be the name of a secret');
    for (const name of ['wozka-github', 'webshop', 'github.com']) expect(await messageOf(macKeychain(program)(name))).toContain('The keychain has no secret');
    for (const call of calls()) expect(call).toContain('-s wozka -a');
  });

  test('without one, the error names the rights and the command', () => {
    expect(noToken(REPO).message).toContain('"Contents", "Pull requests" and "Issues"');
    expect(noToken(REPO).message).toEndWith(tokenCommand(REPO));
    expect(tokenCommand(REPO)).toBe(`security add-generic-password -s wozka-github -a ${REPO} -w`);
  });
});

/** Makes the worktree of a ticket, and returns its folder. */
async function worktreeOf(url: string, lfsUrl: string, more: Partial<CloneOptions>): Promise<string> {
  const layout = layoutOf(tempDir());
  const store = openStore(layout);
  const ticket = { tracker: REPO, key: '12' };
  recordTicket(store, ticket);
  return (await ensureWorktree({ layout, store, remote: () => ({ url, lfsUrl, protocol: 'http' }), ...more }, ticket, { repo: REPO, title: 'Cart' })).folder;
}

/** Requests to a server that answers nothing useful, with their headers. */
function listener(answer: (request: Request) => Response = () => new Response('', { status: 404 })) {
  const seen: { path: string; authorization: string | null }[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(request) {
      seen.push({ path: new URL(request.url).pathname, authorization: request.headers.get('authorization') });
      return answer(request);
    },
  });
  stops.push(() => server.stop(true));
  return { seen, origin: `http://127.0.0.1:${server.port}` };
}
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

describe('git with a token', () => {
  const tokens: Tokens = async () => TOKEN;
  const started = async (options?: Parameters<typeof standInGitHub>[0]) => {
    const made = await standInGitHub(options);
    stops.push(made.stop);
    await commitTo(made.dir);
    return made;
  };
  /** A first commit on `main`. */
  async function commitTo(dir: string, files: Record<string, string> = { 'README.md': 'example\n' }) {
    const upstream = await newUpstream(files);
    await new Git(join(upstream.dir, '.git'), { protocol: 'file' }).text(['push', '--quiet', dir, 'main']);
    return upstream;
  }
  const cloneOf = (url: string, lfsUrl: string, more: Partial<CloneOptions> = {}) => {
    const layout = layoutOf(tempDir());
    return <T>(work: (clone: Clone) => Promise<T>) => Clone.use(layout, REPO, { remote: () => ({ url, lfsUrl, protocol: 'http' }), ...more }, work);
  };

  test('a private repo can be read with it, and not without', async () => {
    const { url, lfsUrl } = await started();
    const read = (clone: Clone) => clone.fetch('main').then(() => clone.fetched('main'));
    expect(await cloneOf(url, lfsUrl, { tokens })(read)).toMatch(/^[0-9a-f]{40}$/);
    expect(await messageOf(cloneOf(url, lfsUrl, { tokens: async () => undefined })(read))).toContain('terminal prompts disabled');
  });

  test('one that GitHub does not take any more is named, with the command that replaces it', async () => {
    const { url, lfsUrl } = await started();
    const message = await messageOf(cloneOf(url, lfsUrl, { tokens: async () => 'github_pat_old' })(clone => clone.fetch('main')));
    expect(message).toEndWith(`\nThe GitHub token for ${REPO} is not valid, or has expired. Put another in its place: ${tokenCommand(REPO).replace('-w', '-U -w')}`);
    expect(message).not.toContain('github_pat_old');
  });

  test('a public one can be read without', async () => {
    const { url, lfsUrl } = await started({ isPublic: true });
    expect(await cloneOf(url, lfsUrl, { tokens: async () => undefined })(clone => clone.remoteBranches())).toMatchObject({ main: 'main' });
  });

  test('a worktree of a public repo is made without one', async () => {
    const { url, lfsUrl } = await started({ isPublic: true });
    expect(readFileSync(join(await worktreeOf(url, lfsUrl, { tokens: async () => undefined }), 'README.md'), 'utf8')).toBe('example\n');
  });

  test('a call that does not connect does not read it, and the keychain is only for GitHub', async () => {
    const { url, lfsUrl } = await started();
    let read = 0;
    const counting: Tokens = async () => (read++, TOKEN);
    await cloneOf(url, lfsUrl, { tokens: counting })(async clone => {
      await clone.branches();
      expect(read).toBe(0);
      await clone.fetch('main');
      expect(read).toBe(1);
    });
    // By default nothing is read for a server that is not GitHub.
    expect(await messageOf(cloneOf(url, lfsUrl)(clone => clone.fetch('main')))).toContain('terminal prompts disabled');
    expect(onGitHub(REPO).url).toBe(`https://${REPO}.git`);
  });

  test('a server gets it only at the address of the repo', async () => {
    const { seen, origin } = listener();
    const dir = join(tempDir(), 'x.git');
    await initRepo(dir, { bare: true });
    const git = new Git(dir, { protocol: 'http', signIn: { url: `${origin}/acme/webshop.git`, token: async () => TOKEN } });
    for (const path of ['acme/webshop.git', 'acme/webshop.github', 'acme/api.git']) await git.run(['ls-remote', `${origin}/${path}`], { network: true, accept: [128] });
    const got = Object.fromEntries(seen.map(({ path, authorization }) => [path.split('/info/')[0], authorization]));
    expect(got).toEqual({ '/acme/webshop.git': basicHeader(TOKEN).replace('Authorization: ', ''), '/acme/webshop.github': null, '/acme/api.git': null });
  });

  test('a redirect is not followed', async () => {
    const other = listener();
    const { origin, seen } = listener(request => Response.redirect(`${other.origin}${new URL(request.url).pathname}${new URL(request.url).search}`, 301));
    const dir = join(tempDir(), 'x.git');
    await initRepo(dir, { bare: true });
    const at = (token: string | undefined) => new Git(dir, { protocol: 'http', signIn: { url: `${origin}/acme/webshop.git`, token: async () => token } }).run(['ls-remote', `${origin}/acme/webshop.git`], { network: true, accept: [128] });
    await at(TOKEN);
    expect(seen).toHaveLength(1);
    expect(other.seen).toEqual([]);
    // Without a token, git goes on as before.
    await at(undefined);
    expect(other.seen.length).toBeGreaterThan(0);
  });

  test('an error does not show it, also when the server repeats it', async () => {
    const { origin } = listener(request => new Response(`remote: you sent ${request.headers.get('authorization')} and ${TOKEN}`, { status: 403, headers: { 'content-type': 'text/plain' } }));
    const said = await messageOf(cloneOf(`${origin}/acme/webshop.git`, `${origin}/lfs`, { tokens })(clone => clone.fetch('main')));
    expect(said).toContain('403');
    expect(said).toContain('[token]');
    expect(said).not.toContain(TOKEN);
    expect(said).not.toContain(basicHeader(TOKEN).split(' ').at(-1)!);
    expect(withoutToken(`a ${TOKEN} b`, undefined)).toBe(`a ${TOKEN} b`);
  });

  test('during a push it is in the arguments of no program, in no file, and not in the environment for Archon', async () => {
    const gitHub = await started();
    const random = `github_pat_${crypto.randomUUID().replaceAll('-', '')}`;
    let listed = '';
    gitHub.intercept = async request => {
      if (listed === '' && request.url.includes('receive-pack')) listed = (await exec('/bin/ps', ['-axww', '-o', 'args='], { cwd: '/', env: {}, timeoutMs: 10_000 })).stdout;
      return new Response('', { status: 403 });
    };
    const layout = layoutOf(tempDir());
    const use = { remote: () => ({ url: gitHub.url, lfsUrl: gitHub.lfsUrl, protocol: 'http' as const }), tokens: async () => random };
    const dir = await Clone.use(layout, REPO, use, async clone => {
      const tree = (await clone.git.text(['hash-object', '-t', 'tree', '-w', '/dev/null'])).trim();
      const id = (await clone.git.text(['commit-tree', tree, '-m', 'x'], { author: AUTHOR })).trim();
      await clone.git.run(['push', gitHub.url, `${id}:refs/heads/x`], { network: true, accept: [128] });
      return clone.dir;
    });
    expect(listed).toContain('git');
    expect(listed).toContain(gitHub.url);
    for (const form of [random, basicHeader(random).split(' ').at(-1)!]) {
      expect(listed).not.toContain(form);
      for (const file of readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())) expect(readFileSync(join(file.parentPath, file.name), 'latin1')).not.toContain(form);
    }
    const env = new Archon({ program: '', home: '/h', launch: '/l', tmp: '/t', claude: '/c' }).environment();
    expect(JSON.stringify(env)).not.toContain('extraHeader');
  });
});

describeLfs('Git LFS with a token', () => {
  test('a private repo gives its real files, the server of the content gets no token, and a .lfsconfig changes nothing', async () => {
    const gitHub = await standInGitHub();
    stops.push(gitHub.stop);
    const other = listener();
    const lfs = { program: findGitLfs(process.env.PATH)!, url: gitHub.lfsUrl };
    // The files come to the server with the token, as from a developer.
    const upstream = await newUpstream({ '.gitattributes': '*.bin filter=lfs -text\n', '.lfsconfig': `[lfs]\n\turl = ${other.origin}/a\n\tpushurl = ${other.origin}/b\n` });
    await commit(upstream.dir, { 'docs/logo.bin': 'the real logo' }, { lfs: { ...lfs, url: gitHub.lfsUrl } }).catch(() => {});
    const git = new Git(join(upstream.dir, '.git'), { lfs, protocol: 'http', signIn: { url: gitHub.url, token: async () => TOKEN } });
    await git.lfs(['push', '--all', gitHub.lfsUrl], { network: true });
    await git.text(['push', '--quiet', gitHub.url, 'main'], { network: true });
    expect(gitHub.files.size).toBe(1);

    const folder = await worktreeOf(gitHub.url, gitHub.lfsUrl, { gitLfs: lfs.program, tokens: async () => TOKEN });
    expect(readFileSync(join(folder, 'docs/logo.bin'), 'utf8')).toBe('the real logo');
    expect(gitHub.requests).toContain('GET store');
    expect(gitHub.requests).not.toContain('GET store with a token');
    expect(gitHub.requests).not.toContain('PUT store with a token');
    expect(other.seen).toEqual([]);
  });
});
