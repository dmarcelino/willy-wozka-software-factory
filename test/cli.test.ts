import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { COMMANDS, runCli } from '../src/cli.ts';
import { type Command, command } from '../src/cli/command.ts';
import { exampleManifest, tempDir } from './helpers.ts';

/** Runs a command in this process. `commands` replaces the real ones. */
async function wozka(args: string[], { commands = COMMANDS, env = {} }: { commands?: readonly Command[]; env?: Record<string, string> } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const context = { manifest: exampleManifest(), env: { PATH: '', ...env }, out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
  const code = await runCli(args, context, commands);
  return { code, out: out.join('\n'), err: err.join('\n') };
}

/** Made-up commands, for what no real command does yet. `calls` holds what reached them. */
function madeUp() {
  const calls: unknown[] = [];
  const open = command({
    name: 'open',
    summary: 'Open a thing',
    details: 'Longer text about opening.',
    arguments: [
      { name: 'thing', help: 'What to open' },
      { name: 'place', help: 'Where to open it', optional: true },
    ],
    options: {
      colour: { type: 'string', value: 'name', help: 'The colour to use' },
      json: { type: 'boolean', help: 'Answer in JSON' },
    },
    async run({ values, args }) {
      const colour: string | undefined = values.colour;
      const json: boolean | undefined = values.json;
      // @ts-expect-error An option that was not declared cannot be read.
      values.size;
      calls.push({ colour, json, args });
      return 0;
    },
  });
  const hidden = command({ name: 'hidden', summary: 'Not for users', internal: true, run: async () => 0 });
  const ending = (name: string, run: () => Promise<number>) =>
    command({ name, summary: 'Ends in some way', options: { json: { type: 'boolean', help: 'Answer in JSON' } }, run });
  const failing = ending('failing', async () => {
    throw new Error('the disk is full');
  });
  const failingInside = ending('failing-inside', async () => {
    throw Object.assign(new Error('a program gave a wrong answer'), { code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION' });
  });
  const unsuccessful = ending('unsuccessful', async () => 1);
  return { calls, commands: [open, hidden, failing, failingInside, unsuccessful] };
}

describe('a declared command', () => {
  test.each([
    [['open', 'door'], { args: ['door'] }],
    [['open', 'door', 'here', '--colour', 'red', '--json'], { colour: 'red', json: true, args: ['door', 'here'] }],
    [['open', '--', '--help'], { args: ['--help'] }],
  ] as [string[], object][])('%p reaches the command', async (args, expected) => {
    const { calls, commands } = madeUp();
    expect(await wozka(args, { commands })).toEqual({ code: 0, out: '', err: '' });
    expect(calls).toEqual([expected]);
  });

  test.each([
    [['open'], 'Missing argument <thing>'],
    [['open', 'door', 'here', 'extra'], "Unexpected argument 'extra'"],
    [['open', 'door', '--size'], '--size'],
    [['open', 'door', '--colour'], '--colour'],
    [['open', 'door', '--json=yes'], '--json'],
  ] as [string[], string][])('%p is refused before it runs', async (args, message) => {
    const { calls, commands } = madeUp();
    const { code, out, err } = await wozka(args, { commands });
    expect(code).toBe(2);
    expect(out).toBe('');
    expect(err).toContain(message);
    expect(err).toEndWith('See: wozka help open');
    expect(calls).toEqual([]);
  });

  test('its help is made from the declaration', async () => {
    const { out } = await wozka(['help', 'open'], madeUp());
    expect(out).toBe(`Open a thing

Longer text about opening.

Usage: wozka open <thing> [place] [options]

Arguments:
  thing   What to open
  place   Where to open it

Options:
  --colour <name>   The colour to use
  --json            Answer in JSON
  -h, --help        Show this help`);
  });

  test.each([[['--help']], [['-h']], [['--nope', '--help']], [['a', 'b', 'c', '-h']]])('asking for help never runs it (%p)', async args => {
    const { calls, commands } = madeUp();
    const { code, out, err } = await wozka(['open', ...args], { commands });
    expect({ code, err }).toEqual({ code: 0, err: '' });
    expect(out).toContain('Usage: wozka open');
    expect(calls).toEqual([]);
  });

  test('an internal one is not listed, and its own help says what it is', async () => {
    const { commands } = madeUp();
    expect((await wozka(['help'], { commands })).out).not.toContain('hidden');
    expect((await wozka(['help', 'hidden'], { commands })).out).toContain('Internal');
  });
});

describe('exit codes', () => {
  test.each([
    ['unsuccessful', 1, ''],
    ['failing', 1, 'Error: the disk is full'],
    ['failing-inside', 1, 'Error: a program gave a wrong answer'],
  ])('%s ends with %p', async (name, code, err) => {
    expect(await wozka([name, '--json'], madeUp())).toEqual({ code, out: '', err });
  });

  test.each([[['frobnicate']], [['help', 'frobnicate']], [['frobnicate', '--help']]])('an unknown command is wrong usage (%p)', async args => {
    expect(await wozka(args)).toEqual({ code: 2, out: '', err: 'Unknown command "frobnicate"\nSee: wozka help' });
  });

  test('a name that every object has is an unknown command too', async () => {
    expect((await wozka(['constructor'])).err).toContain('Unknown command "constructor"');
  });

  test('no command shows the list as an error', async () => {
    const { code, out, err } = await wozka([]);
    expect({ code, out }).toEqual({ code: 2, out: '' });
    expect(err).toBe((await wozka(['help'])).out);
  });
});

describe('the real commands', () => {
  /** What would make a command unreachable or its help misleading. */
  function mistakesIn(commands: readonly Command[]): string[] {
    const names = [...commands.map(({ name }) => name), 'help'];
    const twice = names.filter((name, index) => names.indexOf(name) !== index).map(name => `two commands are called ${name}`);
    const reserved = commands.filter(({ options = {} }) => 'help' in options || 'h' in options);
    return [...twice, ...reserved.map(({ name }) => `${name} declares the reserved option --help or -h`)];
  }

  test('have their own names and leave --help and -h alone', () => {
    expect(mistakesIn(COMMANDS)).toEqual([]);
  });

  test('control: the check finds a name used twice and a reserved option', () => {
    const own = command({ name: 'own', summary: '', options: { help: { type: 'boolean', help: '' } }, run: async () => 0 });
    expect(mistakesIn([...COMMANDS, COMMANDS[0]!, own])).toEqual([
      `two commands are called ${COMMANDS[0]!.name}`,
      'own declares the reserved option --help or -h',
    ]);
  });

  test.each([['help'], ['--help'], ['-h']])('are listed by %s, without the internal one', async form => {
    const { code, out } = await wozka([form]);
    expect(code).toBe(0);
    const listed = [...out.matchAll(/^  (\S+) {3,}\S/gm)].map(match => match[1]);
    expect(listed).toEqual(['version', 'install', 'update', 'shell', 'approve', 'approvals', 'revoke', 'watch', 'help']);
  });

  test.each([...COMMANDS.map(({ name }) => name), 'help'])('%s explains itself in the same way in both forms', async name => {
    const asked = await wozka(['help', name]);
    expect(asked).toMatchObject({ code: 0, err: '' });
    expect(asked.out).toContain(`Usage: wozka ${name}`);
    expect(await wozka([name, '--help'])).toEqual(asked);
  });

  test('the help of update names --from', async () => {
    expect((await wozka(['help', 'update'])).out).toContain('--from <place>');
  });

  test.each([
    [['--help', '--json'], ['help']],
    [['-h', '--nope', 'extra'], ['help']],
    [['--nope', '--help'], ['help']],
    [['help', '--nope'], ['help']],
    [['-h', 'update', '--from', 'x'], ['help', 'update']],
    [['help', 'update', '--nope'], ['help', 'update']],
    [['--version', '--help'], ['help', 'version']],
  ] as [string[], string[]][])('%p shows the help of %p, whatever else is given', async (args, plain) => {
    const expected = await wozka(plain);
    expect(expected).toMatchObject({ code: 0, err: '' });
    expect(await wozka(args)).toEqual(expected);
  });

  test('--version is the same as version', async () => {
    const version = await wozka(['version']);
    expect(version).toMatchObject({ code: 0, out: expect.stringContaining('wozka 1.0.0') });
    expect(await wozka(['--version'])).toEqual(version);
  });

  test('version --json prints one JSON document', async () => {
    const { code, out } = await wozka(['version', '--json']);
    expect(code).toBe(0);
    expect(JSON.parse(out)).toHaveProperty('manifest');
  });
});

describe('help and wrong usage leave the factory alone', () => {
  /** A factory folder as an installation leaves it, as far as `update` looks before it writes. */
  function factoryFolder(): string {
    const home = join(tempDir(), 'factory');
    mkdirSync(join(home, 'releases', '1.0.0'), { recursive: true });
    writeFileSync(join(home, 'releases', '1.0.0', 'wozka'), '');
    symlinkSync('releases/1.0.0', join(home, 'current'));
    return home;
  }
  const filesIn = (home: string) => readdirSync(home, { recursive: true }).sort();
  const nowhere = '/nonexistent/release';

  test.each([
    [['update', '--from', nowhere, '--help'], 0],
    [['update', '--nope'], 2],
    [['update', '1.2.0'], 2],
    [['install', '--nope'], 2],
  ] as [string[], number][])('%p', async (args, code) => {
    const home = factoryFolder();
    const before = filesIn(home);
    const result = await wozka(args, { env: { WOZKA_HOME: home } });
    expect(result.code).toBe(code);
    expect(filesIn(home)).toEqual(before);
  });

  test('control: an update that starts does change the folder', async () => {
    const home = factoryFolder();
    const before = filesIn(home);
    expect((await wozka(['update', '--from', nowhere], { env: { WOZKA_HOME: home } })).code).toBe(1);
    expect(filesIn(home)).not.toEqual(before);
  });

  test('help needs no installed factory and creates none', async () => {
    const home = join(tempDir(), 'factory');
    for (const args of [['help'], ['help', 'update'], ['update', '--help'], ['install', '--help']]) {
      expect((await wozka(args, { env: { WOZKA_HOME: home } })).code).toBe(0);
    }
    expect(existsSync(home)).toBe(false);
  });
});
