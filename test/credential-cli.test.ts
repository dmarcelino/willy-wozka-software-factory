// The command `wozka credential`, for each place in which it keeps something, with its question in a real terminal. Escape
// tests are marked: each has its control.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { join } from 'node:path';
import { runCli } from '../src/cli.ts';
import { credentialCommandFor } from '../src/cli/credential.ts';
import { GITHUB_TOKEN, storedTokens } from '../src/github/token.ts';
import { storedJiraTokens } from '../src/jira/token.ts';
import { storedSecrets } from '../src/credentials/secrets.ts';
import { emptyStore, PLACES, type PlaceName } from './credential-stores.ts';
import { tempDir, writeProgram } from './helpers.ts';
import { inTerminal } from './terminal.ts';

setDefaultTimeout(60_000);

const REPO = 'github.com/acme/webshop';
const SITE = 'acme.atlassian.net';
const TOKEN = 'github_pat_11MADEUP0abcdefghij';
const QUESTION = 'It is not shown: ';
const CLI = JSON.stringify(join(import.meta.dir, '..', 'src', 'cli.ts'));
const COMMAND = JSON.stringify(join(import.meta.dir, '..', 'src', 'cli', 'credential.ts'));

function made(name: PlaceName) {
  const at = emptyStore(name);
  const env = { ...at.env, WOZKA_HOME: at.home };
  /** The program that a terminal starts. */
  const program = writeProgram(join(tempDir(), 'credential.ts'), `import { runCli } from ${CLI};
import { credentialCommandFor } from ${COMMAND};
const context = { manifest: undefined, env: process.env, out: line => console.log(line), err: line => console.error(line) };
process.exitCode = await runCli(['credential', ...process.argv.slice(2)], context, [credentialCommandFor(${JSON.stringify(at.place)})]);
`);
  const command = [process.execPath, '--no-env-file', program];
  return {
    ...at,
    /** In a terminal, as the developer. */
    asked: (...args: string[]) => inTerminal([...command, ...args], tempDir(), env),
    /** Without a terminal. */
    async run(...args: string[]) {
      const [out, err]: [string[], string[]] = [[], []];
      const code = await runCli(['credential', ...args], { manifest: undefined, env, out: line => out.push(line), err: line => err.push(line) }, [credentialCommandFor(at.place)]);
      return { code, out: out.join('\n'), err: err.join('\n') };
    },
    /** From another program, with this on its input. */
    async piped(input: string, ...args: string[]) {
      const child = Bun.spawn([...command, ...args], { env, stdin: new Blob([input]), stdout: 'pipe', stderr: 'pipe' });
      const said = (await new Response(child.stdout).text()) + (await new Response(child.stderr).text());
      return { code: await child.exited, said };
    },
  };
}

describe.each(PLACES)('stored in the %s', name => {
  test('a GitHub token, a Jira token and a secret: the next step uses each, and what is typed is not shown', async () => {
    const at = made(name);
    // As long as those of Atlassian, and one with what a shell would read.
    const [jira, secret] = [`ATATT${'x-_='.repeat(47)}`, `it's "$HOME" ü`];
    for (const [kind, account, value] of [['github-token', 'GitHub.com/Acme/WebShop', TOKEN], ['jira-token', SITE, jira], ['secret', 'npm-token', secret]] as const) {
      const open = at.asked('set', kind, account);
      await open.until(QUESTION);
      open.type(value);
      const { code, text } = await open.ended;
      expect([code, text]).toEqual([0, expect.stringMatching(name === 'file' ? /in the file .* It is not encrypted/s : new RegExp(`is in the ${name}\\.`))]);
      expect(text).not.toContain(value);
      expect(text).not.toContain(value.slice(0, 8));
    }
    expect(await storedTokens(at.store)(REPO)).toBe(TOKEN);
    expect(await storedJiraTokens(at.store)(SITE)).toBe(jira);
    expect(await storedSecrets(at.store)('npm-token')).toBe(secret);
    expect(at.items()).toEqual(['wozka npm-token', `wozka-github ${REPO}`, `wozka-jira ${SITE}`]);
  });

  test('one in the place of another, and removed', async () => {
    const at = made(name);
    at.set(GITHUB_TOKEN.service, REPO, 'github_pat_old');
    // Stored by the developer before this command was there: it is used as before.
    expect(await storedTokens(at.store)(REPO)).toBe('github_pat_old');
    const open = at.asked('set', 'github-token', REPO);
    await open.until(QUESTION);
    open.type(TOKEN);
    expect((await open.ended).code).toBe(0);
    expect(await storedTokens(at.store)(REPO)).toBe(TOKEN);
    expect(await at.run('remove', 'github-token', REPO)).toEqual({
      code: 0,
      out: name === 'file' ? `The file with the GitHub token for ${REPO} is deleted. No keyring could be reached from here, so it may still be in one.` : `The GitHub token for ${REPO} is not stored any more.`,
      err: '',
    });
    expect(at.items()).toEqual([]);
  });

  test('a secret is stored as typed, with the space at its ends, and that is said; around a token it is left out', async () => {
    const at = made(name);
    const set = async (kind: string, account: string, value: string) => {
      const open = at.asked('set', kind, account);
      await open.until(QUESTION);
      open.type(value);
      return await open.ended;
    };
    for (const secret of [' pass phrase', 'pass phrase\t', '  pass phrase  ']) {
      const { code, text } = await set('secret', 'npm-token', secret);
      expect([code, text]).toEqual([0, expect.stringContaining('It begins or ends with a space or a tab, and that was kept.')]);
      expect(await storedSecrets(at.store)('npm-token')).toBe(secret);
    }
    const { code, text } = await set('github-token', REPO, ` ${TOKEN} `);
    expect([code, text]).toEqual([0, expect.not.stringContaining('that was kept')]);
    expect(await storedTokens(at.store)(REPO)).toBe(TOKEN);
  });

  test('one that a step would refuse is not stored, with the reason and without the value', async () => {
    const at = made(name);
    const open = at.asked('set', 'github-token', REPO);
    await open.until(QUESTION);
    open.type('ghp_madeupclassic');
    const { code, text } = await open.ended;
    expect([code, text]).toEqual([1, expect.stringContaining('is not a fine-grained one')]);
    expect(text).toContain('Nothing was stored.');
    expect(text).not.toContain('madeupclassic');
    expect(at.items()).toEqual([]);
  });

  test('escape: the value on the command line; control: an unexpected argument of another command is named', async () => {
    const at = made(name);
    for (const args of [['set', 'github-token', REPO, TOKEN], ['set', 'github-token', TOKEN], ['set', 'github-token', REPO, `--value=${TOKEN}`], ['set', 'jira-token', TOKEN], ['set', 'secret', 'npm-token', '--', TOKEN]]) {
      const { code, out, err } = await at.run(...args);
      expect([code, out]).toEqual([2, '']);
      expect(err).toContain('it is in the history of your shell now: make a new one where it came from');
      expect(err).not.toContain('MADEUP');
    }
    // Where the kind or the action belongs, it is not shown either.
    for (const args of [['set', TOKEN], [TOKEN]]) expect((await at.run(...args)).err).not.toContain('MADEUP');
    expect(at.items()).toEqual([]);
    const err: string[] = [];
    await runCli(['version', 'made-up'], { manifest: undefined, env: {}, out: () => {}, err: line => err.push(line) });
    expect(err.join('\n')).toContain('made-up');
  });

  test('from another program nothing is stored, whatever it types', async () => {
    const at = made(name);
    const { code, said } = await at.piped(`${TOKEN}\n`, 'set', 'github-token', REPO);
    expect([code, said]).toEqual([1, expect.stringContaining('needs a terminal')]);
    expect(said).not.toContain(TOKEN);
    expect(at.items()).toEqual([]);
  });
});

describe('the question', () => {
  test.each([['Ctrl-C', '\u0003'], ['Ctrl-D', '\u0004']])('%s: nothing is stored, and the terminal shows typed text again', async (_, key) => {
    const at = made('file');
    // The shell goes on after it, in the same terminal, and says how that is set.
    const command = `"$@"; echo "code $?"; stty -a | tr ' ' '\\n' | grep -x -e '-\\{0,1\\}echo;\\{0,1\\}' -e '-\\{0,1\\}icanon;\\{0,1\\}'; echo end`;
    const program = writeProgram(join(tempDir(), 'credential.ts'), `import { runCli } from ${CLI};
import { credentialCommandFor } from ${COMMAND};
process.exitCode = await runCli(['credential', 'set', 'github-token', '${REPO}'], { manifest: undefined, env: process.env, out: line => console.log(line), err: line => console.error(line) }, [credentialCommandFor(${JSON.stringify(at.place)})]);
`);
    const open = inTerminal(['/bin/sh', '-c', command, 'sh', process.execPath, '--no-env-file', program], tempDir(), { PATH: '/usr/bin:/bin', WOZKA_HOME: at.home });
    await open.until(QUESTION);
    open.child.terminal!.write(`github_pat_half${key}`);
    const { text } = await open.ended;
    expect(text).toContain('No value was typed. Nothing was stored');
    expect(text).not.toContain('half');
    expect(text.slice(text.indexOf('code ')).split(/\s+/).map(word => word.replace(';', ''))).toEqual(['code', '1', 'icanon', 'echo', 'end', '']);
    expect(at.items()).toEqual([]);
  });

  test('mistakes can be corrected, and more than one line is refused', async () => {
    const at = made('file');
    const type = async (keys: string) => {
      const open = at.asked('set', 'secret', 'npm-token');
      await open.until(QUESTION);
      open.child.terminal!.write(keys);
      return await open.ended;
    };
    expect((await type('wrong\u0015made-upp\u007f\r')).code).toBe(0);
    expect(at.value('wozka', 'npm-token')).toBe('made-up');
    for (const [keys, says] of [['first\rsecond\r', 'more than one line'], ['\r', 'No value was typed'], ['  \r', 'No value was typed'], ['a\u001b[Db\r', 'a key that is no character']] as const) {
      const { code, text } = await type(keys);
      expect([code, text]).toEqual([1, expect.stringContaining(says)]);
      expect(text).not.toContain('second');
    }
    expect(at.value('wozka', 'npm-token')).toBe('made-up');
  });

  test('escape: typed before the question; control: after it, it is taken', async () => {
    const at = made('file');
    const open = at.asked('set', 'secret', 'npm-token');
    open.type('typed-ahead');
    await open.until(QUESTION);
    await Bun.sleep(500);
    expect(open.child.exitCode).toBeNull();
    expect(at.items()).toEqual([]);
    open.type('made-up');
    expect((await open.ended).code).toBe(0);
    expect(at.value('wozka', 'npm-token')).toBe('made-up');
  });
});

test('with a locked keyring nothing is stored, and removing says that it may still be there', async () => {
  const at = made('keyring');
  at.refuse();
  const open = at.asked('set', 'github-token', REPO);
  await open.until(QUESTION);
  open.type(TOKEN);
  expect(await open.ended).toMatchObject({ code: 1, text: expect.stringContaining('the keyring is locked. Unlock it') });
  expect(at.items()).toEqual([]);
  expect((await at.run('remove', 'github-token', REPO)).err).toContain('may still be in the keyring');
});

test('escape: removing a token of the keyring where no keyring can be reached; control: where it can, the token is gone', async () => {
  const at = made('keyring');
  at.set(GITHUB_TOKEN.service, REPO, TOKEN);
  const [out, err]: [string[], string[]] = [[], []];
  const { DBUS_SESSION_BUS_ADDRESS, XDG_RUNTIME_DIR, ...env } = at.env;
  expect(DBUS_SESSION_BUS_ADDRESS ?? XDG_RUNTIME_DIR).toBeDefined();
  const code = await runCli(['credential', 'remove', 'github-token', REPO], { manifest: undefined, env: { ...env, WOZKA_HOME: at.home }, out: line => out.push(line), err: line => err.push(line) }, [credentialCommandFor(at.place)]);
  expect([code, out]).toEqual([1, []]);
  expect(err.join()).toContain('no keyring could be reached from here, so nothing was removed');
  expect(at.items()).toEqual([`wozka-github ${REPO}`]);
  expect((await at.run('remove', 'github-token', REPO)).code).toBe(0);
  expect(at.items()).toEqual([]);
});

test('a wrong kind, action or name is a wrong use, with what is right', async () => {
  const at = made('file');
  for (const [args, says] of [[[], 'The action has to be set or remove.'], [['set', 'token', 'x'], 'one of github-token, jira-token, secret'], [['set', 'github-token'], 'such as github.com/acme/webshop'], [['remove', 'jira-token', 'example.com'], 'such as acme.atlassian.net'], [['set', 'secret', '../x'], 'such as npm-token']] as const) {
    const { code, err } = await at.run(...args);
    expect([code, err]).toEqual([2, expect.stringContaining(says)]);
  }
});
